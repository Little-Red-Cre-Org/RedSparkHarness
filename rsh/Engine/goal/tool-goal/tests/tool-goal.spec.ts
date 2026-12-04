import { afterEach, describe, expect, it } from 'vitest'
import { plugin as goalPlugin, GoalId, type NativeGoalOperations } from '@redspark/rsh-goal/native'
import type { GoalRef } from '@redspark/rsh-goal/types'
import { createUserMessage, ToolCallId, type MessageSource } from '@redspark/rsh-llm/native'
import { NativeAgentId, type NativeAgent, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as promptPlugin } from '@redspark/rsh-native-prompt/native'
import type { NativePromptRegistry } from '@redspark/rsh-native-prompt'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as sessionPlugin, type NativeActiveSessionOperations, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { plugin as toolRegistryPlugin } from '@redspark/rsh-native-tools/native'
import type { NativeToolExecution, NativeToolRegistry, NativeToolResult } from '@redspark/rsh-native-tools'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionLogOffset, type SessionEvent } from '@redspark/rsh-session/native'
import { plugin, resolveNativeGoalToolsConfig } from '../src/index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const release of cleanups.splice(0).reverse()) await release()
})

async function harness(config?: unknown) {
  const scope = new NativeScope()
  let agents: NativeAgentRegistry | undefined
  let active: NativeActiveSessionOperations | undefined
  let tools: NativeToolRegistry | undefined
  let prompt: NativePromptRegistry | undefined
  let goals: NativeGoalOperations | undefined
  const installation = { plugin, scope, config }
  const capture: NativePlugin = {
    apiVersion: 1, name: 'goal-tool-test-capture', targets: ['host'],
    requires: ['agents', 'activeSessions', 'tools', 'promptSections', 'goals'], provides: [],
    resolve: () => (context) => {
      agents = context.require('agents')
      active = context.require('activeSessions')
      tools = context.require('tools')
      prompt = context.require('promptSections')
      goals = context.require('goals')
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: agentPlugin, scope, config: undefined }, { plugin: sessionPlugin, scope, config: undefined },
    { plugin: toolRegistryPlugin, scope, config: undefined }, { plugin: promptPlugin, scope, config: undefined },
    { plugin: goalPlugin, scope, config: undefined }, installation, { plugin: capture, scope, config: undefined },
  ], 'host'))
  cleanups.push(() => host.stop())
  await host.start()
  if (agents === undefined || active === undefined || tools === undefined || prompt === undefined || goals === undefined) {
    throw new Error('goal tool test: Native services unavailable')
  }
  const registry = agents
  const sessions = active
  const fixtures = new Map<NativeAgent['id'], NativeActiveSessionOwner>()
  async function attach(rawId: string, invocation: NativeActiveSessionOwner['invocation'] = 'root',
    session = Session.create(SessionId(rawId)), history: readonly SessionEvent[] = []) {
    const agent = { id: NativeAgentId(rawId), scope }
    cleanups.push(registry.register(agent))
    const events = [...history]
    const pending: SessionEvent[] = []
    const observers = new Set<(event: SessionEvent) => void>()
    cleanups.push(session.onAppend((event) => { pending.push(event) }))
    const owner: NativeActiveSessionOwner = {
      agent, session, invocation, inheritedEventCount: history.length, writerAvailable: true,
      append: (type, data, ...options) => session.append(type, data, ...options),
      appendBatch: inputs => session.appendBatch(inputs),
      async flush() {
        for (const event of pending.splice(0)) {
          events.push(event)
          for (const observe of observers) observe(event)
        }
      },
      async readEvents() { await owner.flush(); return events.slice() },
      async readCommittedEvents(limit) { return events.slice(0, limit) },
      messages() { return [] },
      async enqueue(message) { return message.id },
      async remove() {},
      async editPendingText() { throw new Error('goal tool test does not edit pending messages') },
      async promotePending() { throw new Error('goal tool test does not promote pending messages') },
      retain() { return () => {} },
      retainBackground() { return () => {} },
      onEvent(observe) { observers.add(observe); return () => { observers.delete(observe) } },
      onIdle() { return async () => {} },
      beforeStep() { return async () => {} },
    }
    let release = await sessions.register(owner)
    cleanups.push(() => release())
    fixtures.set(agent.id, owner)
    return { agent, session, events, owner, turn: history.findLast(event => event.type === 'turn/start')?.data.turn ?? 0,
      async restore() { await release(); release = await sessions.register(owner) },
    }
  }
  const root = await attach('goal-tool-root')
  return { ctx: { registry, tools, goals, attach, fixtures }, root, host, installation, scope, prompt }
}

