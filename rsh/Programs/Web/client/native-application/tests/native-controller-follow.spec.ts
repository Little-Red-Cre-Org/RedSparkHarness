import { expect, it, vi } from 'vitest'
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import { SESSION_FORMAT_VERSION, SessionSeq, type SessionEvent, type SessionHeader, type SessionId } from '@redspark/rsh-session/types'
import type {
  NativeModelControls, NativeSessionClient, NativeSessionListFrame, NativeSessionListItem,
} from '@redspark/rsh-client-native-session/native'
import { NativeConversationController } from '../src/controller.ts'
import { createNativeSessionClient } from '../../native-session/src/native.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function frameQueue<T>() {
  const frames: T[] = []
  let deliver: ((frame: T | undefined) => void) | undefined
  return {
    publish(frame: T): void {
      const next = deliver
      deliver = undefined
      if (next === undefined) frames.push(frame)
      else next(frame)
    },
    take(signal: AbortSignal): Promise<T | undefined> {
      const frame = frames.shift()
      if (frame !== undefined) return Promise.resolve(frame)
      if (signal.aborted) return Promise.resolve(undefined)
      return new Promise((resolve) => {
        const abort = (): void => {
          deliver = undefined
          resolve(undefined)
        }
        deliver = (next) => {
          signal.removeEventListener('abort', abort)
          resolve(next)
        }
        signal.addEventListener('abort', abort, { once: true })
      })
    },
  }
}

const makeHeader = (id: string): SessionHeader => ({
  version: SESSION_FORMAT_VERSION,
  id: id as SessionId,
  createdAt: 1,
  isSeeded: false,
})

function labeledModelControls(label: string): NativeModelControls {
  return { catalog: null, canSelectModel: false, presets: [{ id: label, name: label }] }
}

function modelRefreshClient(
  modelControls: NativeSessionClient['modelControls'],
  prompt?: NativeSessionClient['prompt'],
): NativeSessionClient {
  return {
    modelControls,
    async *follow() { yield { type: 'baseline' as const, items: [] } },
    async modeControls() {
      return { current: null, options: [], revision: null, locked: false, canSelect: false,
        planMode: { available: false, active: false } }
    },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async history(sessionId: SessionId) {
      return { header: makeHeader(sessionId), events: [], inheritedEventCount: 0 }
    },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async attach() { return undefined },
    ...prompt === undefined ? {} : { prompt },
  } as unknown as NativeSessionClient
}

it('refreshes durable history when restore finds no active turn', async () => {
  const id = 'session-finished-before-attach' as SessionId
  const initialEvent: SessionEvent = { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } }
  const finalEvent: SessionEvent = { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } }
  const other = 'session-other' as SessionId
  const historyCursors: (number | undefined)[] = []
  const client = {
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async *follow(signal: AbortSignal) {
      yield { type: 'baseline' as const, items: [] }
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async history(sessionId: SessionId, _signal: AbortSignal, afterSeq?: number) {
      if (sessionId === other) return { header: makeHeader(other), events: [], inheritedEventCount: 0 }
      historyCursors.push(afterSeq)
      const events = afterSeq === undefined ? [initialEvent] : afterSeq === initialEvent.seq ? [finalEvent] : []
      return { header: makeHeader(sessionId), events,
        afterSeq, inheritedEventCount: 0 }
    },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async attach() { return undefined },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(id)
    expect(historyCursors).toEqual([undefined, initialEvent.seq])
    expect(controller.getSnapshot().events).toEqual([initialEvent, finalEvent])
    expect(controller.getSnapshot().events[0]).toBe(initialEvent)
    const settled = controller.getSnapshot().events
    await controller.select(other)
    await controller.select(id)
    expect(historyCursors).toEqual([undefined, initialEvent.seq, finalEvent.seq, finalEvent.seq])
    expect(controller.getSnapshot().events).toBe(settled)
  } finally {
    await controller.close()
  }
})

it('waits for controller operations before selecting a connected Session', async () => {
  const id = 'session-after-refresh' as SessionId
  const controlsRefresh = deferred<Awaited<ReturnType<NativeSessionClient['modelControls']>>>()
  let modelControlReads = 0
  const client = {
    modelControls() {
      modelControlReads++
      return modelControlReads === 1
        ? Promise.resolve({ catalog: null, canSelectModel: false, presets: [] })
        : controlsRefresh.promise
    },
    async *follow(signal: AbortSignal) {
      yield { type: 'baseline' as const, items: [] }
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async history(sessionId: SessionId) {
      return { header: makeHeader(sessionId), events: [], inheritedEventCount: 0 }
    },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async attach() { return undefined },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    const refresh = controller.refreshModelControls()
    const idle = controller.idle()
    expect(controller.getSnapshot().state).toBe('loading')
    controlsRefresh.resolve({ catalog: null, canSelectModel: false, presets: [] })
    await idle
    expect(controller.getSnapshot().state).toBe('ready')
    await controller.select(id)
    await refresh
    expect(controller.getSnapshot().selected).toBe(id)
  } finally {
    await controller.close()
  }
})

it.each(['completed', 'cancelled'] as const)(
  'coalesces model-catalog invalidations until a %s turn settles', async (outcome) => {
    const id = 'session-model-refresh-busy' as SessionId
    const turn = deferred<{ exitCode: number; answer: string }>()
    const modelControls = vi.fn<NativeSessionClient['modelControls']>()
      .mockResolvedValueOnce(labeledModelControls('initial'))
      .mockResolvedValueOnce(labeledModelControls('fresh'))
    const client = modelRefreshClient(modelControls,
      (_id, _text, _resume, _signal, _observe, _images, _onError, _lastSeq, _detach, onAccepted) => {
        onAccepted?.()
        return turn.promise
      })
    const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
    try {
      await controller.load()
      await controller.select(id)
      const sending = controller.send('running')
      expect(controller.getSnapshot().state).toBe('sending')
      controller.requestModelControlsRefresh()
      controller.requestModelControlsRefresh()
      expect(() => controller.refreshModelControls()).toThrow('operation already pending')
      expect(modelControls).toHaveBeenCalledTimes(1)
      if (outcome === 'cancelled') {
        controller.cancel()
        expect(controller.getSnapshot().state).toBe('cancelling')
      }
      turn.resolve({ exitCode: outcome === 'cancelled' ? 130 : 0, answer: '' })
      await sending
      await vi.waitFor(() => {
        expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('fresh'))
      })
      expect(controller.getSnapshot().state).toBe('ready')
      expect(modelControls).toHaveBeenCalledTimes(2)
    } finally {
      turn.resolve({ exitCode: 130, answer: '' })
      await controller.close()
    }
  })

