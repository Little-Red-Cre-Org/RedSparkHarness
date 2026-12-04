import { afterEach, describe, expect, it, vi } from 'vitest'
import { AttachmentId } from '@redspark/rsh-attachment/brand'
import { plugin as commandPlugin, type CommandResult, type NativeCommandOperations, type NativeCommandRequest } from '@redspark/rsh-commands/native'
import { plugin as goalPlugin, type NativeGoalOperations } from '@redspark/rsh-goal/native'
import type { GoalRef } from '@redspark/rsh-goal/types'
import { NativeAgentId, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentPlugin } from '@redspark/rsh-native-agent/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as sessionPlugin, type NativeActiveSessionOperations, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { Session, SessionId, type SessionEvent, type UserMessage } from '@redspark/rsh-session/native'
import { plugin } from '../src/index.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const release of cleanups.splice(0).reverse()) await release()
})

/** Use the shipped command and Goal registries with an exact root owner and a committed in-memory event prefix. */
async function harness() {
  const scope = new NativeScope()
  const installation = { plugin, scope, config: undefined }
  let agents: NativeAgentRegistry | undefined
  let sessions: NativeActiveSessionOperations | undefined
  let commands: NativeCommandOperations | undefined
  let goals: NativeGoalOperations | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'command-goal-test-observer', targets: ['host'],
    requires: ['agents', 'activeSessions', 'commands', 'goals'], provides: [],
    resolve: () => (context) => {
      agents = context.require('agents')
      sessions = context.require('activeSessions')
      commands = context.require('commands')
      goals = context.require('goals')
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: agentPlugin, scope, config: undefined }, { plugin: sessionPlugin, scope, config: undefined },
    { plugin: commandPlugin, scope, config: undefined }, { plugin: goalPlugin, scope, config: undefined },
    installation, { plugin: capture, scope, config: undefined },
  ], 'host'))
  cleanups.push(() => host.stop())
  await host.start()
  if (agents === undefined || sessions === undefined || commands === undefined || goals === undefined) {
    throw new Error('command-goal test: Native services unavailable')
  }
  const registry = commands
  const id = SessionId('command-goal')
  const session = Session.create(id)
  const agent = { id: NativeAgentId(id), scope }
  cleanups.push(agents.register(agent))
  const events: SessionEvent[] = []
  const pending: SessionEvent[] = []
  const inbox: UserMessage[] = []
  const observers = new Set<(event: SessionEvent) => void>()
  const owner: NativeActiveSessionOwner = {
    agent, session, invocation: 'root', inheritedEventCount: 0, writerAvailable: true,
    append(type, data, ...options) {
      const event = session.append(type, data, ...options)
      pending.push(event as SessionEvent)
      return event
    },
    appendBatch(inputs) {
      const batch = session.appendBatch(inputs)
      pending.push(...batch)
      return batch
    },
    async flush() {
      for (const event of pending.splice(0)) {
        events.push(event)
        for (const observe of observers) observe(event)
      }
    },
    async readEvents() { return events.slice() },
    async readCommittedEvents(limit) { return events.slice(0, limit) },
    messages(target) { return target === 'next-turn' ? inbox.slice() : [] },
    async enqueue(message, target) {
      expect(target).toBe('next-turn')
      inbox.push(message)
      return message.id
    },
    async remove() {},
    async editPendingText() { throw new Error('command-goal test does not edit pending messages') },
    async promotePending() { throw new Error('command-goal test does not promote pending messages') },
    retain() { return () => {} },
    retainBackground() { return () => {} },
    onEvent(observe) { observers.add(observe); return () => { observers.delete(observe) } },
    onIdle() { return async () => {} },
    beforeStep() { return async () => {} },
  }
  cleanups.push(await sessions.register(owner))
  return {
    agent, commands, goals, host, installation, events, inbox,
    domainEvents() { return events.filter(event => event.type !== 'command/run' && event.type !== 'command/done') },
    dispatch: (suffix = '', attachments: NativeCommandRequest['attachments'] = []) => registry.dispatch({
      agent, session, line: `/goal${suffix}`, attachments, signal: new AbortController().signal,
    }),
  }
}

type Harness = Awaited<ReturnType<typeof harness>>

/** Execute /goal through the Native command registry, as the Program does. */
async function run(test: Harness, suffix = '', attachments?: NativeCommandRequest['attachments']): Promise<CommandResult> {
  const execution = await test.dispatch(suffix, attachments)
  if (execution === undefined) throw new Error('goal command was not registered')
  return execution.result
}

