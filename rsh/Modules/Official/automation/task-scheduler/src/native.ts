/** Opt-in native scheduled Agent work with scoped management and durable SQLite claims. */
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { ToolSchema } from '@redspark/rsh-llm/native'
import { brandString } from '@redspark/rsh-brand'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-native-tools/native'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import type { NativeActiveSessionOwner, NativePromptToolPreparation } from '@redspark/rsh-native-session-execution'
import type { TaskId, SchedulerOptions } from './types.ts'
import { TaskStore } from './store.ts'
import { NativeTaskSchedulerRegistry } from './native-registry.ts'

export type * from './native-types.ts'
export { NativeTaskSchedulerRegistry } from './native-registry.ts'

/** Absolute SQLite authority and explicit polling, timeout and retention limits. */
export interface NativeTaskSchedulerConfig extends SchedulerOptions {
  readonly path: string
}
const Configuration = z.object({
  path: z.string().refine(isAbsolute, 'scheduler database path must be absolute'),
  pollMs: z.number().int().min(100).max(60000).default(250),
  runTimeoutMs: z.number().int().min(1000).max(86400000).default(600000),
  maxConcurrent: z.number().int().min(1).max(16).default(1),
  historyLimit: z.number().int().min(1).max(1000).default(50),
  minEverySeconds: z.number().int().min(60).max(86400).default(300),
}).strict()
const Request = z.object({
  action: z.enum(['create', 'list', 'pause', 'resume', 'delete', 'history']),
  kind: z.enum(['goal', 'scheduled']).optional(), completion_criteria: z.string().trim().min(1).max(8000).optional(),
  max_goal_rounds: z.number().int().min(1).max(100).optional(),
  id: z.string().min(1).optional(), title: z.string().optional(), prompt: z.string().optional(),
  at: z.string().optional(), after_seconds: z.number().int().positive().optional(),
  end_at: z.string().optional(), every_seconds: z.number().int().positive().optional(),
}).strict()

/**
 * Validate profile-owned scheduler limits before opening SQLite.
 * @param input - explicit profile configuration.
 * @returns resolved configuration with validated deployment defaults.
 */
export function resolveNativeTaskSchedulerConfig(input: unknown): NativeTaskSchedulerConfig {
  return Configuration.parse(input)
}

/** The fixed model schema registered for an interactive root Session. */
export const taskScheduleToolSchema: ToolSchema = { name: 'task_schedule', description:
    'Manage explicitly requested persistent scheduled work: create Agent work or a durable Goal, list, pause, resume, delete or inspect history. '
    + 'Agent and Goal occurrences use an independent root Session with this Program route and permissions. '
    + 'Personal reminders are appended to the creating Session without invoking a model. Plans survive restart; missed recurring periods coalesce. '
    + 'Pausing a Goal pauses its continuation; pause/delete on Agent work only stops future starts. Interrupted receipts are not replayed. '
    + 'A Goal is completed only after its durable phase is complete and its root settles. Resuming a stopped Goal requires a direct human turn. '
    + 'Scheduled runs cannot schedule tasks.',
parameters: { type: 'object', properties: {
  action: { type: 'string', enum: ['create', 'list', 'pause', 'resume', 'delete', 'history'] },
  kind: { type: 'string', enum: ['goal', 'scheduled'] }, completion_criteria: { type: 'string' },
  max_goal_rounds: { type: 'integer' },
  id: { type: 'string' }, title: { type: 'string' }, prompt: { type: 'string' }, at: { type: 'string' },
  after_seconds: { type: 'integer' }, end_at: { type: 'string' }, every_seconds: { type: 'integer' },
}, required: ['action'], additionalProperties: false } }