it('waits for a detached busy turn and Session handoff before refreshing model controls', async () => {
  const before = 'session-before-handoff' as SessionId
  const after = 'session-after-handoff' as SessionId
  const turn = deferred<{ exitCode: number; answer: string }>()
  const modelControls = vi.fn<NativeSessionClient['modelControls']>()
    .mockResolvedValueOnce(labeledModelControls('initial'))
    .mockResolvedValueOnce(labeledModelControls('fresh'))
  const client = modelRefreshClient(modelControls,
    (_id, _text, _resume, _signal, _observe, _images, _onError, _lastSeq, _detach, onAccepted) => {
      onAccepted?.()
      return turn.promise
    })
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(before)
    const sending = controller.send('running')
    const switching = controller.select(after)
    controller.requestModelControlsRefresh()
    controller.requestModelControlsRefresh()
    expect(modelControls).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().state).toBe('loading')
    turn.resolve({ exitCode: 130, answer: '' })
    await sending
    await switching
    expect(controller.getSnapshot().selected).toBe(after)
    await vi.waitFor(() => {
      expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('fresh'))
    })
    expect(modelControls).toHaveBeenCalledTimes(2)
  } finally {
    turn.resolve({ exitCode: 130, answer: '' })
    await controller.close()
  }
})

it('flushes a deferred refresh when reopening the current Session releases a locked navigation', async () => {
  const id = 'session-current-open' as SessionId
  const modelControls = vi.fn<NativeSessionClient['modelControls']>()
    .mockResolvedValueOnce(labeledModelControls('initial'))
    .mockResolvedValueOnce(labeledModelControls('refreshed'))
  const controller = new NativeConversationController(modelRefreshClient(modelControls),
    { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(id)
    const navigation = controller.beginNavigation(true)
    controller.requestModelControlsRefresh()
    expect(modelControls).toHaveBeenCalledTimes(1)
    await expect(controller.open(id)).resolves.toBe(true)
    expect(controller.getSnapshot()).toMatchObject({ state: 'ready', navigationPending: false })
    await vi.waitFor(() => {
      expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('refreshed'))
    })
    expect(modelControls).toHaveBeenCalledTimes(2)
    controller.releaseNavigation(navigation)
    await Promise.resolve()
    expect(modelControls).toHaveBeenCalledTimes(2)
  } finally {
    await controller.close()
  }
})

it('coalesces invalidations during an in-flight background refresh into one follow-up read', async () => {
  const first = deferred<NativeModelControls>()
  const second = deferred<NativeModelControls>()
  const modelControls = vi.fn<NativeSessionClient['modelControls']>()
    .mockResolvedValueOnce(labeledModelControls('initial'))
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise)
  const controller = new NativeConversationController(modelRefreshClient(modelControls),
    { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select('session-refresh-in-flight' as SessionId)
    controller.requestModelControlsRefresh()
    expect(modelControls).toHaveBeenCalledTimes(2)
    controller.requestModelControlsRefresh()
    controller.requestModelControlsRefresh()
    expect(modelControls).toHaveBeenCalledTimes(2)
    first.resolve(labeledModelControls('intermediate'))
    await vi.waitFor(() => { expect(modelControls).toHaveBeenCalledTimes(3) })
    expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('intermediate'))
    second.resolve(labeledModelControls('final'))
    await vi.waitFor(() => {
      expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('final'))
    })
    expect(modelControls).toHaveBeenCalledTimes(3)
  } finally {
    first.resolve(labeledModelControls('initial'))
    second.resolve(labeledModelControls('initial'))
    await controller.close()
  }
})

it('discards an in-flight background read across Session switches and refreshes the new view', async () => {
  const first = 'session-read-before-switch' as SessionId
  const second = 'session-read-after-switch' as SessionId
  const stale = deferred<NativeModelControls>()
  const fresh = deferred<NativeModelControls>()
  const modelControls = vi.fn<NativeSessionClient['modelControls']>()
    .mockResolvedValueOnce(labeledModelControls('initial'))
    .mockImplementationOnce(() => stale.promise)
    .mockImplementationOnce(() => fresh.promise)
  const controller = new NativeConversationController(modelRefreshClient(modelControls),
    { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(first)
    controller.requestModelControlsRefresh()
    expect(modelControls).toHaveBeenCalledTimes(2)
    await controller.select(second)
    expect(controller.getSnapshot().selected).toBe(second)
    stale.resolve(labeledModelControls('stale'))
    await vi.waitFor(() => { expect(modelControls).toHaveBeenCalledTimes(3) })
    expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('initial'))
    fresh.resolve(labeledModelControls('current'))
    await vi.waitFor(() => {
      expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('current'))
    })
  } finally {
    stale.resolve(labeledModelControls('initial'))
    fresh.resolve(labeledModelControls('initial'))
    await controller.close()
  }
})

it('keeps background refresh failures local while retaining explicit refresh errors', async () => {
  const id = 'session-model-refresh-failure' as SessionId
  const modelControls = vi.fn<NativeSessionClient['modelControls']>()
    .mockResolvedValueOnce(labeledModelControls('initial'))
    .mockRejectedValueOnce(new Error('background catalog failure'))
    .mockResolvedValueOnce(labeledModelControls('recovered'))
    .mockRejectedValueOnce(new Error('explicit catalog failure'))
  const controller = new NativeConversationController(modelRefreshClient(modelControls),
    { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(id)
    controller.requestModelControlsRefresh()
    await vi.waitFor(() => { expect(modelControls).toHaveBeenCalledTimes(2) })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(controller.getSnapshot()).toMatchObject({
      state: 'ready', error: undefined, modelControls: labeledModelControls('initial'),
    })
    controller.requestModelControlsRefresh()
    await vi.waitFor(() => {
      expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('recovered'))
    })
    await controller.refreshModelControls()
    expect(controller.getSnapshot()).toMatchObject({
      state: 'ready', error: 'explicit catalog failure', modelControls: labeledModelControls('recovered'),
    })
  } finally {
    await controller.close()
  }
})

