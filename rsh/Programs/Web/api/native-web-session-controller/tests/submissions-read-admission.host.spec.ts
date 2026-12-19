/** Read-only session/submissions admission beside session/mode-controls. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as storagePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import type { NativeSessionPersistenceOperations, SessionAccess, SessionPersistenceOpenOptions } from '@redspark/rsh-session-persistence/native'
import type { SessionHandle } from '@redspark/rsh-session-persistence/native'
import { plugin as agentPlugin, NativeAgentId, type NativeAgentExecution, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as executionPlugin, type NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution'
import { plugin as modelExecutionPlugin } from '@redspark/rsh-native-model-execution/native'
import { plugin as meterPlugin } from '@redspark/rsh-token-meter/native'
import { plugin as approvalPlugin, type NativeApprovalServiceDefinition } from '@redspark/rsh-native-approval/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { createNativeSessionClient, nativeSubmissionRequestId } from '@redspark/rsh-client-native-session/native'
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import { NativeConversationController } from '@redspark/rsh-client-native-application/controller'
import { SessionId } from '@redspark/rsh-session/native'
import { MockAdapter, textResponse, toolCallResponse } from '../../../../../Tests/test-support/llm-replay/tests/mock-adapter.ts'
import type { GenerateOptions, StreamChunk } from '@redspark/rsh-llm/native'
import { NativeHeadlessApplication, plugin as appPlugin } from '@redspark/rsh-native-headless/native'
import { NativeWebSessionService, resolveNativeWebSessionConfig } from '../src/native.ts'

interface WriteGate {
  readonly entered: Promise<void>
  release(): void
}

interface SubmissionsReadGate {
  readonly entered: Promise<void>
  readonly signal: () => AbortSignal | undefined
  release(error?: unknown): void
}

async function harness(options?: {
  readonly maxPendingRequests?: number
  readonly stream?: (request: GenerateOptions) => AsyncIterable<StreamChunk>
  readonly onGuardedTool?: () => void | Promise<void>
}) {
  const root = await mkdtemp(join(tmpdir(), 'rsh-submissions-read-'))
  const scope = new NativeScope()
  const lifetime = new AbortController()
  let app: NativeHeadlessApplication | undefined
  let storage: NativeSessionPersistenceOperations | undefined
  let agents: NativeAgentRegistry | undefined
  let active: NativeActiveSessionOperations | undefined
  let approval: NativeApprovalServiceDefinition | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'submissions-read-capture', targets: ['host'],
    requires: ['application', 'sessionPersistence', 'agents', 'activeSessions', 'approval', 'tools'], provides: [],
    resolve: () => (context) => {
      const application = context.require('application')
      if (!(application instanceof NativeHeadlessApplication)) throw new Error('missing native headless')
      app = application
      storage = context.require('sessionPersistence')
      agents = context.require('agents')
      active = context.require('activeSessions')
      approval = context.require('approval')
      if (options?.onGuardedTool !== undefined) {
        const onGuarded = options.onGuardedTool
        const tools = context.require('tools')
        context.effect(tools.register({
          schema: { name: 'guarded', description: 'Guarded admission fixture.',
            parameters: { type: 'object', properties: {}, additionalProperties: false } },
          approval: { reason: 'Confirm while submission reads are saturated.' },
          execute: async () => {
            await onGuarded()
            return { isError: false, content: [{ type: 'text', text: 'guarded executed' }] }
          },
        }, scope))
      }
    },
  }
  const modelProvider: NativePlugin = {
    apiVersion: 1, name: 'submissions-read-model', targets: ['host'],
    requires: [], provides: ['model'], resolve: () => (context) => {
      const stream = options?.stream
      if (stream === undefined) {
        context.provide('model', new MockAdapter([]))
        return
      }
      const gatedStream = stream
      class GatedAdapter extends MockAdapter {
        override stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
          return gatedStream(request)
        }
      }
      context.provide('model', new GatedAdapter([]))
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: capture, scope, config: undefined },
    { plugin: appPlugin, scope, config: { cwd: root, provider: 'mock', model: 'parent', systemPrompt: 'Parent.', maxSteps: 2, builtinTools: false } },
    { plugin: executionPlugin, scope, config: undefined },
    { plugin: agentPlugin, scope, config: undefined },
    { plugin: approvalPlugin, scope, config: undefined },
    { plugin: toolsPlugin, scope, config: undefined },
    { plugin: modelExecutionPlugin, scope, config: undefined },
    { plugin: meterPlugin, scope, config: undefined },
    { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
    { plugin: storagePlugin, scope, config: { root: join(root, 'sessions'), compression: 'none' } },
    { plugin: modelProvider, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (app === undefined || storage === undefined || agents === undefined || active === undefined || approval === undefined) {
    throw new Error('missing submissions-read fixture services')
  }
  const persistence = storage
  const open = persistence.open.bind(persistence)
  let gate: { entered: PromiseWithResolvers<undefined>; release: PromiseWithResolvers<undefined> } | undefined
  persistence.open = (id: SessionId, access: SessionAccess, options?: SessionPersistenceOpenOptions): Promise<SessionHandle> => {
    const pending = access === 'write' ? gate : undefined
    if (pending === undefined) return open(id, access, options)
    gate = undefined
    pending.entered.resolve(undefined)
    return pending.release.promise.then(() => {
      options?.signal?.throwIfAborted()
      return open(id, access, options)
    })
  }
  const service = new NativeWebSessionService(app, persistence, active, resolveNativeWebSessionConfig({
    cwd: root, provider: 'mock', model: 'parent', systemPrompt: 'Parent.', maxSteps: 2, builtinTools: false,
    maxPendingRequests: options?.maxPendingRequests ?? 4, maxHistoryEvents: 50, maxPromptChars: 1000, maxFollowBufferBytes: 100_000,
    maxFollowers: 2, maxPendingHumanRequests: 2,
  }), lifetime.signal)
  const humanDisposers: (() => Promise<void>)[] = []
  service.bindHuman({
    own: (dispose) => {
      const cleanup = async (): Promise<void> => { await dispose() }
      humanDisposers.push(cleanup)
      return cleanup
    },
    scope,
  }, approval)
  const signal = lifetime.signal
  return {
    service, agents, active, signal,
    armWriteGate(): WriteGate {
      const entered = Promise.withResolvers<undefined>()
      const release = Promise.withResolvers<undefined>()
      gate = { entered, release }
      return { entered: entered.promise, release: () => { release.resolve(undefined) } }
    },
    async createSession(): Promise<SessionId> {
      const created = await service.handle('session/create', {}, signal)
      if (!created.ok || created.value === null || typeof created.value !== 'object' || !('sessionId' in created.value)
        || typeof created.value.sessionId !== 'string') {
        throw new Error(created.ok ? 'session/create returned no session id' : created.error.message)
      }
      return SessionId(created.value.sessionId)
    },
    execution(sessionId: SessionId): NativeAgentExecution {
      const agent = agents!.get(NativeAgentId(sessionId))
      if (agent === undefined) throw new Error('missing session agent')
      return agents!.execution(agent)
    },
    async close(): Promise<void> {
      gate?.release.resolve(undefined)
      for (const dispose of humanDisposers) await dispose()
      lifetime.abort()
      await service.close()
      await host.stop()
      await rm(root, { recursive: true, force: true })
    },
  }
}

async function createControllerHarness(options?: {
  readonly maxPendingRequests?: number
  readonly stream?: (request: GenerateOptions) => AsyncIterable<StreamChunk>
  readonly onGuardedTool?: () => void | Promise<void>
}) {
  const state = await harness(options)
  const submissionsScope = new AsyncLocalStorage<boolean>()
  let activeSubmissionsCalls = 0
  const queuedReadGates: Array<{
    entered: PromiseWithResolvers<undefined>
    release: PromiseWithResolvers<undefined>
    failure?: unknown
    signal?: AbortSignal | undefined
  }> = []
  const allReadGates: typeof queuedReadGates = []
  const activeFollowRequests = new Set<Request>()
  const rpc: ClientConnectionRpc = {
    call: async (_target, endpoint, payload, signal) => {
      if (endpoint !== 'session/submissions') {
        return state.service.handle(endpoint, payload, signal ?? state.signal)
      }
      activeSubmissionsCalls++
      try {
        return await submissionsScope.run(true, () => state.service.handle(endpoint, payload, signal ?? state.signal))
      } finally {
        activeSubmissionsCalls--
      }
    },
    response: async (_target, endpoint, payload, signal) => {
      const request = new Request(`http://localhost/api/${endpoint}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
      })
      if (signal !== undefined && !signal.aborted) {
        // Keep synthetic Request alive so V8 GC does not drop Node's internal AbortSignal forwarding before abort fires.
        activeFollowRequests.add(request)
        signal.addEventListener('abort', () => { activeFollowRequests.delete(request) }, { once: true })
      }
      if (endpoint === 'native-session/list-follow') return state.service.followList(request)
      if (endpoint !== 'native-session/follow') throw new Error(`unexpected response endpoint ${endpoint}`)
      const raw = await state.service.follow(request)
      if (!raw.ok || raw.body === null) return raw
      // Yield across a macrotask tick so RPC replies and SSE frames separate as on real HTTP sockets.
      const body = raw.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          return new Promise<void>((resolve) => {
            setImmediate(() => { controller.enqueue(chunk); resolve() })
          })
        },
      }))
      return new Response(body, { status: raw.status, headers: raw.headers })
    },
  }
  const client = createNativeSessionClient(rpc, { maxFollowBufferChars: 100_000 })
  const conversation = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 200 })
  await conversation.load()
  const sessionId = await state.createSession()
  await conversation.select(sessionId)
  return {
    state, client, conversation, sessionId,
    activeSubmissionsCount: () => activeSubmissionsCalls,
    attachReadGates(): { queueGate: () => SubmissionsReadGate; releaseAll: () => void } {
      const owner = state.active.owners().find(candidate => candidate.session.id === sessionId && candidate.invocation === 'root')
      if (owner === undefined) throw new Error('missing active root owner')
      const readEvents = owner.readEvents.bind(owner)
      owner.readEvents = async (readOptions) => {
        if (submissionsScope.getStore() === true) {
          const gate = queuedReadGates.shift()
          if (gate !== undefined) {
            gate.signal = readOptions?.signal
            gate.entered.resolve(undefined)
            await gate.release.promise
            readOptions?.signal?.throwIfAborted()
            if (gate.failure !== undefined) throw gate.failure
          }
        }
        return readEvents(readOptions)
      }
      return {
        queueGate(): SubmissionsReadGate {
          const entry: typeof queuedReadGates[number] = {
            entered: Promise.withResolvers<undefined>(),
            release: Promise.withResolvers<undefined>(),
          }
          queuedReadGates.push(entry)
          allReadGates.push(entry)
          return {
            entered: entry.entered.promise,
            signal: () => entry.signal,
            release(error?: unknown) {
              if (error !== undefined) entry.failure = error
              entry.release.resolve(undefined)
            },
          }
        },
        releaseAll() {
          queuedReadGates.length = 0
          for (const entry of allReadGates) entry.release.resolve(undefined)
        },
      }
    },
    async close(skipServiceClose = false) {
      queuedReadGates.length = 0
      for (const entry of allReadGates) entry.release.resolve(undefined)
      await conversation.close()
      await client.close()
      activeFollowRequests.clear()
      if (!skipServiceClose) await state.close()
    },
  }
}

async function ctxQueueAndWaitRead(
  client: ReturnType<typeof createNativeSessionClient>,
  sessionId: SessionId,
  rawId: string,
  gate: SubmissionsReadGate,
) {
  const submissionId = nativeSubmissionRequestId(rawId)
  await expect(client.queue(sessionId, `queued:${rawId}`, submissionId)).resolves.toMatchObject({
    requestId: submissionId, placement: 'queued', status: 'accepted',
  })
  await gate.entered
  return submissionId
}

it('returns submissions while a read-only mode-controls read holds idle admission', async () => {
  const state = await harness()
  const held: WriteGate[] = []
  try {
    const sessionId = await state.createSession()
    const execution = state.execution(sessionId)
    const runMaintenance = execution.runMaintenance.bind(execution)
    let admissions = 0
    let overlapping: { readonly kind: 'queued' } | { readonly kind: 'rejected'; readonly error: unknown } | undefined
    execution.runMaintenance = (task, options) => {
      const index = ++admissions
      try {
        const pending = runMaintenance(task, options)
        if (index === 2) overlapping = { kind: 'queued' }
        return pending
      } catch (error: unknown) {
        if (index === 2) overlapping = { kind: 'rejected', error }
        throw error
      }
    }
    const gate = state.armWriteGate()
    held.push(gate)
    // The resume write open runs only after runMaintenance claims the Agent and before an owner is published.
    const modeControls = state.service.handle('session/mode-controls', { sessionId }, state.signal)
    await gate.entered
    const submissions = state.service.handle('session/submissions', { sessionId }, state.signal)
    await vi.waitFor(() => { expect(overlapping).toEqual({ kind: 'queued' }) })
    gate.release()
    await expect(modeControls).resolves.toMatchObject({ ok: true, value: { planMode: { available: false, active: false } } })
    await expect(submissions).resolves.toMatchObject({ ok: true, value: { submissions: [] } })
  } finally {
    for (const gate of held) gate.release()
    await state.close()
  }
})

it('refuses a submissions read and a submission edit while exclusive maintenance is admitted', async () => {
  const state = await harness()
  const held: WriteGate[] = []
  try {
    const sessionId = await state.createSession()
    const gate = state.armWriteGate()
    held.push(gate)
    const edit = state.service.handle('session/submission/edit', {
      sessionId, requestId: 'pending-edit', text: 'mutate the inbox',
    }, state.signal)
    await gate.entered
    await expect(state.service.handle('session/submissions', { sessionId }, state.signal)).resolves.toEqual({
      ok: false, error: { code: 'native/session', message: 'native-agent: Agent is busy', details: {} },
    })
    await expect(state.service.handle('session/submission/edit', {
      sessionId, requestId: 'second-edit', text: 'still exclusive',
    }, state.signal)).resolves.toMatchObject({
      ok: false, error: { code: 'native/session', message: 'native-agent: Agent is busy', details: { requestId: 'second-edit' } },
    })
    gate.release()
    await expect(edit).resolves.toEqual({
      ok: true, value: { requestId: 'pending-edit', outcome: 'stale' },
    })
  } finally {
    for (const gate of held) gate.release()
    await state.close()
  }
})

it('returns the submissions snapshot when mode-controls is idle', async () => {
  const state = await harness()
  try {
    const sessionId = await state.createSession()
    const snapshot = await state.service.handle('session/submissions', { sessionId }, state.signal)
    expect(snapshot).toMatchObject({ ok: true, value: { submissions: [] } })
    if (!snapshot.ok || snapshot.value === null || typeof snapshot.value !== 'object' || !('throughSeq' in snapshot.value)) {
      throw new Error('session/submissions returned no snapshot')
    }
    expect(typeof snapshot.value.throughSeq).toBe('number')
  } finally {
    await state.close()
  }
})

it('does not fail editSubmission with capacity when SSE submission-update triggers submissions during a bounded active turn', async () => {
  const turnEntered = Promise.withResolvers<undefined>()
  const releaseTurn = Promise.withResolvers<undefined>()
  const editEntered = Promise.withResolvers<undefined>()
  const releaseEdit = Promise.withResolvers<undefined>()
  let streamCalls = 0
  let armedEditGate = false
  const ctx = await createControllerHarness({
    maxPendingRequests: 2,
    async *stream() {
      if (streamCalls++ === 0) {
        turnEntered.resolve(undefined)
        await releaseTurn.promise
      }
      yield* textResponse('done')
    },
  })
  let gates: ReturnType<typeof ctx.attachReadGates> | undefined
  try {
    const firstTurn = ctx.conversation.send('first input')
    await Promise.race([
      turnEntered.promise,
      firstTurn.then(() => { throw new Error(`turn settled before stream: ${ctx.conversation.getSnapshot().error ?? 'no error'}`) }),
    ])
    await vi.waitFor(() => {
      expect(ctx.conversation.getSnapshot().events.some(event => event.type === 'user/message')).toBe(true)
      expect(ctx.conversation.getSnapshot().submissions?.throughSeq).toBeGreaterThanOrEqual(0)
      expect(ctx.activeSubmissionsCount()).toBe(0)
    })

    gates = ctx.attachReadGates()
    const sseRead = gates.queueGate()
    const submissionId = nativeSubmissionRequestId('bounded-edit-vs-sse-submissions')
    await expect(ctx.client.queue(ctx.sessionId, 'queued original', submissionId)).resolves.toMatchObject({
      requestId: submissionId, placement: 'queued', status: 'accepted',
    })
    await sseRead.entered

    await expect(ctx.client.editSubmission(ctx.sessionId, submissionId, 'edited while submissions pending')).resolves.toEqual({
      requestId: submissionId, outcome: 'updated',
    })
    await expect(ctx.client.promoteSubmission(ctx.sessionId, submissionId)).resolves.toEqual({
      requestId: submissionId, outcome: 'promoted',
    })

    // A second concurrent submissions read fills the read lane (2/2), rejecting a 3rd read while controls stays free.
    const secondRead = gates.queueGate()
    const overlappingRead = ctx.client.submissions(ctx.sessionId)
    await secondRead.entered
    await expect(ctx.client.submissions(ctx.sessionId)).rejects.toThrow('native-request-owner: capacity')
    await expect(ctx.client.status(ctx.sessionId)).resolves.toEqual({ status: 'running' })

    sseRead.release()
    secondRead.release()
    await overlappingRead
    await vi.waitFor(() => {
      expect(ctx.conversation.getSnapshot().submissions?.submissions).toEqual([
        expect.objectContaining({ requestId: submissionId }),
      ])
    })
    expect(ctx.conversation.getSnapshot().error).toBeUndefined()
    expect(ctx.conversation.getSnapshot().submissionError).toBeUndefined()

    // Request-lane capacity limit still rejects when active turn (1) + in-flight editSubmission (1) fill maxPendingRequests (2).
    const owner = ctx.state.active.owners().find(candidate => candidate.session.id === ctx.sessionId && candidate.invocation === 'root')!
    const editPendingText = owner.editPendingText.bind(owner)
    owner.editPendingText = async (id, content, editSignal) => {
      if (armedEditGate) {
        armedEditGate = false
        editEntered.resolve(undefined)
        await releaseEdit.promise
      }
      return editPendingText(id, content, editSignal)
    }
    armedEditGate = true
    const overlappingEdit = ctx.client.editSubmission(ctx.sessionId, submissionId, 'held request slot')
    await editEntered.promise
    await expect(ctx.client.editSubmission(ctx.sessionId, submissionId, 'rejected by capacity')).rejects.toThrow('native-request-owner: capacity')
    await expect(ctx.client.submissions(ctx.sessionId)).resolves.toMatchObject({ submissions: [{ requestId: submissionId }] })
    releaseEdit.resolve(undefined)
    await overlappingEdit

    releaseTurn.resolve(undefined)
    expect(await firstTurn).toBe(true)
    await vi.waitFor(() => { expect(ctx.state.execution(ctx.sessionId).status).toBe('idle') })
    await expect(ctx.client.submissions(ctx.sessionId)).resolves.toMatchObject({ submissions: [] })
  } finally {
    gates?.releaseAll()
    releaseEdit.resolve(undefined)
    releaseTurn.resolve(undefined)
    await ctx.close()
  }
})

it('delivers cancel signal while active-turn submission reads are at capacity', async () => {
  const cancelTurnEntered = Promise.withResolvers<undefined>()
  const cancelAbortDelivered = Promise.withResolvers<undefined>()
  const allowCancelStreamExit = Promise.withResolvers<undefined>()
  let cancelStreamCalls = 0
  const cancelCtx = await createControllerHarness({
    maxPendingRequests: 2,
    async *stream(request) {
      if (cancelStreamCalls++ > 0) {
        yield* textResponse('drained')
        return
      }
      cancelTurnEntered.resolve(undefined)
      await new Promise<void>((resolve) => {
        if (request.signal?.aborted) {
          cancelAbortDelivered.resolve(undefined)
          resolve()
          return
        }
        request.signal?.addEventListener('abort', () => {
          cancelAbortDelivered.resolve(undefined)
          resolve()
        }, { once: true })
      })
      await allowCancelStreamExit.promise
      yield* textResponse('aborted')
    },
  })
  let cancelGates: ReturnType<typeof cancelCtx.attachReadGates> | undefined
  try {
    const cancelTurn = cancelCtx.conversation.send('cancel under saturated reads')
    await Promise.race([
      cancelTurnEntered.promise,
      cancelTurn.then(() => { throw new Error(`turn settled before cancel: ${cancelCtx.conversation.getSnapshot().error ?? 'no error'}`) }),
    ])
    await vi.waitFor(() => {
      expect(cancelCtx.conversation.getSnapshot().events.some(event => event.type === 'user/message')).toBe(true)
      expect(cancelCtx.activeSubmissionsCount()).toBe(0)
    })

    cancelGates = cancelCtx.attachReadGates()
    const holdCancel1 = cancelGates.queueGate()
    const holdCancel2 = cancelGates.queueGate()
    const cq1 = await ctxQueueAndWaitRead(cancelCtx.client, cancelCtx.sessionId, 'cancel-sse-1', holdCancel1)
    const cq2 = await ctxQueueAndWaitRead(cancelCtx.client, cancelCtx.sessionId, 'cancel-sse-2', holdCancel2)
    await expect(cancelCtx.client.submissions(cancelCtx.sessionId)).rejects.toThrow('native-request-owner: capacity')

    // Deliver cancel signal while both SSE-triggered read slots remain blocked (neither read is released yet).
    cancelCtx.conversation.cancel()
    await cancelAbortDelivered.promise

    holdCancel1.release()
    holdCancel2.release()
    await vi.waitFor(() => { expect(cancelCtx.activeSubmissionsCount()).toBe(0) })
    await cancelCtx.client.dequeue(cancelCtx.sessionId, cq1)
    await cancelCtx.client.dequeue(cancelCtx.sessionId, cq2)
    allowCancelStreamExit.resolve(undefined)
    await cancelTurn
    await vi.waitFor(() => { expect(cancelCtx.state.execution(cancelCtx.sessionId).status).toBe('idle') })
    expect(cancelCtx.conversation.getSnapshot().state).toBe('ready')
  } finally {
    allowCancelStreamExit.resolve(undefined)
    cancelGates?.releaseAll()
    await cancelCtx.close()
  }
})

it('delivers human answer while active-turn submission reads are at capacity', async () => {
  const guardedExecuted = Promise.withResolvers<undefined>()
  const allowHumanStreamExit = Promise.withResolvers<undefined>()
  let humanStep = 0
  const humanCtx = await createControllerHarness({
    maxPendingRequests: 2,
    onGuardedTool: () => { guardedExecuted.resolve(undefined) },
    async *stream() {
      if (humanStep++ === 0) yield* toolCallResponse('call-guarded', 'guarded', {})
      else {
        await allowHumanStreamExit.promise
        yield* textResponse('approved complete')
      }
    },
  })
  let humanGates: ReturnType<typeof humanCtx.attachReadGates> | undefined
  try {
    const humanTurn = humanCtx.conversation.send('human approval under saturated reads')
    await vi.waitFor(() => {
      expect(humanCtx.conversation.getSnapshot().human?.kind).toBe('approval')
      expect(humanCtx.activeSubmissionsCount()).toBe(0)
    })
    const prompt = humanCtx.conversation.getSnapshot().human!

    humanGates = humanCtx.attachReadGates()
    const holdHuman1 = humanGates.queueGate()
    const holdHuman2 = humanGates.queueGate()
    const q1 = await ctxQueueAndWaitRead(humanCtx.client, humanCtx.sessionId, 'human-sse-1', holdHuman1)
    const q2 = await ctxQueueAndWaitRead(humanCtx.client, humanCtx.sessionId, 'human-sse-2', holdHuman2)
    await expect(humanCtx.client.submissions(humanCtx.sessionId)).rejects.toThrow('native-request-owner: capacity')

    // Deliver human approval while both SSE-triggered read slots remain blocked.
    await humanCtx.conversation.answerHuman(prompt, { kind: 'approval', outcome: 'allowed-once' })
    await guardedExecuted.promise

    holdHuman1.release()
    holdHuman2.release()
    await vi.waitFor(() => { expect(humanCtx.activeSubmissionsCount()).toBe(0) })
    await humanCtx.client.dequeue(humanCtx.sessionId, q1)
    await humanCtx.client.dequeue(humanCtx.sessionId, q2)
    allowHumanStreamExit.resolve(undefined)
    await humanTurn
    await vi.waitFor(() => { expect(humanCtx.state.execution(humanCtx.sessionId).status).toBe('idle') })
    expect(humanCtx.conversation.getSnapshot().state).toBe('ready')
  } finally {
    allowHumanStreamExit.resolve(undefined)
    humanGates?.releaseAll()
    await humanCtx.close()
  }
})

it('releases submission-read capacity on read errors and aborts, and drains/rejects on Host close', async () => {
  const turnEntered = Promise.withResolvers<undefined>()
  const releaseTurn = Promise.withResolvers<undefined>()
  const ctx = await createControllerHarness({
    maxPendingRequests: 2,
    async *stream(request) {
      turnEntered.resolve(undefined)
      const abort = (): void => { releaseTurn.resolve(undefined) }
      if (request.signal?.aborted) abort()
      else request.signal?.addEventListener('abort', abort, { once: true })
      await releaseTurn.promise
      yield* textResponse('done')
    },
  })
  let gates: ReturnType<typeof ctx.attachReadGates> | undefined
  try {
    const turn = ctx.conversation.send('read recovery')
    await turnEntered.promise
    await vi.waitFor(() => {
      expect(ctx.conversation.getSnapshot().events.some(event => event.type === 'user/message')).toBe(true)
      expect(ctx.activeSubmissionsCount()).toBe(0)
    })

    gates = ctx.attachReadGates()
    // 1. I/O error frees its submission-read slot for subsequent reads.
    const failingGate = gates.queueGate()
    const failedRead = ctx.client.submissions(ctx.sessionId)
    await failingGate.entered
    failingGate.release(new Error('synthetic read failure'))
    await expect(failedRead).rejects.toThrow('synthetic read failure')
    await expect(ctx.client.submissions(ctx.sessionId)).resolves.toMatchObject({ submissions: [] })

    // 2. Caller abort frees one slot while the remaining slot stays occupied at maxPendingRequests (2).
    const holdRead1 = gates.queueGate()
    const holdRead2 = gates.queueGate()
    const abortRead1 = new AbortController()
    const pending1 = ctx.client.submissions(ctx.sessionId, abortRead1.signal)
    await holdRead1.entered
    const pending2 = ctx.client.submissions(ctx.sessionId)
    await holdRead2.entered
    await expect(ctx.client.submissions(ctx.sessionId)).rejects.toThrow('native-request-owner: capacity')

    abortRead1.abort(new Error('caller cancelled read'))
    holdRead1.release()
    await expect(pending1).rejects.toThrow()

    const recoveryGate = gates.queueGate()
    const recoveredRead = ctx.client.submissions(ctx.sessionId)
    await recoveryGate.entered
    holdRead2.release()
    recoveryGate.release()
    await Promise.all([pending2, recoveredRead])

    // 3. Host shutdown aborts and awaits in-flight submission reads, and refuses post-close calls.
    const drainingGate = gates.queueGate()
    const drainingRead = ctx.client.submissions(ctx.sessionId)
    await drainingGate.entered
    const abortObserved = Promise.withResolvers<undefined>()
    const readSignal = drainingGate.signal()
    if (readSignal?.aborted) abortObserved.resolve(undefined)
    else readSignal?.addEventListener('abort', () => { abortObserved.resolve(undefined) }, { once: true })

    let closed = false
    const closing = ctx.state.close().then(() => { closed = true })
    await abortObserved.promise
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(closed).toBe(false)

    drainingGate.release()
    await expect(drainingRead).rejects.toThrow()
    await closing
    await turn
    expect(closed).toBe(true)
    await expect(ctx.state.service.handle('session/submissions', { sessionId: ctx.sessionId }, new AbortController().signal))
      .resolves.toMatchObject({ ok: false, error: { message: 'native-request-owner: closed' } })
  } finally {
    gates?.releaseAll()
    releaseTurn.resolve(undefined)
    await ctx.close(true)
  }
})
