/** Fleet management tools register on the Host tool registry and run through it. */
import { expect, it } from 'vitest'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeScope, type NativeContext } from '@redspark/rsh-native-runtime'
import type { NativeSubagentOperations } from '@redspark/rsh-native-subagent'
import { NativeToolRegistry, type NativeToolExecution } from '@redspark/rsh-native-tools'
import { NativeSettings } from '@redspark/rsh-settings/native'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import { registerWebFleetTools } from '../src/fleet-controls.ts'
import { plugin } from '../src/native.ts'

const signal = new AbortController().signal

function execution(agent: NativeAgent, name: string): NativeToolExecution {
  const id = SessionId('fleet-root')
  const session = Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: '/fleet' })
  return {
    agent, callId: ToolCallId(`call-${name}`), name, arguments: {}, session, signal,
    appendEvent: async (type, data, ...opts) => session.append(type, data, ...opts),
  }
}

it('registers create_subagent and archive_subagent and runs them through the tool registry', async () => {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const registry = new NativeToolRegistry(agents, scope)
  const started: unknown[] = []
  const archived: unknown[] = []
  const subagents = {
    providerName: 'spawn',
    registerFleetPolicy: () => () => {},
    resolve: (request: unknown) => request,
    startContinuable: async (request: unknown) => {
      started.push(request)
      return { id: SessionId('created-child') }
    },
    archive: async (request: unknown) => { archived.push(request) },
  } as unknown as NativeSubagentOperations
  const persistence = { stat: async () => undefined, list: async () => [], open: async () => { throw new Error('unread') } } as unknown as NativeSessionPersistenceOperations
  let document = {}
  const settings = new NativeSettings({
    load: async () => document,
    persist: async (update) => { document = update(document); return document },
  })
  await settings.start()
  const disposers: (() => Promise<void>)[] = []
  const context = {
    scope, signal,
    optional: (name: string) => name === 'settings' ? settings : name === 'subagents' ? subagents : name === 'tools' ? registry : undefined,
    require: (name: string) => {
      if (name === 'workspaceRegistry') return { archivedSessionIds: [], list: () => [] }
      if (name === 'activeSessions') return { owners: () => [] }
      if (name === 'sessionPersistence') return persistence
      if (name === 'sessionExecution') throw new Error('stop-after-fleet')
      throw new Error(`unexpected ${name}`)
    },
    own: (dispose: () => void) => { disposers.push(async () => { dispose() }) },
    effect: (dispose: () => Promise<void>) => { disposers.push(dispose) },
  } as unknown as NativeContext
  await expect(Promise.resolve().then(() => plugin.resolve({ cwd: '/fleet', provider: 'fixture', model: 'fixture', systemPrompt: 'Answer.',
    maxSteps: 1, builtinTools: false, maxPendingRequests: 1, maxHistoryEvents: 10, maxPromptChars: 100,
    maxFollowBufferBytes: 1000, maxFollowers: 1, maxPendingHumanRequests: 1 })(context))).rejects.toThrow('stop-after-fleet')
  expect(registry.schemas(scope).map(schema => schema.name)).toEqual(['create_subagent', 'archive_subagent'])

  const agent = { id: NativeAgentId('fleet-owner'), scope } as NativeAgent
  agents.register(agent)
  const create = execution(agent, 'create_subagent')
  await expect(registry.execute({ ...create, arguments: { description: ' ', prompt: 'task' } })).rejects.toThrow(/nonempty/u)
  await expect(registry.execute({ ...create, arguments: { description: 'Review', prompt: ' ' } })).rejects.toThrow(/nonempty/u)
  await registry.execute({ ...create, callId: 'plain' as never, arguments: { description: 'Review', prompt: 'Inspect the diff' } })
  const created = await registry.execute({ ...create, arguments: { description: 'Review', prompt: 'Inspect the diff' },
    delegationContext: { depth: 0, maxDepth: 2, cwd: '/fleet', provider: 'fixture', model: 'fixture', maxSteps: 1,
      toolNames: [], builtinToolNames: [], programToolNames: [] } })
  expect(created.value).toEqual({ id: 'created-child' })
  expect(created.content).toEqual([{ type: 'text', text: 'Created child Agent created-child' }])
  expect(started).toHaveLength(2)

  const archive = execution(agent, 'archive_subagent')
  await expect(registry.execute({ ...archive, arguments: { agent_id: ' ' } })).rejects.toThrow(/nonempty/u)
  const archivedResult = await registry.execute({ ...archive, arguments: { agent_id: 'created-child' } })
  expect(archivedResult.value).toEqual({ archived: true })
  expect(archivedResult.content).toEqual([{ type: 'text', text: 'Child Agent archived' }])
  expect(archived).toHaveLength(1)

  const withoutArchive = { ...subagents, archive: undefined } as unknown as NativeSubagentOperations
  registerWebFleetTools({ ...context, optional: () => undefined }, withoutArchive)
  const isolated = new NativeToolRegistry(agents, scope)
  registerWebFleetTools({
    ...context,
    optional: (name: string) => name === 'tools' ? isolated : undefined,
    effect: (dispose: () => Promise<void>) => { disposers.push(dispose) },
  } as unknown as NativeContext, withoutArchive)
  await expect(isolated.execute({ ...archive, name: 'archive_subagent', arguments: { agent_id: 'created-child' } })).rejects.toThrow(/cannot archive/u)
  await settings.dispose()
  await Promise.all(disposers.map(dispose => dispose()))
})