it('lets an explicit model refresh supersede an in-flight background read', async () => {
  const background = deferred<NativeModelControls>()
  const explicit = deferred<NativeModelControls>()
  const modelControls = vi.fn<NativeSessionClient['modelControls']>()
    .mockResolvedValueOnce(labeledModelControls('initial'))
    .mockImplementationOnce(() => background.promise)
    .mockImplementationOnce(() => explicit.promise)
  const controller = new NativeConversationController(modelRefreshClient(modelControls),
    { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select('session-explicit-race' as SessionId)
    controller.requestModelControlsRefresh()
    expect(modelControls).toHaveBeenCalledTimes(2)
    const reread = controller.refreshModelControls()
    expect(controller.getSnapshot().state).toBe('loading')
    expect(modelControls).toHaveBeenCalledTimes(3)
    background.resolve(labeledModelControls('background-stale'))
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(controller.getSnapshot().modelControls).toEqual(labeledModelControls('initial'))
    explicit.resolve(labeledModelControls('explicit-current'))
    await reread
    expect(controller.getSnapshot()).toMatchObject({
      state: 'ready', modelControls: labeledModelControls('explicit-current'),
    })
  } finally {
    background.resolve(labeledModelControls('initial'))
    explicit.resolve(labeledModelControls('initial'))
    await controller.close()
  }
})

it('discards an in-flight explicit model refresh after the controller closes', async () => {
  const pending = deferred<NativeModelControls>()
  const modelControls = vi.fn<NativeSessionClient['modelControls']>()
    .mockResolvedValueOnce(labeledModelControls('initial'))
    .mockImplementationOnce(() => pending.promise)
  const controller = new NativeConversationController(modelRefreshClient(modelControls),
    { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    const refresh = controller.refreshModelControls()
    const closing = controller.close()
    pending.resolve(labeledModelControls('late'))
    await Promise.all([refresh, closing])
    expect(controller.getSnapshot()).toMatchObject({
      state: 'closed', modelControls: labeledModelControls('initial'),
    })
  } finally {
    pending.resolve(labeledModelControls('initial'))
    await controller.close()
  }
})

it('discards a pending background refresh when the controller closes', async () => {
  const pending = deferred<NativeModelControls>()
  const modelControls = vi.fn<NativeSessionClient['modelControls']>()
    .mockResolvedValueOnce(labeledModelControls('initial'))
    .mockImplementationOnce(() => pending.promise)
  const controller = new NativeConversationController(modelRefreshClient(modelControls),
    { maxLiveTextChars: 100, maxLiveEvents: 10 })
  await controller.load()
  controller.requestModelControlsRefresh()
  expect(modelControls).toHaveBeenCalledTimes(2)
  const closing = controller.close()
  pending.resolve(labeledModelControls('late'))
  await closing
  expect(controller.getSnapshot()).toMatchObject({
    state: 'closed', modelControls: labeledModelControls('initial'),
  })
  controller.requestModelControlsRefresh()
  await Promise.resolve()
  expect(modelControls).toHaveBeenCalledTimes(2)
})

it('opens a running Session before settlement, reuses its transcript, and detaches without cancelling', async () => {
  let turnSignal: AbortSignal | undefined
  const attached = deferred<undefined>()
  const id = 'session-running' as SessionId
  const history = vi.fn(async (sessionId: SessionId) => ({ header: makeHeader(sessionId), events: [], inheritedEventCount: 0 }))
  const client = {
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async *follow(signal: AbortSignal) {
      yield { type: 'baseline' as const, items: [] }
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    history,
    async submissions() { return { throughSeq: -1, submissions: [] } },
    attach(_id: SessionId, _lastSeq: number, _observe: unknown, signal: AbortSignal, _onFollowError: unknown, detach: AbortSignal) {
      turnSignal = signal
      attached.resolve(undefined)
      return new Promise((resolve) => { detach.addEventListener('abort', () => { resolve(undefined) }, { once: true }) })
    },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    const opening = controller.open(id)
    await attached.promise
    await expect(opening).resolves.toBe(true)
    expect(controller.getSnapshot().state).toBe('sending')
    const navigation = controller.beginNavigation(true)
    await expect(controller.open(id)).resolves.toBe(true)
    expect(controller.getSnapshot()).toMatchObject({ state: 'sending', conversationOpenRevision: 1, navigationPending: false })
    expect(controller.isCurrentNavigation(navigation)).toBe(false)
    expect(history).toHaveBeenCalledOnce()
    expect(turnSignal?.aborted).toBe(false)
    await controller.deselect()
    expect(controller.getSnapshot()).toMatchObject({ state: 'ready', selected: undefined, events: [] })
    expect(turnSignal?.aborted).toBe(false)
    const reselect = controller.select(id)
    await expect(controller.deselect()).rejects.toThrow('operation already pending')
    await controller.close()
    await reselect
  } finally {
    await controller.close()
  }
})

it.each(['one-shot', 'continuable'] as const)('reads a verified %s child without admitting it as an interactive Session', async (mode) => {
  const parent = makeHeader('parent-with-a-workflow')
  const child: SessionHeader = { ...makeHeader('workflow-worker'), origin: 'subagent', parentSession: parent.id }
  const event: SessionEvent = { type: 'session/end-seed', seq: SessionSeq(0), time: 1, data: {} }
  const childRow: NativeSessionListItem = { header: child, titleProjection: { status: 'absent' },
    updatedAt: 2, blank: false, running: false, completed: true, runningSubagentCount: 0, hasActiveSchedule: false }
  const subagentHistory = vi.fn<NativeSessionClient['subagentHistory']>().mockResolvedValue({
    header: child, events: [event], inheritedEventCount: 0, mode,
  })
  const genericHistory = vi.fn(async () => ({ header: parent, events: [], inheritedEventCount: 0 }))
  const modeControls = vi.fn(async () => ({ current: null, options: [], revision: null, locked: false, canSelect: false,
    planMode: { available: false, active: false } }))
  const permissionControls = vi.fn(async () => ({ available: false, currentValue: null, options: [] }))
  const attach = vi.fn(async () => undefined)
  const client = {
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async *follow() { yield { type: 'baseline' as const, items: [childRow] } },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    subagentHistory, history: genericHistory, modeControls, permissionControls, attach,
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(child.id)
    await controller.idle()
    expect(controller.getSnapshot()).toMatchObject({ selected: child.id, header: child, events: [event], readOnly: true })
    expect(subagentHistory).toHaveBeenCalledWith({ parentSessionId: parent.id, childSessionId: child.id }, expect.any(AbortSignal))
    expect(() => controller.send('New instruction')).toThrow('this subagent transcript is read-only')
    await expect(controller.open(child.id)).resolves.toBe(false)
    expect(subagentHistory).toHaveBeenCalledOnce()
    expect(genericHistory).not.toHaveBeenCalled()
    expect(modeControls).not.toHaveBeenCalled()
    expect(permissionControls).not.toHaveBeenCalled()
    expect(attach).not.toHaveBeenCalled()
    await expect(controller.open(parent.id)).resolves.toBe(true)
    await controller.idle()
    expect(controller.getSnapshot()).toMatchObject({ selected: parent.id, header: parent, events: [] })
    expect(controller.getSnapshot().readOnly).toBeUndefined()
    await expect(controller.open(child.id)).resolves.toBe(true)
    expect(controller.getSnapshot()).toMatchObject({
      selected: parent.id, childInspection: { parentSessionId: parent.id, childSessionId: child.id },
    })
    expect(subagentHistory).toHaveBeenCalledOnce()
  } finally {
    await controller.close()
  }
})

it.each([
  { name: 'settles after opening', duringOpen: false, initiallyRunning: true },
  { name: 'settles while opening', duringOpen: true, initiallyRunning: true },
  { name: 'starts and completes while opening', duringOpen: true, initiallyRunning: false },
])('refreshes one-shot history when a worker $name', async ({ duringOpen, initiallyRunning }) => {
  const parent = makeHeader('workflow-root')
  const child: SessionHeader = { ...makeHeader('settling-worker'), origin: 'subagent', parentSession: parent.id }
  const starting: SessionEvent = { type: 'session/end-seed', seq: SessionSeq(0), time: 1, data: {} }
  const final: SessionEvent = { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } }
  const running: NativeSessionListItem = { header: child, titleProjection: { status: 'absent' },
    updatedAt: 1, blank: false, running: initiallyRunning, completed: false, runningSubagentCount: 0, hasActiveSchedule: false }
  const completed: NativeSessionListItem = { ...running, updatedAt: 2, running: false, completed: true }
  const frames = frameQueue<NativeSessionListFrame>()
  const initial = deferred<Awaited<ReturnType<NativeSessionClient['subagentHistory']>>>()
  const history = { mode: 'one-shot' as const, header: child, events: [starting], inheritedEventCount: 0 }
  const subagentHistory = vi.fn<NativeSessionClient['subagentHistory']>()
    .mockReturnValueOnce(initial.promise)
    .mockResolvedValueOnce({ ...history, events: [starting, final] })
  const client = {
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async *follow(signal: AbortSignal) {
      yield { type: 'baseline' as const, items: [running] }
      while (true) {
        const frame = await frames.take(signal)
        if (frame === undefined) return
        yield frame
      }
    },
    subagentHistory,
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    const opened = controller.select(child.id)
    await vi.waitFor(() => { expect(subagentHistory).toHaveBeenCalledOnce() })
    if (!duringOpen) {
      initial.resolve(history)
      await opened
      expect(controller.getSnapshot().events).toEqual([starting])
    }
    frames.publish({ type: 'upsert', item: completed })
    await vi.waitFor(() => { expect(controller.getSnapshot().sessions).toEqual([completed]) })
    if (duringOpen) {
      initial.resolve(history)
      await opened
    }
    await vi.waitFor(() => { expect(controller.getSnapshot().events).toEqual([starting, final]) })
    expect(subagentHistory).toHaveBeenLastCalledWith(
      { parentSessionId: parent.id, childSessionId: child.id }, expect.any(AbortSignal),
    )
    await controller.idle()
    await expect(controller.open(child.id)).resolves.toBe(false)
    expect(subagentHistory).toHaveBeenCalledTimes(2)
  } finally {
    initial.resolve(history)
    await controller.close()
  }
})

it('isolates delayed frames and late carrier errors while retaining title roster refresh', async () => {
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>()
  const firstFollowStarted = deferred<undefined>()
  const secondFollowStarted = deferred<undefined>()
  const thirdFollowStarted = deferred<undefined>()
  const secondTextPublished = deferred<undefined>()
  const firstSettlement = deferred<{ exitCode: number; answer: string }>()
  const secondSettlement = deferred<{ exitCode: number; answer: string }>()
  const thirdSettlement = deferred<{ exitCode: number; answer: string }>()
  const firstFollowFailure = deferred<unknown>()
  const secondFollowFailure = deferred<unknown>()
  const thirdFollowFailure = deferred<unknown>()
  const alphaTitlePublished = deferred<undefined>()
  const betaTitlePublished = deferred<undefined>()
  const settlements = new Map([
    ['a1', firstSettlement],
    ['a2', secondSettlement],
    ['a3', thirdSettlement],
  ])
  const failedStreams = new Set<string>()
  const encoder = new TextEncoder()
  let admissionCount = 0
  let promptCount = 0
  const cursorByAdmission = new Map<string, number>()
  const seedEvent: SessionEvent = { type: 'session/end-seed', seq: SessionSeq(0), time: 1, data: {} }
  let rows: NativeSessionListItem[] = [
    { header: makeHeader('session-alpha'), titleProjection: { status: 'absent' }, updatedAt: 1,
      blank: true, running: false, completed: false, runningSubagentCount: 0, hasActiveSchedule: false },
    { header: makeHeader('session-beta'), titleProjection: { status: 'absent' }, updatedAt: 1,
      blank: true, running: false, completed: false, runningSubagentCount: 0, hasActiveSchedule: false },
  ]
  const rosterFrames = frameQueue<NativeSessionListFrame>()
  const rpc = {
    async call(_channel: string, endpoint: string, payload: unknown) {
      if (endpoint === 'session/attach') return { ok: true as const, value: { admissionId: null } }
      if (endpoint === 'session/start') {
        const admissionId = `a${++admissionCount}`
        cursorByAdmission.set(admissionId, (payload as { lastSeq: number }).lastSeq)
        return { ok: true as const, value: { admissionId } }
      }
      const admissionId = (payload as { admissionId: string }).admissionId
      if (endpoint === 'session/await') return { ok: true as const, value: await settlements.get(admissionId)!.promise }
      if (endpoint === 'session/cancel') return { ok: true as const, value: { cancelled: false } }
      throw new Error(`unexpected endpoint ${endpoint}`)
    },
    async response(_channel: string, _endpoint: string, payload: unknown, signal: AbortSignal) {
      const admissionId = (payload as { admissionId: string }).admissionId
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          streams.set(admissionId, stream)
          const request = payload as { sessionId: string }
          const lastSeq = cursorByAdmission.get(admissionId)!
          stream.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'baseline', sessionId: request.sessionId,
            fromSeq: lastSeq, throughSeq: lastSeq })}\n\n`))
          signal.addEventListener('abort', () => { if (!failedStreams.has(admissionId)) stream.close() }, { once: true })
          if (admissionId === 'a1') firstFollowStarted.resolve(undefined)
          else if (admissionId === 'a2') secondFollowStarted.resolve(undefined)
          else thirdFollowStarted.resolve(undefined)
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    },
  } satisfies ClientConnectionRpc
  const transport = createNativeSessionClient(rpc, { maxFollowBufferChars: 10_000 })
  const followFailures = [firstFollowFailure, secondFollowFailure, thirdFollowFailure]
  const client: NativeSessionClient = {
    ...transport,
    prompt(sessionId, text, resume, signal, observe, images, onFollowError, lastSeq, detach, onAccepted) {
      const failure = followFailures[promptCount++]!
      return transport.prompt(sessionId, text, resume, signal, observe, images, (error) => {
        onFollowError?.(error)
        failure.resolve(error)
      }, lastSeq, detach, onAccepted)
    },
    async list() { return rows },
    async *follow(signal: AbortSignal) {
      yield { type: 'baseline', items: rows }
      while (true) {
        const frame = await rosterFrames.take(signal)
        if (frame === undefined) return
        yield frame
      }
    },
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async history(id) { return { header: makeHeader(id), events: [seedEvent], inheritedEventCount: 0 } },
  }
  const controller = new NativeConversationController(client, { maxLiveTextChars: 1_000, maxLiveEvents: 100 })
  const unsubscribe = controller.subscribe(() => {
    const snapshot = controller.getSnapshot()
    if (snapshot.liveText === 'SECOND_TURN_TEXT') secondTextPublished.resolve(undefined)
    if (snapshot.sessions.find(row => row.header.id === 'session-alpha')?.titleProjection.status === 'resolved') {
      alphaTitlePublished.resolve(undefined)
    }
    if (snapshot.sessions.find(row => row.header.id === 'session-beta')?.titleProjection.status === 'resolved') {
      betaTitlePublished.resolve(undefined)
    }
  })
  const push = (admissionId: string, frame: object): void => {
    streams.get(admissionId)!.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`))
  }
  const fail = (admissionId: string, error: Error): void => {
    failedStreams.add(admissionId)
    streams.get(admissionId)!.error(error)
  }

  try {
    await controller.load()
    await controller.select('session-alpha' as SessionId)
    const firstSend = controller.send('first')
    await firstFollowStarted.promise
    firstSettlement.resolve({ exitCode: 0, answer: 'FIRST_ANSWER' })
    await firstSend

    const secondSend = controller.send('second')
    await secondFollowStarted.promise
    push('a2', { type: 'text-start' })
    push('a2', { type: 'text', text: 'SECOND_TURN_TEXT' })
    await secondTextPublished.promise
    rows = rows.map(row => row.header.id === 'session-alpha'
      ? { ...row, titleProjection: { status: 'resolved', title: 'Late alpha title' } }
      : row)
    rosterFrames.publish({ type: 'upsert', item: rows.find(row => row.header.id === 'session-alpha')! })
    push('a1', { type: 'text-start' })
    push('a1', { type: 'text', text: 'FIRST_TURN_DELAYED_TEXT' })
    push('a1', { type: 'human', prompt: { kind: 'approval', id: 'old-human', toolName: 'old-tool' } })
    push('a1', { type: 'event', event: { type: 'session/end-seed', seq: 1, time: 2, data: {} } })
    push('a1', { type: 'title-updated' })
    await alphaTitlePublished.promise

    expect(controller.getSnapshot()).toMatchObject({ state: 'sending', selected: 'session-alpha', liveText: 'SECOND_TURN_TEXT' })
    expect(controller.getSnapshot().human).toBeUndefined()
    expect(controller.getSnapshot().events).toEqual([seedEvent])

    fail('a1', new Error('superseded alpha carrier failure'))
    expect(await firstFollowFailure.promise).toMatchObject({ message: 'superseded alpha carrier failure' })
    expect(controller.getSnapshot()).toMatchObject({ state: 'sending', selected: 'session-alpha', error: undefined,
      liveText: 'SECOND_TURN_TEXT' })

    secondSettlement.resolve({ exitCode: 0, answer: 'SECOND_ANSWER' })
    await secondSend
    await controller.select('session-beta' as SessionId)

    rows = rows.map(row => row.header.id === 'session-beta'
      ? { ...row, titleProjection: { status: 'resolved', title: 'Late beta title' } }
      : row)
    rosterFrames.publish({ type: 'upsert', item: rows.find(row => row.header.id === 'session-beta')! })
    push('a2', { type: 'text-start' })
    push('a2', { type: 'text', text: 'OLD_SESSION_TEXT' })
    push('a2', { type: 'human', prompt: { kind: 'approval', id: 'old-human-2', toolName: 'old-tool' } })
    push('a2', { type: 'event', event: { type: 'session/end-seed', seq: 1, time: 2, data: {} } })
    push('a2', { type: 'title-updated' })
    await betaTitlePublished.promise

    fail('a2', new Error('old alpha selection carrier failure'))
    expect(await secondFollowFailure.promise).toMatchObject({ message: 'old alpha selection carrier failure' })

    expect(controller.getSnapshot()).toMatchObject({ state: 'ready', selected: 'session-beta', error: undefined })
    expect(controller.getSnapshot().liveText).toBeUndefined()
    expect(controller.getSnapshot().human).toBeUndefined()
    expect(controller.getSnapshot().events).toEqual([seedEvent])

    const thirdSend = controller.send('third')
    await thirdFollowStarted.promise
    thirdSettlement.resolve({ exitCode: 0, answer: 'THIRD_ANSWER' })
    await thirdSend
    fail('a3', new Error('late beta carrier failure'))
    expect(await thirdFollowFailure.promise).toMatchObject({ message: 'late beta carrier failure' })
    expect(controller.getSnapshot()).toMatchObject({ state: 'ready', selected: 'session-beta', error: 'late beta carrier failure' })
    await controller.deselect()
    expect(controller.getSnapshot()).toMatchObject({ state: 'ready', selected: undefined, header: undefined, events: [],
      modeControls: undefined, permissionControls: undefined, submissions: undefined, error: undefined })
  } finally {
    unsubscribe()
    firstSettlement.resolve({ exitCode: 130, answer: '' })
    secondSettlement.resolve({ exitCode: 130, answer: '' })
    thirdSettlement.resolve({ exitCode: 130, answer: '' })
    await controller.close()
    await transport.close()
  }
})