/** Current exact compare-and-set ref. */
function ref(goal: NonNullable<ReturnType<NativeGoalOperations['get']>>): GoalRef {
  return { id: goal.id, revision: goal.revision }
}

describe('@redspark/rsh-command-goal registration', () => {
  it('registers one global command in the Native registry and removes it on unload', async () => {
    const test = await harness()
    expect(test.commands.list(test.agent.scope)).toContainEqual({
      definitionId: '@redspark/rsh-command-goal',
      name: 'goal',
      description: 'Set or view the goal for a long-running task',
      input: { hint: '[<objective>|clear|edit <objective>|pause|resume]', attachments: true },
    })
    await test.host.remove(test.installation)
    expect(test.commands.list(test.agent.scope)).toEqual([])
    await expect(test.dispatch()).resolves.toBeUndefined()
  })
})

describe('/goal human command', () => {
  it('shows an empty status without mutating the session', async () => {
    const test = await harness()
    await expect(run(test)).resolves.toEqual({
      kind: 'success',
      text: 'No goal is currently set.\nUsage: /goal [<objective>|clear|edit <objective>|pause|resume]',
    })
    expect(test.domainEvents()).toEqual([])
  })

  it('creates a trimmed objective and refuses silent replacement of unfinished work', async () => {
    const test = await harness()
    const created = await run(test, '\n  finish the release  ')
    expect(created.kind).toBe('success')
    expect(created.text).toContain('Goal created\nStatus: active')
    expect(created.text).toContain('Objective: finish the release')
    expect(created.text).toContain('Rounds: 0/256')
    expect(created.text).toContain('Activation: armed')
    expect(test.goals.get(test.agent)?.objective).toBe('finish the release')
    expect(test.domainEvents().map(event => event.type)).toEqual(['goal/change'])

    const count = test.domainEvents().length
    await expect(run(test, ' replacement')).resolves.toEqual({
      kind: 'error',
      text: 'A goal is already active. Use /goal edit <objective> to change it or /goal clear before replacing it.',
    })
    expect(test.domainEvents()).toHaveLength(count)
  })

  it('treats only exact control words as controls', async () => {
    const test = await harness()
    await run(test, ' pause everything only after verification')
    expect(test.goals.get(test.agent)?.objective).toBe('pause everything only after verification')
  })

  it('edits inline, requires an objective, and starts a new goal when the old one is complete', async () => {
    const empty = await harness()
    const invalidEdit = await run(empty, ' edit')
    expect(invalidEdit.kind).toBe('error')
    expect(invalidEdit.text).toContain('requires a replacement objective')
    const missingEdit = await run(empty, ' edit replacement')
    expect(missingEdit.kind).toBe('error')
    expect(missingEdit.text).toContain('/goal edit requires one')

    const test = await harness()
    await run(test, ' first')
    const first = test.goals.get(test.agent)!
    const updated = await run(test, ' EDIT\n  second  ')
    expect(updated.kind).toBe('success')
    expect(updated.text).toContain('Goal updated')
    expect(test.goals.get(test.agent)).toMatchObject({ id: first.id, objective: 'second', revision: 2 })

    const current = test.goals.get(test.agent)!
    await test.goals.complete(test.agent, ref(current))
    const replacement = await run(test, ' edit third')
    expect(replacement.kind).toBe('success')
    expect(replacement.text).toContain('Goal created')
    expect(test.goals.get(test.agent)).toMatchObject({ objective: 'third', revision: 1 })
    expect(test.goals.get(test.agent)?.id).not.toBe(first.id)
  })

  it('returns direct missing-state results for pause, resume, and clear', async () => {
    const test = await harness()
    const missingPause = await run(test, ' pause')
    expect(missingPause.kind).toBe('error')
    expect(missingPause.text).toContain('/goal pause requires one')
    const missingResume = await run(test, ' resume')
    expect(missingResume.kind).toBe('error')
    expect(missingResume.text).toContain('/goal resume requires one')
    await expect(run(test, ' clear')).resolves.toEqual({ kind: 'success', text: 'No goal to clear.' })
  })

  it('pauses, resumes, clears, and converts expected domain rejections to command errors', async () => {
    const test = await harness()
    await run(test, ' work')
    const redundantResume = await run(test, ' RESUME')
    expect(redundantResume).toEqual({
      kind: 'error',
      text: 'The goal command is not valid for the current state. Run /goal to view available commands.',
    })
    const paused = await run(test, ' PAUSE')
    expect(paused.kind).toBe('success')
    expect(paused.text).toContain('Goal paused')
    expect(test.goals.get(test.agent)).toMatchObject({ phase: 'paused', activation: 'disarmed' })
    const resumed = await run(test, ' resume')
    expect(resumed.kind).toBe('success')
    expect(resumed.text).toContain('Goal resumed')
    expect(test.goals.get(test.agent)).toMatchObject({ phase: 'active', activation: 'armed' })
    await expect(run(test, ' clear')).resolves.toEqual({ kind: 'success', text: 'Goal cleared.' })
    expect(test.goals.get(test.agent)).toBeUndefined()
  })

  it('shows every durable phase and distinguishes disarmed active state', async () => {
    const test = await harness()
    await test.goals.create(test.agent, { objective: 'state matrix', maxGoalRounds: 1 })
    test.goals.disarm(test.agent)
    expect((await run(test)).text)
      .toContain('Status: active\nObjective: state matrix\nRounds: 0/1\nActivation: disarmed')
    expect((await run(test)).text).toContain('/goal resume')

    let goal = test.goals.get(test.agent)!
    goal = await test.goals.resume(test.agent, ref(goal))
    goal = await test.goals.pause(test.agent, ref(goal))
    expect((await run(test)).text).toContain('Status: paused')

    goal = await test.goals.resume(test.agent, ref(goal))
    goal = await test.goals.block(test.agent, ref(goal), {
      code: 'upstream-unavailable',
      message: 'Provider unavailable',
    })
    const blocked = await run(test)
    expect(blocked.text).toContain('Status: blocked')
    expect(blocked.text).toContain('Blocker: upstream-unavailable: Provider unavailable')

    goal = await test.goals.resume(test.agent, ref(goal))
    await test.goals.complete(test.agent, ref(goal))
    const complete = await run(test)
    expect(complete.text).toContain('Status: complete')
    expect(complete.text).toContain('Commands: /goal <objective>, /goal clear')
  })

  it('records the original unexpected failure in the command settlement', async () => {
    const test = await harness()
    vi.spyOn(test.goals, 'get').mockImplementationOnce(() => { throw new Error('unexpected failure') })
    await expect(run(test)).resolves.toEqual({ kind: 'error', text: 'unexpected failure' })
    expect(test.events.at(-1)).toMatchObject({ type: 'command/done', data: { kind: 'error', text: 'unexpected failure' } })
  })
})