/** Complete native Definition/Provider and scoped model-tool Consumer. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-task-scheduler', targets: ['host'],
  requires: ['rootExecution', 'activeSessions', 'agents', 'tools'],
  optional: ['promptToolPreparation', 'modelDirectory', 'modelSelection'], provides: ['taskScheduler', 'scheduledGoalHost'],
  resolve(input) {
    const config = resolveNativeTaskSchedulerConfig(input)
    return (context) => {
      const store = new TaskStore(config.path)
      const agents = context.require('agents')
      const owners = context.require('activeSessions')
      const tools = context.require('tools')
      const contributions = new WeakMap<NativeAgent, () => Promise<void>>()
      const directory = context.optional('modelDirectory')
      const selection = context.optional('modelSelection')
      let scheduler: NativeTaskSchedulerRegistry
      try {
        scheduler = new NativeTaskSchedulerRegistry(store, context.require('rootExecution'), agents, owners,
          async (agent) => { await contributions.get(agent)?.() }, config,
          (error) => { console.warn(`native-task-scheduler: ${String(error)}`) },
          directory === undefined || selection === undefined ? undefined : { directory, selection })
      } catch (failure: unknown) { store.close(); throw failure }
      context.own(() => scheduler.dispose())
      context.provide('taskScheduler', scheduler)
      context.provide('scheduledGoalHost', scheduler.nativeScheduledGoalHost)
      const installed = new WeakSet<NativeAgent>()
      const installPromptTool = (agent: NativeAgent, accepted: boolean): ReturnType<NativePromptToolPreparation['prepare']> => {
        if (installed.has(agent)) return undefined
        if (!accepted && !tools.schemas(agent.scope).some(tool => tool.name === 'task_schedule')) return undefined
        const registration = accepted ? tools.registerValueTool({
          schema: taskScheduleToolSchema,
          execute: call => Promise.resolve().then(async () => {
            if (call.agent !== agent || agents.currentInitiator() !== call.agent) throw new Error('Task management requires exact initiating Agent')
            const active = owners.owner(call.agent, call.session)
            if (active === undefined) throw new Error('Task management requires an attached Session')
            call.signal.throwIfAborted()
            const args = Request.parse(call.arguments)
            const id = args.id === undefined ? undefined : brandString<TaskId>(args.id)
            if (args.action === 'create') return JSON.stringify(scheduler.create(active, {
              title: args.title ?? '', prompt: args.prompt ?? '', at: args.at ?? '',
              ...args.kind === undefined ? {} : { kind: args.kind },
              ...args.completion_criteria === undefined ? {} : { completionCriteria: args.completion_criteria },
              ...args.max_goal_rounds === undefined ? {} : { maxGoalRounds: args.max_goal_rounds },
              ...args.after_seconds === undefined ? {} : { delaySeconds: args.after_seconds },
              ...args.end_at === undefined ? {} : { endAt: args.end_at },
              ...args.every_seconds === undefined ? {} : { everySeconds: args.every_seconds },
            }, call.signal))
            if (args.action === 'list') return JSON.stringify(scheduler.list(active))
            if (args.action === 'history') return JSON.stringify(scheduler.history(active, id))
            if (id === undefined) throw new Error('id is required')
            return JSON.stringify(await scheduler.change(active, id,
              args.action === 'pause' ? 'paused' : args.action === 'resume' ? 'active' : 'deleted', call.signal))
          }),
          output: { schema: { type: 'string' }, render: (_call, text) => ({ content: [{ type: 'text', text: text as string }], isError: false }) },
        }, agent.scope) : tools.restrict({ deny: ['task_schedule'] }, agent.scope)
        const dispose = context.effect(registration)
        const detachAgent = agents.onDispose(agent, dispose)
        context.own(detachAgent)
        installed.add(agent)
        if (accepted) contributions.set(agent, dispose)
        return async () => {
          try { await dispose() }
          finally {
            installed.delete(agent)
            contributions.delete(agent)
          }
        }
      }
      const prepare = (agent: NativeAgent, admission: Parameters<NativePromptToolPreparation['prepare']>[1]) =>
        installPromptTool(agent, scheduler.eligible(agent, admission))
      const preparation = context.optional('promptToolPreparation') ?? context.require('rootExecution').promptToolPreparation
      const unbind = preparation?.bind(prepare)
      if (unbind !== undefined) context.own(unbind)
      const attachOwner = (owner: NativeActiveSessionOwner): Promise<void> => {
        installPromptTool(owner.agent, scheduler.accepts(owner))
        return Promise.resolve()
      }
      context.effect(owners.onAttached(attachOwner))
      const current = owners.owners()
      // Install accepted ancestors before adding inherited-tool denials to descendants.
      for (const owner of current.filter(candidate => scheduler.accepts(candidate))) void attachOwner(owner)
      for (const owner of current.filter(candidate => !scheduler.accepts(candidate))) void attachOwner(owner)
      void scheduler.start().catch((failure: unknown) => {
        if (!context.signal.aborted) console.warn(`native-task-scheduler: startup failed: ${String(failure)}`)
      })
    }
  },
}