it('keeps Host inbox acknowledgement and sequence ordering separate from turn settlement and selection', async () => {
  type Inbox = Awaited<ReturnType<NativeSessionClient['submissions']>>
  const alpha = 'alpha' as SessionId
  const beta = 'beta' as SessionId
  const turn = deferred<{ exitCode: number; answer: string }>()
  const retryTurn = deferred<{ exitCode: number; answer: string }>()
  let activeTurn = turn.promise
  let promptCount = 0
  let observe: Parameters<NativeSessionClient['prompt']>[4]
  let inbox: Inbox = { throughSeq: -1, submissions: [] }
  let durableHistory: SessionEvent[] = []
  const reads: ReturnType<typeof deferred<Inbox>>[] = []
  const calls: { id: string; text: string; placement: string }[] = []
  let delayRead = false
  let rejectNext = false
  let holdQueue = false
  let loseNextQueueAck = false
  const lateAcknowledgement = deferred<Awaited<ReturnType<NativeSessionClient['queue']>>>()
  let requestId: Parameters<NativeSessionClient['queue']>[2] | undefined
  const transport = createNativeSessionClient({ async call() { throw new Error('unexpected transport') } },
    { maxFollowBufferChars: 10_000 })
  const client: NativeSessionClient = {
    ...transport,
    async *follow() { yield { type: 'baseline', items: [] } },
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async modeControls() { return { current: null, options: [], revision: null, locked: true, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async history(id) { return { header: makeHeader(id), events: durableHistory, inheritedEventCount: 0 } },
    async submissions() {
      if (!delayRead) return inbox
      const read = deferred<Inbox>()
      reads.push(read)
      return read.promise
    },
    prompt(_id, text, _resume, signal, next, _images, _onFollowError, _lastSeq, _detach, onAccepted) {
      onAccepted?.()
      promptCount++; if (text === 'retry after settle') expect(controller.getSnapshot().events.at(-1)?.seq).toBe(SessionSeq(13))
      observe = next
      signal?.addEventListener('abort', () => { turn.resolve({ exitCode: 130, answer: '' }) }, { once: true })
      return activeTurn
    },
    async queue(_id, text, id) {
      calls.push({ id, text, placement: 'queued' })
      requestId = id
      if (loseNextQueueAck) {
        loseNextQueueAck = false
        inbox = { throughSeq: SessionSeq(12), submissions: [{ requestId: id, placement: 'queued', status: 'accepted', message: {
          id: String(id) as Inbox['submissions'][number]['message']['id'], role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text }],
        } }] }
        throw new Error('lost acknowledgement')
      }
      if (rejectNext) { rejectNext = false; throw new Error('not accepted') }
      if (holdQueue) return lateAcknowledgement.promise
      return { requestId: id, placement: 'queued', status: 'accepted' }
    },
    async steer(_id, text, id) {
      calls.push({ id, text, placement: 'steering' })
      return { requestId: id, placement: 'steering', status: 'accepted' }
    },
  }
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 100 })
  try {
    await controller.load()
    await controller.select(alpha)
    const sending = controller.send('start')
    expect(() => controller.create()).toThrow('operation already pending')
    expect(controller.getSnapshot()).toMatchObject({ selected: alpha, state: 'sending' })
    const navigation = controller.beginNavigation(true)
    const callsBeforeNavigation = calls.length
    expect(await controller.submitPending('during navigation', 'queued')).toBe(false)
    expect(calls).toHaveLength(callsBeforeNavigation)
    controller.releaseNavigation(navigation)
    rejectNext = true
    expect(await controller.submitPending('later', 'queued')).toBe(false)
    expect(controller.getSnapshot()).toMatchObject({ state: 'sending', submissionError: 'not accepted' })
    expect(await controller.submitPending('later', 'queued')).toBe(true)
    expect(calls[0]?.id).toBe(calls[1]?.id)
    expect(requestId).toBeDefined()
    expect(await controller.submitPending('next step', 'steering')).toBe(true)
    expect(calls[2]).toMatchObject({ text: 'next step', placement: 'steering' })
    // The mutation reply never invents a pending message absent from the Host snapshot.
    expect(controller.getSnapshot().submissions?.submissions).toEqual([])

    delayRead = true
    observe?.({ type: 'submission-update', requestId: requestId!, status: 'accepted' })
    observe?.({ type: 'submission-update', requestId: requestId!, status: 'settled' })
    expect(reads).toHaveLength(2)
    reads[1]!.resolve({ throughSeq: SessionSeq(9), submissions: [] })
    await reads[1]!.promise
    await Promise.resolve()
    reads[0]!.resolve({ throughSeq: SessionSeq(2), submissions: [] })
    await reads[0]!.promise
    await Promise.resolve()
    expect(controller.getSnapshot().submissions?.throughSeq).toBe(9)

    delayRead = false
    const pendingId = requestId!
    inbox = { throughSeq: SessionSeq(10), submissions: [{ requestId: pendingId, placement: 'queued', status: 'accepted', message: {
      id: String(pendingId) as Inbox['submissions'][number]['message']['id'], role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: 'Still waiting in the last read' }],
    } }] }
    holdQueue = true
    const lateSubmission = controller.submitPending('concurrent settlement', 'queued')
    expect(controller.getSnapshot().submissionBusy).toBe(true)
    expect(await controller.submitPending('duplicate click', 'queued')).toBe(false)
    turn.resolve({ exitCode: 0, answer: '' })
    await sending
    expect(controller.getSnapshot().state).toBe('ready')
    expect(controller.getSnapshot().submissions?.submissions).toHaveLength(1)
    delayRead = true
    observe?.({ type: 'submission-update', requestId: pendingId, status: 'settled' })
    expect(reads).toHaveLength(3)
    const updatedInbox = deferred<undefined>()
    const stopObservingInbox = controller.subscribe(() => {
      if (controller.getSnapshot().submissions?.throughSeq === 11) updatedInbox.resolve(undefined)
    })
    try {
      reads[2]!.resolve({ throughSeq: SessionSeq(11), submissions: [] })
      await updatedInbox.promise
      expect(controller.getSnapshot().submissions).toEqual({ throughSeq: 11, submissions: [] })
    } finally { stopObservingInbox() }
    const oldRead = controller.refreshPendingSubmissions()
    delayRead = false
    inbox = { throughSeq: -1, submissions: [] }
    await controller.select(beta)
    lateAcknowledgement.resolve({ requestId: requestId!, placement: 'queued', status: 'accepted' })
    expect(await lateSubmission).toBe(true)
    expect(controller.getSnapshot()).toMatchObject({ selected: beta, state: 'ready', submissionBusy: false })
    reads[3]!.resolve({ throughSeq: SessionSeq(20), submissions: [] })
    await oldRead
    const readCount = reads.length
    observe?.({ type: 'submission-update', requestId: pendingId, status: 'settled' })
    expect(reads).toHaveLength(readCount)
    expect(controller.getSnapshot()).toMatchObject({ selected: beta, state: 'ready', submissions: { throughSeq: -1 } })

    holdQueue = false
    activeTurn = retryTurn.promise
    const retryingTurn = controller.send('lost acknowledgement turn')
    loseNextQueueAck = true
    const callsBeforeLostAck = calls.length
    expect(await controller.submitPending('retry after settle', 'queued')).toBe(false)
    expect(calls).toHaveLength(callsBeforeLostAck + 1)
    const lostAckRequestId = requestId!
    retryTurn.resolve({ exitCode: 0, answer: '' })
    await retryingTurn
    expect(controller.getSnapshot().state).toBe('ready')

    inbox = { throughSeq: SessionSeq(13), submissions: [] }
    durableHistory = [{ type: 'user/message', seq: SessionSeq(13), time: 1,
      data: { id: 'unrelated-request', role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: 'retry after settle' }] }, surfaceOp: 'append' } as unknown as SessionEvent]
    const promptsBeforeRetry = promptCount
    delayRead = true
    const cancellingRetry = controller.send('retry after settle')
    controller.cancel()
    delayRead = false
    reads[4]!.resolve(inbox)
    await cancellingRetry
    expect(controller.getSnapshot()).toMatchObject({ state: 'ready', error: undefined })
    expect(promptCount).toBe(promptsBeforeRetry)
    const callsBeforeRetry = calls.length
    delayRead = true
    const retryingAbsent = controller.send('retry after settle')
    observe?.({ type: 'submission-update', requestId: lostAckRequestId, status: 'settled' })
    delayRead = false
    reads[6]!.resolve(inbox)
    reads[5]!.resolve(inbox)
    await retryingAbsent
    expect(promptCount).toBe(promptsBeforeRetry + 1)
    expect(calls).toHaveLength(callsBeforeRetry)
    expect(inbox.submissions).toEqual([])
    expect(controller.getSnapshot()).toMatchObject({ submissions: { throughSeq: 13, submissions: [] }, submissionError: undefined })
    expect(controller.getSnapshot().events.some(event => event.seq === SessionSeq(13))).toBe(true)
    await controller.send('retry after settle')
    expect(promptCount).toBe(promptsBeforeRetry + 2)
    expect(calls).toHaveLength(callsBeforeRetry)
  } finally {
    lateAcknowledgement.resolve({ requestId: requestId!, placement: 'queued', status: 'accepted' })
    for (const read of reads) read.resolve({ throughSeq: -1, submissions: [] })
    turn.resolve({ exitCode: 130, answer: '' })
    retryTurn.resolve({ exitCode: 130, answer: '' })
    await controller.close()
    await transport.close()
  }
})

