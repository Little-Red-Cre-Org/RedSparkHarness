import { afterEach, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as executionPlugin } from '@redspark/rsh-native-session-execution/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import type { NativeToolRegistry } from '@redspark/rsh-native-tools'
import { plugin as projectionPlugin, type NativeSessionProjectionOperations } from '@redspark/rsh-session-projection/native'
import { type UserMessage } from '@redspark/rsh-llm/native'
import { Session, SessionId, type SessionEvent, type TurnEndReason } from '@redspark/rsh-session/native'
import { createAfterScheduleRecord, createEveryScheduleRecord, ScheduleId } from '../src/domain.ts'
import { plugin } from '../src/native.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  try {
    for (const close of cleanups.splice(0).reverse()) await close()
  } finally { vi.useRealTimers() }
})

async function start() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-08-05T12:00:00.000Z'))
  const scope = new NativeScope()
  let agents!: NativeAgentRegistry
  let sessions!: NativeActiveSessionOperations
  let tools!: NativeToolRegistry
  let projections!: NativeSessionProjectionOperations
  const driver: NativePlugin = {
    apiVersion: 1, name: 'schedule-test-program', targets: ['host'], requires: ['agents', 'activeSessions', 'tools', 'sessionProjections'], provides: [],
    resolve: () => (context) => {
      agents = context.require('agents')
      tools = context.require('tools')
      projections = context.require('sessionProjections')
      sessions = context.require('activeSessions')
    },
  }
  const schedule = { plugin, scope, config: undefined }
  const host = new NativeHost(resolveInstallation([
    { plugin: agentsPlugin, scope, config: undefined }, { plugin: executionPlugin, scope, config: undefined },
    { plugin: toolsPlugin, scope, config: undefined }, { plugin: projectionPlugin, scope, config: undefined },
    { plugin: driver, scope, config: undefined }, schedule,
  ], 'host'))
  cleanups.push(() => host.stop())
  await host.start()
  return { agents, sessions, tools, projections, scope, remove: () => host.remove(schedule) }
}

type Setup = Awaited<ReturnType<typeof start>>

async function attach(test: Setup, id: string, invocation: NativeActiveSessionOwner['invocation'],
  seed: (session: Session) => void = () => {}) {
  const session = Session.create(SessionId(id))
  seed(session)
  const agent = { id: NativeAgentId(id), scope: new NativeScope(test.scope) }
  const unregister = test.agents.register(agent)
  const signal = new AbortController()
  const messages: UserMessage[] = []
  const observations = new Set<(event: SessionEvent) => void>()
  const idleHooks = new Set<(reason: TurnEndReason) => Promise<void>>()
  let committed = 0
  let busy = false
  let retentions = 0
  let flushes = 0
  let failFlush = false
  const owner: NativeActiveSessionOwner = {
    agent, session, invocation, inheritedEventCount: 0, writerAvailable: true,
    ...invocation === 'root' ? { rootOperations: {
      agent, sessionId: session.id, signal: signal.signal, async interruptTurn() {},
      runIdle<T>(operation: (active: NativeActiveSessionOwner, signal: AbortSignal) => Promise<T>, cancellation: AbortSignal) {
        if (busy) throw new Error('fixture root is busy')
        return operation(owner, cancellation)
      },
    } } : {},
    append: session.append.bind(session), appendBatch: session.appendBatch.bind(session),
    async flush() {
      flushes++
      if (failFlush) { failFlush = false; throw new Error('writer rejected the flush') }
      // oxlint-disable-next-line typescript/no-deprecated -- Fixture simulates the Program's committed suffix.
      const events = session.snapshotEvents().slice(committed)
      committed += events.length
      for (const event of events) for (const listener of observations) listener(event)
    },
    async readEvents() { await owner.flush(); return owner.readCommittedEvents() },
    // oxlint-disable-next-line typescript/no-deprecated -- Serve only the accepted prefix in the test writer.
    async readCommittedEvents(maxEvents) { return session.snapshotEvents().slice(0, Math.min(committed, maxEvents ?? committed)) },
    messages: target => target === 'next-turn' ? [...messages] : [],
    async enqueue(message, _target, _wake, cancellation) { cancellation.throwIfAborted(); messages.push(message); return message.id },
    async editPendingText() { return { kind: 'stale' } },
    async promotePending() { return { kind: 'stale' } },
    async remove(ids) {
      for (const id of ids) {
        const index = messages.findIndex(message => message.id === id)
        if (index >= 0) messages.splice(index, 1)
      }
    },
    retain() { return () => {} },
    retainBackground() { retentions++; return () => { retentions-- } },
    onEvent(listener) { observations.add(listener); return () => { observations.delete(listener) } },
    onIdle(listener) { idleHooks.add(listener); return async () => { idleHooks.delete(listener) } },
    beforeStep() { return async () => {} },
  }
  const release = await test.sessions.register(owner)
  cleanups.push(async () => { await release(); await unregister() })
  return {
    agent, owner, messages, release,
    get retentions() { return retentions },
    get flushes() { return flushes },
    rejectNextFlush() { failFlush = true },
    setBusy(value: boolean) { busy = value },
    async idle() { for (const callback of idleHooks) await callback({ kind: 'completed' }) },
  }
}