describe('/goal attachments', () => {
  const attachments = [
    { type: 'image', attachment: { attachmentId: AttachmentId('goal-image'), mediaType: 'image/png',
      bytes: 3, width: 1, height: 1, name: 'ref.png' } },
    { type: 'file', attachment: { attachmentId: AttachmentId('goal-notes'), bytes: 5, name: 'notes.txt' } },
  ] as const satisfies NativeCommandRequest['attachments']

  it('submits exactly one next-turn message after creating, editing, or replacing the completed goal', async () => {
    const test = await harness()
    expect((await run(test, ' rebuild the cathedral', attachments)).kind).toBe('success')
    const message = test.inbox[0]
    expect(test.inbox).toHaveLength(1)
    expect(message?.source).toEqual({ kind: 'user' })
    expect(message?.content).toEqual([...attachments, { type: 'text', text: 'Reference attachments for the goal objective.' }])
    expect((await run(test, ' edit refined objective', attachments)).kind).toBe('success')
    expect(test.inbox).toHaveLength(2)
    await test.goals.complete(test.agent, ref(test.goals.get(test.agent)!))
    expect((await run(test, ' edit after completion', attachments)).kind).toBe('success')
    expect(test.inbox).toHaveLength(3)
  })

  it('rejects attachments on controls and on refused replacement', async () => {
    const test = await harness()
    await run(test, ' active objective')
    for (const suffix of [' pause', '', ' clear']) {
      await expect(run(test, suffix, attachments)).resolves.toEqual({
        kind: 'error',
        text: 'Attachments only accompany a goal objective: /goal <objective> or /goal edit <objective>.',
      })
    }
    expect((await run(test, ' replacement objective', attachments)).kind).toBe('error')
    expect(test.inbox).toEqual([])
    expect(test.goals.get(test.agent)).toMatchObject({ phase: 'active', objective: 'active objective' })
    expect(test.domainEvents().map(event => event.type)).toEqual(['goal/change'])
  })
})