it('settles a ready retry from the accepted Host submission before prompting again', async () => {
  type Inbox = Awaited<ReturnType<NativeSessionClient['submissions']>>
  const sessionId = 'accepted-retry' as SessionId
  const item: NativeSessionListItem = { header: makeHeader(sessionId), titleProjection: { status: 'absent' },
    updatedAt: 1, blank: true, running: false, completed: false, runningSubagentCount: 0, hasActiveSchedule: false }
  const turn = deferred<{ exitCode: number; answer: string }>()
  const transport = createNativeSessionClient({ async call() { throw new Error('unexpected transport') } },
    { maxFollowBufferChars: 10_000 })
  let promptCount = 0
  let inbox: Inbox = { throughSeq: -1, submissions: [] }
  const client: NativeSessionClient = {
    ...transport,
    async *follow() { yield { type: 'baseline', items: [item] } },
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async history(id) { return { header: makeHeader(id), events: [], inheritedEventCount: 0 } },
    async submissions() { return inbox },
    prompt(_id, _text, _resume, _signal, _observe, _images, _onFollowError, _lastSeq, _detach, onAccepted) {
      onAccepted?.()
      promptCount++
      return turn.promise
    },
    async queue(_id, text, requestId) {
      inbox = { throughSeq: SessionSeq(1), submissions: [{ requestId, placement: 'queued', status: 'accepted', message: {
        id: String(requestId) as Inbox['submissions'][number]['message']['id'], role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text }],
      } }] }
      throw new Error('lost acknowledgement')
    },
  }
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 100 })
  try {
    await controller.load()
    await controller.select(sessionId)
    const firstSend = controller.send('retry this accepted text')
    expect(await controller.submitPending('retry this accepted text', 'queued')).toBe(false)
    expect(inbox.submissions[0]).toMatchObject({ status: 'accepted', message: { content: [{ text: 'retry this accepted text' }] } })
    turn.resolve({ exitCode: 0, answer: '' })
    await firstSend
    expect(controller.getSnapshot().state).toBe('ready')

    await controller.send('retry this accepted text')
    expect(promptCount).toBe(1)
    expect(controller.getSnapshot()).toMatchObject({ state: 'ready', submissions: { throughSeq: 1 }, error: undefined })
  } finally {
    turn.resolve({ exitCode: 130, answer: '' })
    await controller.close()
    await transport.close()
  }
})