type Harness = Awaited<ReturnType<typeof harness>>
type StubAgent = Harness['root']

function openTurn(stub: StubAgent, source: MessageSource, text = 'prompt'): number {
  const turn = ++stub.turn
  stub.session.append('turn/start', { turn })
  stub.session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source }), { surfaceOp: 'append' })
  return turn
}

function closeTurn(stub: StubAgent, turn: number): void {
  stub.session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

/** Exercise the registered callbacks through actual Agent execution and initiator attribution. */
async function execute(ctx: Harness['ctx'], name: string, args: unknown, agent: NativeAgent,
  initiator: NativeAgent | 'without-initiator' | 'idle' = agent): Promise<NativeToolResult> {
  const owner = ctx.fixtures.get(agent.id)
  if (owner === undefined) throw new Error('goal tool test: owner unavailable')
  const run = async (signal: AbortSignal): Promise<NativeToolResult> => {
    const call: NativeToolExecution = {
      signal, agent, session: owner.session, callId: ToolCallId(name), name, arguments: args,
      async appendEvent(type, data, ...options) {
        const event = owner.append(type, data, ...options)
        await owner.flush()
        return event
      },
    }
    await owner.flush()
    return ctx.tools.execute(call)
  }
  if (initiator === 'idle') return ctx.registry.withInitiator(agent, () => run(new AbortController().signal))
  if (initiator === 'without-initiator') return ctx.registry.execution(agent).run(signal =>
    ctx.registry.withoutInitiator(() => run(signal)))
  return ctx.registry.execution(initiator).run(run)
}

/** Parse the compact JSON returned by a successful goal tool. */
function resultJson(result: NativeToolResult): Record<string, unknown> {
  expect(result.isError).toBe(false)
  if (result.isError) throw new Error('expected goal tool success')
  const block = result.content[0]
  if (block?.type !== 'text') throw new Error('expected text tool result')
  const parsed = JSON.parse(block.text) as Record<string, unknown>
  expect(result.value).toEqual(parsed)
  return parsed
}

function resultGoal(result: NativeToolResult): Record<string, unknown> {
  const goal = resultJson(result)['goal']
  if (typeof goal !== 'object' || goal === null) throw new Error('expected returned goal')
  return goal as Record<string, unknown>
}

describe('goal tool registration', () => {
  it('contributes three stable tool schemas and its configured guidance, then releases them', async () => {
    const { ctx, prompt, scope, host, installation } = await harness({ blockedAfterConsecutiveRounds: 5 })
    expect(ctx.tools.schemas(scope).map(tool => tool.name).sort()).toEqual(['create_goal', 'get_goal', 'update_goal'])
    expect(await prompt.render(scope)).toContain('5')
    await host.remove(installation)
    expect(ctx.tools.schemas(scope)).toEqual([])
    expect(await prompt.render(scope)).toBe('')
  })

  it('resolves defaults and rejects invalid deployment values before registration', () => {
    expect(resolveNativeGoalToolsConfig(undefined)).toEqual({ blockedAfterConsecutiveRounds: 3, promptOrder: 500 })
    expect(() => plugin.resolve({ blockedAfterConsecutiveRounds: 0 })).toThrow()
    expect(() => plugin.resolve({ promptOrder: Infinity })).toThrow()
    expect(() => plugin.resolve({ unknown: true })).toThrow()
  })
})

describe('goal tool execution authority', () => {
  it('lets a root model infer create intent from its accepted human turn', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' }, '请持续工作直到这个功能完成')
    const result = await execute(ctx, 'create_goal', {
      objective: 'Finish the feature', max_goal_rounds: 9,
    }, root.agent)
    expect(resultGoal(result)).toMatchObject({
      objective: 'Finish the feature', revision: 1, phase: 'active', maxGoalRounds: 9,
    })
    expect(resultJson(result)['activation']).toBe('armed')
    expect(ctx.goals.get(root.agent)?.objective).toBe('Finish the feature')
  })

  it('rejects driverless, non-human, and live-child creation', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    await expect(execute(ctx, 'get_goal', {}, root.agent, 'without-initiator')).rejects.toMatchObject({ code: 'GOAL_TOOL_DRIVER_REQUIRED' })
    closeTurn(root, 1)

    openTurn(root, { kind: 'plugin', plugin: 'test' })
    await expect(execute(ctx, 'create_goal', { objective: 'forged' }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_AUTHORITY_REQUIRED' })
    closeTurn(root, 2)

    const child = await ctx.attach('goal-tool-child', 'delegated')
    openTurn(child, { kind: 'user' })
    await expect(execute(ctx, 'create_goal', { objective: 'child goal' }, child.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_AUTHORITY_REQUIRED' })
  })

  it('rejects stale agent objects and agents outside running status through the executor', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    // A distinct agent object over root's exact session: same id, not the live
    // registered instance, so the executor must reject it.
    const stale = { ...root.agent }
    await expect(execute(ctx, 'get_goal', {}, stale, root.agent)).rejects.toThrow(/is not registered/)

    await expect(execute(ctx, 'get_goal', {}, root.agent, 'idle')).rejects.toMatchObject({ code: 'GOAL_TOOL_DRIVER_REQUIRED' })
  })

  it('treats a fork resumed as a runtime root as direct-human authority', async () => {
    const { ctx, root } = await harness()
    const originalTurn = openTurn(root, { kind: 'user' })
    const created = await ctx.goals.create(root.agent, { objective: 'resume the fork' })
    closeTurn(root, originalTurn)
    await root.owner.flush()
    const forkId = SessionId('goal-tool-resumed-fork')
    const forkSession = Session.create(forkId, root.events, {
      version: SESSION_FORMAT_VERSION,
      id: forkId,
      createdAt: Date.now(),
      parentSession: root.session.id,
      isSeeded: true,
    }, SessionLogOffset(root.session.seq))
    const fork = await ctx.attach(forkId, 'root', forkSession, root.events)
    expect(ctx.goals.get(fork.agent)).toMatchObject({ id: created.id, activation: 'disarmed' })

    openTurn(fork, { kind: 'user' }, '继续这个目标')
    const resumed = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'resume',
    }, fork.agent)
    expect(resultGoal(resumed)).toMatchObject({ id: created.id, revision: 2, phase: 'active' })
  })

  it('rejects calls before a turn and after its end boundary', async () => {
    const { ctx, root } = await harness()
    await expect(execute(ctx, 'get_goal', {}, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_DRIVER_REQUIRED' })

    const turn = openTurn(root, { kind: 'user' })
    closeTurn(root, turn)
    await expect(execute(ctx, 'get_goal', {}, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_DRIVER_REQUIRED' })
  })

  it('rejects terminal reporting without human input or a current goal round', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'plugin', plugin: 'test' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: 'goal-missing', revision: 1, action: 'complete',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_AUTHORITY_REQUIRED' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: 'goal-missing', revision: 1, action: 'pause', objective: 'probe',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_INVALID_UPDATE' })
  })

  it('accepts direct human steering in a goal-sourced root turn', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = await ctx.goals.create(root.agent, { objective: 'steer me' })
    closeTurn(root, humanTurn)
    openTurn(root, {
      kind: 'goal', goalId: created.id, revision: created.revision, round: 1,
    })
    root.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'pause now' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const paused = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'pause',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused', revision: 2 })
  })

  it('rejects an initiator different from exec.agent', async () => {
    const { ctx, root } = await harness()
    const other = await ctx.attach('goal-tool-other')
    openTurn(other, { kind: 'user' })
    await expect(execute(ctx, 'get_goal', {}, other.agent, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_DRIVER_REQUIRED' })
  })
})

describe('goal tool state transitions', () => {
  it('reads null, then edits and pauses by exact revision in one human turn', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).toEqual({ goal: null })
    let goal = resultGoal(await execute(ctx, 'create_goal', { objective: 'old' }, root.agent))
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'edit',
      objective: 'new', max_goal_rounds: 8,
    }, root.agent))
    expect(goal).toMatchObject({ objective: 'new', revision: 2, maxGoalRounds: 8 })
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'pause',
    }, root.agent))
    expect(goal).toMatchObject({ phase: 'paused', revision: 3 })
    await expect(execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'resume',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_RESUME_PAUSED' })
    const resumed = await ctx.goals.resume(root.agent, {
      id: GoalId(goal['id'] as string), revision: goal['revision'] as number,
    })
    expect(resumed).toMatchObject({ phase: 'active', revision: 4 })
  })

  it('rejects update_goal resume of a durable paused goal in a later human turn', async () => {
    const { ctx, root } = await harness()
    const firstTurn = openTurn(root, { kind: 'user' })
    let goal = resultGoal(await execute(ctx, 'create_goal', { objective: 'pause me' }, root.agent))
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'pause',
    }, root.agent))
    closeTurn(root, firstTurn)

    openTurn(root, { kind: 'user' }, 'later unrelated request')
    await expect(execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'resume',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_RESUME_PAUSED' })
    expect(ctx.goals.get(root.agent)).toMatchObject({ phase: 'paused', activation: 'disarmed' })
  })

  it('injects one wrap-up instruction for an autonomous completion but leaves a human pause interactive', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = await ctx.goals.create(root.agent, { objective: 'pause cleanly' })
    const paused = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'pause',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused' })
    expect(paused.concludesTurn).toBeUndefined()
    expect(paused.additionalContexts).toBeUndefined()
    const resumed = await ctx.goals.resume(root.agent, { id: created.id, revision: 2 })
    closeTurn(root, humanTurn)

    openTurn(root, {
      kind: 'goal', goalId: created.id, revision: resumed['revision'], round: 1,
    })
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: resumed['revision'], action: 'complete',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete' })
    expect(complete.concludesTurn).toBeUndefined()
    const contexts = complete.additionalContexts ?? []
    expect(contexts).toHaveLength(1)
    expect(contexts[0]?.source).toEqual({
      kind: 'plugin',
      plugin: 'tool-goal',
      form: 'notice',
      summary: 'complete: pause cleanly',
    })
    const block = contexts[0]?.content[0]
    if (block?.type !== 'text') throw new Error('expected one text wrap-up block')
    expect(block.text).toContain('<goal_complete>')
    expect(block.text).toContain('"pause cleanly"')
    expect(block.text).toContain("Do not call any more tools in this run; further work waits for the user's next instruction.")
  })

  it('completes without a wrap-up instruction under direct human authority', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    const created = await ctx.goals.create(root.agent, { objective: 'finish now' })
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete' })
    expect(complete.concludesTurn).toBeUndefined()
    expect(complete.additionalContexts).toBeUndefined()
  })

  it('rearms a restored active goal only after a new direct human prompt', async () => {
    const { ctx, root } = await harness()
    let turn = openTurn(root, { kind: 'user' })
    const created = await ctx.goals.create(root.agent, { objective: 'continue later' })
    closeTurn(root, turn)
    await root.restore()
    expect(ctx.goals.get(root.agent)?.activation).toBe('disarmed')
    turn = openTurn(root, { kind: 'user' }, '继续')
    const resumed = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'resume',
    }, root.agent)
    expect(resultGoal(resumed)).toMatchObject({ phase: 'active', revision: 2 })
    expect(resultJson(resumed)['activation']).toBe('armed')
    closeTurn(root, turn)
  })

  it('returns structured domain and conditional-argument failures', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    await expect(execute(ctx, 'create_goal', { objective: ' ' }, root.agent)).rejects.toMatchObject({ code: 'GOAL_INVALID_OBJECTIVE' })
    const created = await ctx.goals.create(root.agent, { objective: 'valid' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: created.id,
      revision: created.revision,
      action: 'pause',
      objective: 'not valid for pause',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_INVALID_UPDATE' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: created.id,
      revision: created.revision,
      action: 'complete',
      max_goal_rounds: 2,
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_INVALID_UPDATE' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'blocked',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_INVALID_UPDATE' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'blocked', blocked_reason: ' ',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_INVALID_UPDATE' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete', blocked_reason: 'Not a blocker.',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_INVALID_UPDATE' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: created.id,
      revision: created.revision,
      action: 'edit',
      objective: 'still valid',
      blocked_reason: 'Not valid for edit.',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_INVALID_UPDATE' })
    await expect(execute(ctx, 'update_goal', {
      goal_id: '', revision: 0, action: 'edit', objective: 'x',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_INVALID_UPDATE' })
  })

  it('accepts only empty fillers in fields unused by the selected action', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    let goal = await ctx.goals.create(root.agent, { objective: 'valid' })

    const edited = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'edit',
      objective: 'edited',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(edited)).toMatchObject({ objective: 'edited' })
    goal = ctx.goals.get(root.agent)!

    const capped = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'edit',
      objective: '',
      max_goal_rounds: 8,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(capped)).toMatchObject({ objective: 'edited', maxGoalRounds: 8 })
    goal = ctx.goals.get(root.agent)!

    const paused = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'pause',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused', objective: 'edited' })
    goal = ctx.goals.get(root.agent)!
    goal = await ctx.goals.resume(root.agent, { id: goal.id, revision: goal.revision })
    goal = ctx.goals.disarm(root.agent)!

    const resumed = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'resume',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(resumed)).toMatchObject({ phase: 'active', objective: 'edited' })
    goal = ctx.goals.get(root.agent)!

    const blocked = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'blocked',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: 'actual blocker',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({ phase: 'blocked' })
    goal = await ctx.goals.resume(root.agent, ctx.goals.get(root.agent)!)

    const complete = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'complete',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete', objective: 'edited' })
  })

  it('allows exact goal rounds to complete but not edit or pause', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = await ctx.goals.create(root.agent, { objective: 'round-owned' })
    closeTurn(root, humanTurn)
    openTurn(root, { kind: 'goal', goalId: created.id, revision: created.revision, round: 1 })
    await expect(execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'edit', objective: 'forbidden',
    }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_AUTHORITY_REQUIRED' })
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete', revision: 2, roundsStarted: 1 })
  })

  it('enforces the configured model self-block lower bound across admitted rounds', async () => {
    const { ctx, root } = await harness({ blockedAfterConsecutiveRounds: 3 })
    let turn = openTurn(root, { kind: 'user' })
    const created = await ctx.goals.create(root.agent, { objective: 'blocked eventually' })
    closeTurn(root, turn)
    const ref: GoalRef = { id: GoalId(created.id), revision: created.revision }

    for (let round = 1; round <= 2; round += 1) {
      turn = openTurn(root, { kind: 'goal', goalId: ref.id, revision: ref.revision, round })
      await expect(execute(ctx, 'update_goal', {
        goal_id: ref.id,
        revision: ref.revision,
        action: 'blocked',
        blocked_reason: 'The required credential is still unavailable.',
      }, root.agent)).rejects.toMatchObject({ code: 'GOAL_TOOL_BLOCK_THRESHOLD' })
      closeTurn(root, turn)
    }
    openTurn(root, { kind: 'goal', goalId: ref.id, revision: ref.revision, round: 3 })
    const blocked = await execute(ctx, 'update_goal', {
      goal_id: ref.id,
      revision: ref.revision,
      action: 'blocked',
      blocked_reason: 'The required credential is still unavailable.',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({
      phase: 'blocked',
      blockedReason: { code: 'model-reported', message: 'The required credential is still unavailable.' },
      roundsStarted: 3,
    })
    expect(blocked.concludesTurn).toBeUndefined()
    const contexts = blocked.additionalContexts ?? []
    expect(contexts).toHaveLength(1)
    const block = contexts[0]?.content[0]
    if (block?.type !== 'text') throw new Error('expected one text wrap-up block')
    expect(block.text).toContain('<goal_blocked>')
    expect(block.text).toContain('The required credential is still unavailable.')
    expect(block.text).toContain("Do not call any more tools in this run; further work waits for the user's next instruction.")
  })

  it('lets direct human authority block before the model threshold', async () => {
    const { ctx, root } = await harness({ blockedAfterConsecutiveRounds: 9 })
    openTurn(root, { kind: 'user' })
    const created = await ctx.goals.create(root.agent, { objective: 'human stop' })
    const blocked = await execute(ctx, 'update_goal', {
      goal_id: created.id,
      revision: created.revision,
      action: 'blocked',
      blocked_reason: 'The user asked to stop until a prerequisite is available.',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({
      phase: 'blocked',
      blockedReason: {
        code: 'model-reported',
        message: 'The user asked to stop until a prerequisite is available.',
      },
      roundsStarted: 0,
    })
    expect(blocked.concludesTurn).toBeUndefined()
    expect(blocked.additionalContexts).toBeUndefined()
  })
})