function addAfter(session: Session, seconds: number) {
  session.append('schedule/change', { version: 1, operation: 'create',
    schedule: createAfterScheduleRecord(ScheduleId('schedule-1'), 'check logs', seconds, Date.now()) })
}

it('registers scoped reminder tools for an exact root owner and releases them with that writer', async () => {
  const test = await start()
  const root = await attach(test, 'schedule-root', 'root')
  const delegated = await attach(test, 'schedule-child', 'delegated')
  expect(test.tools.schemas(root.agent.scope).map(tool => tool.name)).toEqual(['schedule_create', 'schedule_list', 'schedule_delete'])
  expect(test.tools.schemas(delegated.agent.scope)).toEqual([])
  await root.release()
  expect(test.tools.schemas(root.agent.scope)).toEqual([])
})

it('rechecks a long delay in segments and respects a wall-clock rollback', async () => {
  const test = await start()
  const maxDelay = 2_147_483_647
  const seconds = Math.ceil(maxDelay / 1_000) + 30
  const root = await attach(test, 'schedule-long-delay', 'root', (session) =>{  addAfter(session, seconds) })
  await vi.advanceTimersByTimeAsync(0)
  expect(root.retentions).toBe(1)
  const startTime = Date.now()
  await vi.advanceTimersByTimeAsync(maxDelay)
  expect(root.messages).toHaveLength(0)
  vi.setSystemTime(startTime)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(root.messages).toHaveLength(0)
  vi.setSystemTime(startTime + seconds * 1_000)
  await root.idle()
  expect(root.messages).toHaveLength(1)
  expect(await root.owner.readCommittedEvents()).toContainEqual(expect.objectContaining({
    type: 'schedule/change', data: { version: 1, operation: 'dispatch', id: 'schedule-1' },
  }))
  await root.release()
  expect(root.retentions).toBe(0)
})

it('batches an overdue fixed-rate occurrence per rule after the busy root becomes idle', async () => {
  const test = await start()
  const root = await attach(test, 'schedule-fixed-rate', 'root', (session) => {
    for (const id of ['schedule-1', 'schedule-2']) {
      const schedule = createEveryScheduleRecord(ScheduleId(id), id, 300, Date.now())
      session.append('schedule/change', { version: 1, operation: 'create', schedule })
    }
  })
  root.setBusy(true)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(root.messages).toHaveLength(0)
  root.setBusy(false)
  await root.idle()
  expect(root.messages).toHaveLength(1)
  expect(JSON.stringify(root.messages)).toContain('schedule-1')
  expect(JSON.stringify(root.messages)).toContain('schedule-2')
  expect((await root.owner.readCommittedEvents()).filter(event =>
    event.type === 'schedule/change' && event.data.operation === 'dispatch')).toHaveLength(2)
  await root.idle()
  expect(root.messages).toHaveLength(1)
})

it('cancels a future timer and does not flush after the Schedule installation is removed', async () => {
  const test = await start()
  const root = await attach(test, 'schedule-removed', 'root', (session) =>{  addAfter(session, 60) })
  await vi.advanceTimersByTimeAsync(0)
  expect(root.retentions).toBe(1)
  await test.remove()
  const flushes = root.flushes
  expect(root.retentions).toBe(0)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(root.flushes).toBe(flushes)
  expect(root.messages).toHaveLength(0)
})

it('leaves a due reminder pending when its preflight flush fails', async () => {
  const test = await start()
  const root = await attach(test, 'schedule-reminder-barrier', 'root', (session) =>{  addAfter(session, 1) })
  await vi.advanceTimersByTimeAsync(0)
  root.rejectNextFlush()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(root.messages).toHaveLength(0)
  await root.idle()
  expect(root.messages).toHaveLength(1)
  expect((await root.owner.readCommittedEvents()).at(-1)).toMatchObject({
    type: 'schedule/change', data: { operation: 'dispatch', id: 'schedule-1' },
  })
})

it('releases the optional catalog projection when the Schedule plugin stops', async () => {
  const test = await start()
  const reminder = createAfterScheduleRecord(ScheduleId('catalog-active'), 'review logs', 30, Date.now())
  const root = await attach(test, 'catalog-root', 'root', (session) => {
    session.append('schedule/change', { version: 1, operation: 'create', schedule: reminder })
  })
  expect(test.projections.snapshot(root.owner.session).values.schedule).toEqual([reminder])
  await test.remove()
  expect(test.projections.snapshot(root.owner.session).values.schedule).toBeUndefined()
})