it('follows the root turn a slash command left pending input for', async () => {
  const id = 'session-command-turn' as SessionId
  const seeded: SessionEvent = { type: 'session/end-seed', seq: SessionSeq(0), time: 1, data: {} }
  const started: SessionEvent = { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } }
  const appended: SessionEvent = { type: 'session/end-seed', seq: SessionSeq(2), time: 1, data: {} }
  const lastSeqs: number[] = []
  let attaches = 0
  const client = {
    async status() { return { status: 'running' as const } },
    async *follow() { yield { type: 'baseline' as const, items: [] } },
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async history() {
      const events = attaches === 0 ? [seeded] : attaches === 1 ? [seeded, started] : [seeded, started, appended]
      return { header: makeHeader(id), events, inheritedEventCount: 0 }
    },
    async submissions() { return { throughSeq: 0, submissions: [] } },
    async attach(_id: SessionId, lastSeq: number, observe: (frame: unknown) => void) {
      lastSeqs.push(lastSeq)
      observe({ type: 'baseline', sessionId: id, fromSeq: lastSeq, throughSeq: lastSeq })
      const next = lastSeq === 0 ? started : lastSeq === 1 ? appended : undefined
      if (next !== undefined) observe({ type: 'event', event: next })
      attaches++
      return { exitCode: 0 }
    },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(id)
    lastSeqs.length = 0
    await controller.followCommandTurn(id)
    expect(lastSeqs).toEqual([1])
    expect(controller.getSnapshot()).toMatchObject({ state: 'ready', events: [seeded, started, appended] })
  } finally {
    await controller.close()
  }
})

it('re-reads durable history when a slash command started no turn', async () => {
  const id = 'session-command-idle' as SessionId
  const appended: SessionEvent = { type: 'session/end-seed', seq: SessionSeq(1), time: 1, data: {} }
  const pendingStatus = deferred<{ status: 'idle' }>()
  let deferStatus = false
  let statusReads = 0
  let historyReads = 0
  let attaches = 0
  const client = {
    async status() {
      statusReads++
      return deferStatus ? pendingStatus.promise : { status: 'idle' as const }
    },
    async *follow() { yield { type: 'baseline' as const, items: [] } },
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async history() {
      historyReads++
      const events: SessionEvent[] = historyReads === 1 ? [] : [appended]
      return { header: makeHeader(id), events, inheritedEventCount: 0 }
    },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async attach() { attaches++; return undefined },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(id)
    await controller.followCommandTurn(id)
    expect(attaches).toBe(1)
    expect(historyReads).toBe(3)
    expect(controller.getSnapshot().events).toEqual([appended])

    deferStatus = true
    const settling = controller.followCommandTurn(id)
    controller.clear()
    pendingStatus.resolve({ status: 'idle' })
    await settling
    expect(historyReads).toBe(3)
    const statusReadsAfterClear = statusReads
    await controller.followCommandTurn(id)
    expect(statusReads).toBe(statusReadsAfterClear)
    expect(controller.getSnapshot().events).toEqual([])
  } finally {
    await controller.close()
  }
})

it('opens a grandchild transcript with its direct parent and child ids', async () => {
  const root = makeHeader('fleet-root')
  const child: SessionHeader = { ...makeHeader('fleet-child'), origin: 'subagent', parentSession: root.id }
  const grandchild: SessionHeader = { ...makeHeader('fleet-grandchild'), origin: 'subagent', parentSession: child.id }
  const row = (header: SessionHeader): NativeSessionListItem => ({ header, titleProjection: { status: 'absent' },
    updatedAt: 1, blank: false, running: false, completed: true, runningSubagentCount: 0, hasActiveSchedule: false })
  const client = {
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async *follow() { yield { type: 'baseline' as const, items: [row(root), row(child), row(grandchild)] } },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async history() { return { header: root, events: [], inheritedEventCount: 0 } },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async attach() { return undefined },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    await controller.select(root.id)
    await controller.idle()
    await expect(controller.open(grandchild.id)).resolves.toBe(true)
    expect(controller.getSnapshot()).toMatchObject({
      selected: root.id,
      childInspection: { parentSessionId: child.id, childSessionId: grandchild.id },
    })
    expect(controller.getSnapshot().readOnly).toBeUndefined()
  } finally {
    await controller.close()
  }
})

it('opens a child through its root and refuses a child outside the selected workspace', async () => {
  const root = makeHeader('fleet-root')
  const other = makeHeader('other-root')
  const child: SessionHeader = { ...makeHeader('fleet-child'), origin: 'subagent', parentSession: root.id }
  const orphan: SessionHeader = { ...makeHeader('orphan-child'), origin: 'subagent' }
  const row = (header: SessionHeader): NativeSessionListItem => ({ header, titleProjection: { status: 'absent' },
    updatedAt: 1, blank: false, running: false, completed: true, runningSubagentCount: 0, hasActiveSchedule: false })
  const released: SessionId[] = []
  const client = {
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async *follow() { yield { type: 'baseline' as const, items: [row(root), row(other), row(child), row(orphan)] } },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async history(id: SessionId) {
      if (id === other.id) return { header: { ...other, origin: 'subagent', parentSession: root.id }, events: [], inheritedEventCount: 0 }
      return { header: root, events: [], inheritedEventCount: 0 }
    },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async attach() { return undefined },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 }, async (id) => {
    released.push(id)
    return () => { released.push(id) }
  })
  try {
    await controller.load()
    await expect(controller.open(orphan.id)).resolves.toBe(false)
    await expect(controller.open(child.id)).resolves.toBe(true)
    expect(controller.getSnapshot()).toMatchObject({
      selected: root.id, childInspection: { parentSessionId: root.id, childSessionId: child.id },
    })
    expect(released.filter(id => id === root.id).length).toBeGreaterThan(0)
    await controller.select(other.id)
    expect(controller.getSnapshot().error).toContain('open the subagent from its parent Workspace')
  } finally { await controller.close() }
})

it('refuses a grandchild outside the selected workspace and an inspection with no child', async () => {
  const root = makeHeader('fleet-root')
  const other = makeHeader('other-root')
  const child: SessionHeader = { ...makeHeader('fleet-child'), origin: 'subagent', parentSession: root.id }
  const grandchild: SessionHeader = { ...makeHeader('fleet-grandchild'), origin: 'subagent', parentSession: child.id }
  const row = (header: SessionHeader): NativeSessionListItem => ({ header, titleProjection: { status: 'absent' },
    updatedAt: 1, blank: false, running: false, completed: true, runningSubagentCount: 0, hasActiveSchedule: false })
  const client = {
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async *follow() { yield { type: 'baseline' as const, items: [row(root), row(other), row(child), row(grandchild)] } },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async history() { return { header: other, events: [], inheritedEventCount: 0 } },
    async modeControls() { return { current: null, options: [], revision: null, locked: false, canSelect: false,
      planMode: { available: false, active: false } } },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async attach() { return undefined },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  try {
    await controller.load()
    expect(controller.inspectChildren()).toBe(false)
    await controller.select(other.id)
    await controller.idle()
    expect(controller.inspectChildren(grandchild.id)).toBe(false)
    await expect(controller.open(grandchild.id)).resolves.toBe(false)
  } finally { await controller.close() }
})
