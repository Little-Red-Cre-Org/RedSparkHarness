/** JSON-RPC SDK transport over the native Session executor. */
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { JsonRpcLineTransport } from '@redspark/rsh-json-rpc-line'
import { createNativeHeadlessApplication, type NativeHeadlessApplication } from '@redspark/rsh-native-headless/native'
import { createUserMessage, ReasoningEffortId } from '@redspark/rsh-llm/native'
import type { UserMessage } from '@redspark/rsh-llm/native'
import { brandString } from '@redspark/rsh-brand'
import type { NativeRootExecutionOperations, NativeRootRouteId, NativeActiveSessionOwner,
  NativeStagedFileBlock, NativeStagedFileReceipt, NativeStagedFileReceiptId } from '@redspark/rsh-native-session-execution'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import type { NativeSubagentFinished } from '@redspark/rsh-native-subagent'
import { SessionId, SessionSeq, type SessionEvent, type SessionId as NativeSessionId } from '@redspark/rsh-session/native'
import type { NativeApplication, NativeContext, NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeApprovalOutcome, NativeApprovalServiceDefinition } from '@redspark/rsh-approval-definition'
import type { NativeCommandOperations } from '@redspark/rsh-commands/native'
import type { TaskEvidenceTurnEndKind, TurnEvidenceBinding } from '@redspark/rsh-task-evidence'
import { toTaskEvidenceTurnEndKind, type NativeTaskEvidence } from '@redspark/rsh-task-evidence/native'
import type {} from '@redspark/rsh-approval-definition'
import type {} from '@redspark/rsh-fs/native'
import type { AttachmentAdmissionPart } from '@redspark/rsh-attachment/native'
import type { NativeSdkPromptContentBlock } from '@redspark/rsh-sdk-protocol'
import type {} from '@redspark/rsh-session-persistence/native'
import type {} from '@redspark/rsh-native-agent/native'
import type {} from '@redspark/rsh-native-model-execution/native'

const SDK_ROOT_ROUTE = brandString<NativeRootRouteId>('root')

/** Fixed profile policy; initialize selects the workspace and model route. */
export interface Config {
  /** Base prompt recorded in every SDK-created Session. */
  readonly systemPrompt: string
  /** Maximum model steps admitted per turn. */
  readonly maxSteps: number
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`native SDK: ${name} must be an object`)
  return value as Record<string, unknown>
}

function nonempty(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`native SDK: ${name} must be a nonempty string`)
  return value
}

function allowedToolNames(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  const message = 'native SDK: allowedTools must be an array of unique non-empty names'
  if (!Array.isArray(value)) throw new TypeError(message)
  const names = value.filter((name: unknown): name is string => typeof name === 'string' && name.length > 0)
  if (names.length !== value.length || new Set(names).size !== names.length) throw new TypeError(message)
  return names
}

function signalAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

function isApprovalOutcome(value: unknown): value is NativeApprovalOutcome {
  return value === 'allowed-once' || value === 'rejected' || value === 'cancelled' || value === 'unavailable'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveConfig(input: unknown): Config {
  const fields = record(input, 'configuration')
  for (const key of Object.keys(fields)) if (key !== 'systemPrompt' && key !== 'maxSteps') throw new Error(`native SDK: unknown configuration field ${key}`)
  const maxSteps = fields.maxSteps
  if (!Number.isSafeInteger(maxSteps) || typeof maxSteps !== 'number' || maxSteps <= 0) throw new TypeError('native SDK: maxSteps must be a positive integer')
  return { systemPrompt: nonempty(fields.systemPrompt, 'systemPrompt'), maxSteps }
}

interface NativeSdkTurnAdmission {
  controller: AbortController
  received: boolean
  settled: Promise<void>
  failure?: AggregateError
}

interface NativeSdkRootLineage {
  readonly agent: NativeAgent
  readonly owner: NativeActiveSessionOwner
  readonly routeId?: NativeRootRouteId
}

interface NativeSdkChildLineage {
  readonly agent: NativeAgent
  readonly parentAgent: NativeAgent
  readonly parentSessionId: NativeSessionId
  readonly rootSessionId: NativeSessionId
}

interface NativeSdkRootExecutionWaiter {
  readonly wake: () => void
  readonly fail: (cause: unknown) => void
}

/** One native executor and one JSON-RPC connection owned by the profile. */
export class NativeSdkApplication implements NativeApplication {
  /** The SDK Program's root executor, available after initialize selects its route. */
  readonly rootExecution: NativeRootExecutionOperations
  private executor: NativeHeadlessApplication | undefined
  private rootWorkspaceCwd: string | undefined
  private readonly rootExecutionWaiters = new Set<NativeSdkRootExecutionWaiter>()
  private rootInitializationFailure: { readonly cause: unknown } | undefined
  private readonly abort = new AbortController()
  private transport: JsonRpcLineTransport | undefined
  private releaseApprovalAnswerer: (() => void) | undefined
  private readonly sessions = new Map<string, Promise<void>>()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly activeTurns = new Map<string, NativeSdkTurnAdmission>()
  private readonly acceptedRootSessions = new Set<string>()
  private readonly sentSessionEvents = new WeakSet<object>()
  private closing = false
  private initializing = false

  constructor(private readonly context: NativeContext, private readonly config: Config,
    private readonly input: Readable = process.stdin, private readonly output: Writable = process.stdout) {
    const rootExecution = {
      ready: async (signal) => {
        this.assertOpen()
        const lifetime = AbortSignal.any([signal, this.abort.signal, this.context.signal])
        const executor = await this.waitForExecutor(lifetime)
        this.assertOpen()
        await executor.rootExecution.ready(lifetime)
      },
      resolve: id => this.rootOperations().resolve(id),
      workspaceRoutes: () => this.rootOperations().workspaceRoutes(),
      selectWorkspace: (request, signal) => this.rootOperations().selectWorkspace(request, signal),
      releaseWorkspace: (id, signal) => this.rootOperations().releaseWorkspace(id, signal),
      capture: owner => this.rootOperations().capture(owner),
      cancel: owner => this.rootOperations().cancel(owner),
      releaseIdle: (request, signal) => this.rootOperations().releaseIdle(request, signal),
      execute: (request, signal) => this.rootOperations().execute(request, signal),
      settle: (request, signal) => this.rootOperations().settle(request, signal),
      maintenance: (request, operation, signal) => this.rootOperations().maintenance(request, operation, signal),
      fork: (request, signal) => this.rootOperations().fork(request, signal),
      selectPreset: (request, signal) => this.rootOperations().selectPreset(request, signal),
      stagedFiles: {
        stageStream: (request, signal) => this.rootOperations().stagedFiles.stageStream(request, signal),
        stageEncoded: (request, signal) => this.rootOperations().stagedFiles.stageEncoded(request, signal),
        prepare: request => this.rootOperations().stagedFiles.prepare(request),
        enqueue: request => this.rootOperations().stagedFiles.enqueue(request),
      },
    } satisfies Omit<NativeRootExecutionOperations, 'deletions'>
    this.rootExecution = rootExecution
  }

  /**
   * Serve the existing SDK methods until shutdown, EOF, or Host cancellation.
   * @param args - unsupported application arguments.
   * @param signal - Host cancellation, including process signals.
   * @returns zero after accepted work settles and stdio closes.
   */
  async run(args: readonly string[], signal: AbortSignal): Promise<number> {
    if (args.length > 0) throw new Error('native SDK: task arguments are unsupported')
    const transport = new JsonRpcLineTransport(this.input, this.output)
    this.transport = transport
    const releaseDescendants = this.observeDescendants(transport)
    let finish!: () => void
    const done = new Promise<void>((resolveDone) => { finish = resolveDone })
    const onEnd = (): void => { finish() }
    const onAbort = (): void => { finish() }
    this.input.once('end', onEnd)
    signal.addEventListener('abort', onAbort, { once: true })
    transport.onRequest(async (method, params) => {
      switch (method) {
        case 'initialize': return this.track(this.initialize(params, signal))
        case 'session/upload-file': return this.track(this.uploadFile(params, signal))
        case 'session/prompt': return this.prompt(params, transport, signal)
        case 'session/cancel': return this.cancel(params)
        case 'session/steer': return this.track(this.steer(params, signal))
        case 'session/fork': return this.track(this.fork(params, signal))
        case 'shutdown':
          this.closing = true
          setImmediate(finish)
          return {}
        default: throw new Error(`native SDK: unknown method ${method}`)
      }
    })
    transport.start()
    if (signal.aborted) finish()
    try {
      await done
      this.closing = true
      this.abort.abort(new Error('native SDK: closing'))
      await Promise.allSettled([...this.pending])
      const failures: unknown[] = []
      try { await this.executor?.dispose() } catch (error: unknown) { failures.push(error) }
      try { await transport.flush() } catch (error: unknown) { failures.push(error) }
      if (failures.length > 0) throw new AggregateError(failures, 'native SDK: shutdown cleanup failed')
      return 0
    } finally {
      this.input.off('end', onEnd)
      signal.removeEventListener('abort', onAbort)
      try { await releaseDescendants() }
      finally {
        this.releaseApprovalAnswerer?.()
        this.releaseApprovalAnswerer = undefined
        this.transport = undefined
        transport.close()
        this.input.pause()
      }
    }
  }

  private assertOpen(): void {
    if (this.closing) throw new Error('native SDK: closing')
  }

  private observeDescendants(transport: JsonRpcLineTransport): () => Promise<void> {
    const active = this.context.require('activeSessions')
    const observed = new Map<NativeActiveSessionOwner, () => void>()
    const roots = new Map<NativeSessionId, NativeSdkRootLineage>()
    const descendants = new Map<NativeSessionId, NativeSdkChildLineage>()
    const releaseFinished = this.context.optional('subagents')?.onFinished((finished: NativeSubagentFinished) => {
      const childSessionId = finished.result.id
      const lineage = descendants.get(childSessionId)
      if (lineage === undefined || lineage.parentAgent !== finished.parentAgent
        || lineage.parentSessionId !== finished.parentSession.id) return
      const root = roots.get(lineage.rootSessionId)
      if (root?.routeId !== SDK_ROOT_ROUTE || !this.acceptedRootSessions.has(String(lineage.rootSessionId))) return
      transport.notify('subagent.finished', {
        provider: finished.result.provider,
        agentId: String(childSessionId),
        parentSessionId: String(lineage.parentSessionId),
        childSessionId: String(childSessionId),
        status: finished.result.stopReason === 'completed' ? 'ok' : 'error',
        stopReason: finished.result.stopReason,
        ...(finished.result.output.length === 0 ? {} : { lastAssistantMessage: [...finished.result.output] }),
      })
    }) ?? (() => {})
    const releaseAttached = active.onAttached((owner) => {
      if (this.closing) return Promise.resolve()
      const executor = this.executor
      if (executor === undefined) return Promise.resolve()
      const interaction = executor.interactionOwner(owner.agent)
      if (owner.invocation === 'root') {
        if (interaction?.displayRootAgent !== owner.agent || interaction.displayRootSessionId !== owner.session.id) return Promise.resolve()
        const previous = roots.get(owner.session.id)
        roots.set(owner.session.id, previous?.agent === owner.agent ? { ...previous, owner } : { agent: owner.agent, owner })
        observed.get(owner)?.()
        observed.set(owner, owner.onEvent((event) => {
          const sessionId = String(owner.session.id)
          const root = roots.get(owner.session.id)
          if (root?.owner !== owner || !this.acceptedRootSessions.has(sessionId)) return
          const routeId = root.routeId ?? executor.rootExecution.capture(owner).id
          if (root.routeId === undefined) roots.set(owner.session.id, { ...root, routeId })
          if (routeId === SDK_ROOT_ROUTE) this.notifySessionEvent(transport, sessionId, event)
        }))
        return Promise.resolve()
      }
      if (interaction === undefined) return Promise.resolve()
      const rootSessionId = interaction.displayRootSessionId
      const root = roots.get(rootSessionId)
      if (root?.agent !== interaction.displayRootAgent || !this.acceptedRootSessions.has(String(rootSessionId))) return Promise.resolve()
      const routeId = root.routeId ?? executor.rootExecution.capture(root.owner).id
      if (root.routeId === undefined) roots.set(rootSessionId, { ...root, routeId })
      if (routeId !== SDK_ROOT_ROUTE) return Promise.resolve()
      const parentSession = owner.session.header.parentSession
      if (parentSession === undefined) return Promise.resolve()
      const parentSessionId = parentSession
      const parentAgent = parentSessionId === rootSessionId ? root.agent : descendants.get(parentSessionId)?.agent
      if (parentAgent === undefined) return Promise.resolve()
      const childSessionId = owner.session.id
      const previous = descendants.get(childSessionId)
      if (previous !== undefined && previous.agent !== owner.agent && executor.interactionOwner(previous.agent) !== undefined) {
        return Promise.resolve()
      }
      descendants.set(childSessionId, { agent: owner.agent, parentAgent, parentSessionId, rootSessionId })
      observed.get(owner)?.()
      observed.set(owner, owner.onEvent((event) => {
        this.notifySessionEvent(transport, String(childSessionId), event)
      }))
      transport.notify('subagent.started', { parentSessionId: String(parentSession), childSessionId: String(childSessionId) })
      return Promise.resolve()
    })
    const releaseDetached = active.onDetached((owner) => {
      observed.get(owner)?.()
      observed.delete(owner)
      return Promise.resolve()
    })
    return async () => {
      try { await Promise.all([releaseAttached(), releaseDetached()]) }
      finally {
        releaseFinished()
        for (const release of observed.values()) release()
        observed.clear()
        roots.clear()
        descendants.clear()
      }
    }
  }

  private notifySessionEvent(transport: JsonRpcLineTransport, sessionId: string, event: SessionEvent): void {
    if (this.sentSessionEvents.has(event)) return
    this.sentSessionEvents.add(event)
    transport.notify('session.event', { sessionId, event })
  }

  private track<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task)
    void task.then(() => { this.pending.delete(task) }, () => { this.pending.delete(task) })
    return task
  }

  private async initialize(raw: Record<string, unknown>, lifetime: AbortSignal):
  Promise<{ serverInfo: { name: string; version: string }; maxSteps: number }> {
    this.assertOpen()
    if (this.executor !== undefined || this.initializing) throw new Error('native SDK: already initialized')
    this.initializing = true
    this.rootInitializationFailure = undefined
    try {
      for (const key of Object.keys(raw)) {
        if (!['cwd', 'provider', 'model', 'reasoningEffort', 'maxTokens', 'maxSteps', 'allowedTools',
          'workspaceWriteRoot', 'approvalOperationId'].includes(key)) {
          throw new Error(`native SDK: unknown initialize field ${key}`)
        }
      }
      const approvalOperationId = raw.approvalOperationId === undefined
        ? undefined : nonempty(raw.approvalOperationId, 'approvalOperationId')
      const approval = this.context.optional('approval')
      if (approvalOperationId !== undefined && approval === undefined) {
        throw new Error('native SDK: approvalOperationId requires the Native approval service')
      }
      const cwd = resolve(nonempty(raw.cwd, 'cwd'))
      const provider = nonempty(raw.provider, 'provider')
      const model = nonempty(raw.model, 'model')
      const reasoningEffort = raw.reasoningEffort === undefined ? undefined : ReasoningEffortId(nonempty(raw.reasoningEffort, 'reasoningEffort'))
      const requestedMaxSteps = raw.maxSteps
      if (requestedMaxSteps !== undefined
        && (typeof requestedMaxSteps !== 'number' || !Number.isSafeInteger(requestedMaxSteps) || requestedMaxSteps <= 0)) {
        throw new TypeError('native SDK: maxSteps must be a positive safe integer')
      }
      const maxSteps = Math.min(typeof requestedMaxSteps === 'number' ? requestedMaxSteps : this.config.maxSteps,
        this.config.maxSteps)
      const maxTokens = raw.maxTokens
      if (maxTokens !== undefined && (typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
        throw new TypeError('native SDK: maxTokens must be a positive integer')
      }
      const allowedTools = allowedToolNames(raw.allowedTools)
      const workspaceWriteRoot = raw.workspaceWriteRoot
      if (workspaceWriteRoot !== undefined && (typeof workspaceWriteRoot !== 'string' || workspaceWriteRoot.length === 0 || !isAbsolute(workspaceWriteRoot))) {
        throw new TypeError('native SDK: workspaceWriteRoot must be an absolute path')
      }
      const signal = AbortSignal.any([lifetime, this.context.signal, this.abort.signal])
      await this.context.require('model').resolveModel?.(provider, model, signal)
      signal.throwIfAborted()
      this.assertOpen()
      this.rootWorkspaceCwd = cwd
      this.executor = createNativeHeadlessApplication(this.context, {
        rootRouteId: SDK_ROOT_ROUTE, cwd, provider, model, systemPrompt: this.config.systemPrompt, maxSteps,
        ...reasoningEffort === undefined ? {} : { reasoningEffort },
        ...maxTokens === undefined ? {} : { maxTokens },
        ...allowedTools === undefined ? {} : { allowedTools },
        ...workspaceWriteRoot === undefined ? {} : { workspaceWriteRoot: resolve(workspaceWriteRoot) },
      }, this.context.scope, { execution: this.context.require('sessionExecution'), active: this.context.require('activeSessions'),
        attachments: this.context.require('attachments') })
      const deletions = this.executor.rootExecution.deletions
      if (deletions !== undefined) Object.defineProperty(this.rootExecution, 'deletions', { enumerable: true, value: deletions })
      Object.freeze(this.rootExecution)
      if (approval !== undefined) this.registerApprovalAnswerer(approval, approvalOperationId ?? randomUUID())
      for (const waiter of [...this.rootExecutionWaiters]) waiter.wake()
      return { serverInfo: { name: 'redspark-harness-sdk-runtime', version: '0.0.1' }, maxSteps }
    } catch (failure: unknown) {
      this.rootInitializationFailure = { cause: failure }
      this.rejectRootExecutionWaiters(failure)
      throw failure
    } finally { this.initializing = false }
  }

  private registerApprovalAnswerer(approval: NativeApprovalServiceDefinition, operationId: string): void {
    const transport = this.transport
    if (transport === undefined) throw new Error('native SDK: approval relay transport is unavailable')
    if (this.releaseApprovalAnswerer !== undefined) throw new Error('native SDK: approval relay is already registered')
    this.releaseApprovalAnswerer = approval.registerAnswerer(async (request) => {
      if (this.closing || request.signal.aborted) return 'cancelled'
      const requestId = String(request.id)
      const params = {
        operationId, requestId, sessionId: String(request.agent.id), toolName: request.toolName,
        ...(request.callId === undefined ? {} : { callId: String(request.callId) }),
        ...(request.reason === undefined ? {} : { reason: request.reason }),
      }
      let cancellationSent = false
      const cancel = (): void => {
        if (cancellationSent) return
        cancellationSent = true
        try { transport.notify('approval/cancel', { operationId, requestId }) }
        catch { /* closed transport has no peer to cancel */ }
      }
      request.signal.addEventListener('abort', cancel, { once: true })
      try {
        const response: unknown = await transport.request('approval/request', params, request.signal)
        request.signal.throwIfAborted()
        if (!isRecord(response) || response.operationId !== operationId || response.requestId !== requestId
          || !isApprovalOutcome(response.outcome)) return 'unavailable'
        return response.outcome
      } catch {
        return signalAborted(request.signal) ? 'cancelled' : 'unavailable'
      } finally {
        request.signal.removeEventListener('abort', cancel)
        if (signalAborted(request.signal)) cancel()
      }
    })
  }

  private rootOperations(): NativeRootExecutionOperations {
    const executor = this.executor
    if (executor === undefined) throw new Error('native SDK: initialize first')
    return executor.rootExecution
  }

  private async waitForExecutor(signal: AbortSignal): Promise<NativeHeadlessApplication> {
    const executor = this.executor
    if (executor !== undefined) return executor
    if (this.closing || this.abort.signal.aborted || this.context.signal.aborted) {
      return Promise.reject(new Error('native SDK: closing before initialize'))
    }
    if (this.rootInitializationFailure !== undefined) throw this.rootInitializationFailure.cause
    signal.throwIfAborted()
    return new Promise((resolveExecutor, rejectExecutor) => {
      const rejectReason: (reason: unknown) => void = rejectExecutor
      const remove = (): void => {
        signal.removeEventListener('abort', abort)
        this.rootExecutionWaiters.delete(waiter)
      }
      const wake = (): void => {
        const ready = this.executor
        if (ready === undefined) return
        remove()
        resolveExecutor(ready)
      }
      const fail = (cause: unknown): void => {
        remove()
        // AbortSignal.reason permits arbitrary values; rootExecution.ready() preserves that identity.
        rejectReason(cause)
      }
      const abort = (): void => {
        fail(signal.reason)
      }
      const waiter = { wake, fail }
      this.rootExecutionWaiters.add(waiter)
      signal.addEventListener('abort', abort, { once: true })
      wake()
    })
  }

  private rejectRootExecutionWaiters(cause: unknown): void {
    for (const waiter of [...this.rootExecutionWaiters]) waiter.fail(cause)
  }

  private async fork(raw: Record<string, unknown>, lifetime: AbortSignal): Promise<{ sessionId: string }> {
    this.assertOpen()
    const executor = this.executor
    if (executor === undefined) throw new Error('native SDK: initialize first')
    const atSeq = raw.atSeq
    if (atSeq !== undefined && typeof atSeq !== 'number') throw new TypeError('native SDK: atSeq must be a non-negative safe integer')
    const id = await executor.rootExecution.fork({ route: SDK_ROOT_ROUTE,
      source: SessionId(nonempty(raw.sessionId, 'sessionId')),
      id: SessionId(nonempty(raw.destinationSessionId, 'destinationSessionId')),
      ...atSeq === undefined ? {} : { atSeq: SessionSeq(atSeq) },
    }, AbortSignal.any([lifetime, this.abort.signal]))
    return { sessionId: id }
  }

  private async cancel(raw: Record<string, unknown>): Promise<{ cancelled: boolean }> {
    this.assertOpen()
    if (this.executor === undefined) throw new Error('native SDK: initialize first')
    const active = this.activeTurns.get(nonempty(raw.sessionId, 'sessionId'))
    if (active === undefined || !active.received) return { cancelled: false }
    active.controller.abort({ kind: 'user' })
    await active.settled
    if (active.failure !== undefined) throw active.failure
    return { cancelled: true }
  }

  private async uploadFile(raw: Record<string, unknown>, lifetime: AbortSignal): Promise<NativeStagedFileReceipt> {
    this.assertOpen()
    const executor = this.executor
    if (executor === undefined) throw new Error('native SDK: initialize first')
    const sessionId = nonempty(raw.sessionId, 'sessionId')
    if (typeof raw.data !== 'string') throw new TypeError('native SDK: data must be canonical base64')
    if (raw.name !== undefined && typeof raw.name !== 'string') throw new TypeError('native SDK: name must be a string')
    const signal = AbortSignal.any([lifetime, this.abort.signal])
    await executor.rootExecution.ready(signal)
    const id = SessionId(sessionId)
    const stored = await this.context.require('sessionPersistence').stat(id, { signal })
    if (stored === undefined) {
      await executor.rootExecution.maintenance({ route: SDK_ROOT_ROUTE, id, resume: false },
        () => Promise.resolve(undefined), signal)
    }
    return executor.rootExecution.stagedFiles.stageEncoded({ route: SDK_ROOT_ROUTE, id, data: raw.data,
      ...(raw.name === undefined ? {} : { name: raw.name }) }, signal)
  }

  private promptParts(raw: Record<string, unknown>): NativeSdkPromptContentBlock[] {
    if (!Array.isArray(raw.contentBlocks) || raw.contentBlocks.length === 0) {
      throw new TypeError('native SDK: contentBlocks must be a nonempty array')
    }
    const attachments = this.context.require('attachments')
    return raw.contentBlocks.map((block: unknown): NativeSdkPromptContentBlock => {
      const fields = record(block, 'content block')
      if (fields.type === 'text' && typeof fields.text === 'string') return { type: 'text', text: fields.text }
      if (fields.type === 'image' && typeof fields.data === 'string') {
        const mediaType = attachments.imageLimits.mediaTypes.find(type => type === fields.mimeType)
        if (mediaType !== undefined) return { type: 'image', data: fields.data, mimeType: mediaType }
      }
      if (fields.type === 'file' && typeof fields.receiptId === 'string' && fields.receiptId.length > 0) {
        return { type: 'file', receiptId: brandString<NativeStagedFileReceiptId>(fields.receiptId) }
      }
      throw new TypeError('native SDK: content blocks must be text, encoded raster images, or staged file receipts')
    })
  }

  private async messageBuilder(parts: readonly NativeSdkPromptContentBlock[], signal: AbortSignal): Promise<{
    receiptIds: NativeStagedFileReceiptId[]
    createMessage: (files: readonly NativeStagedFileBlock[]) => UserMessage
  }> {
    const attachments = this.context.require('attachments')
    const inlineParts: AttachmentAdmissionPart[] = []
    const receiptIds: NativeStagedFileReceiptId[] = []
    const order: { kind: 'inline' | 'file'; index: number }[] = []
    for (const part of parts) {
      if (part.type === 'file') {
        order.push({ kind: 'file', index: receiptIds.length })
        receiptIds.push(part.receiptId)
      } else {
        order.push({ kind: 'inline', index: inlineParts.length })
        inlineParts.push(part.type === 'text'
          ? part
          : { type: 'image', data: part.data, mediaType: part.mimeType })
      }
    }
    const inlineContent = inlineParts.length === 0 ? [] : await attachments.admitPromptContent(inlineParts)
    signal.throwIfAborted()
    return {
      receiptIds,
      createMessage: files => createUserMessage({
        content: order.map(slot => slot.kind === 'file'
          ? files[slot.index] as NativeStagedFileBlock
          : inlineContent[slot.index] as (typeof inlineContent)[number]),
        source: { kind: 'user' },
      }),
    }
  }

  private async steer(raw: Record<string, unknown>, lifetime: AbortSignal): Promise<{ messageId: string }> {
    this.assertOpen()
    const executor = this.executor
    if (executor === undefined) throw new Error('native SDK: initialize first')
    const sessionId = nonempty(raw.sessionId, 'sessionId')
    const admission = this.activeTurns.get(sessionId)
    if (admission === undefined || !admission.received) throw new Error('native SDK: steering requires an admitted turn')
    const active = this.context.require('activeSessions')
    const owner = active.owners().find(candidate => candidate.session.id === sessionId)
    if (owner === undefined || executor.rootExecution.capture(owner).id !== SDK_ROOT_ROUTE) {
      throw new Error("native SDK: steering requires this application's live root owner")
    }
    const signal = AbortSignal.any([lifetime, this.abort.signal, admission.controller.signal])
    signal.throwIfAborted()
    const builder = await this.messageBuilder(this.promptParts(raw), signal)
    this.assertOpen()
    if (this.activeTurns.get(sessionId) !== admission || active.owner(owner.agent, owner.session) !== owner) {
      throw new Error('native SDK: steering owner settled during attachment admission')
    }
    const messageId = builder.receiptIds.length === 0
      ? await owner.enqueue(builder.createMessage([]), 'next-step', true, signal)
      : await executor.rootExecution.stagedFiles.enqueue({ owner, receiptIds: builder.receiptIds,
        target: 'next-step', wake: true, signal, createMessage: builder.createMessage })
    return { messageId: String(messageId) }
  }

  private async prompt(raw: Record<string, unknown>, transport: JsonRpcLineTransport,
    lifetime: AbortSignal): Promise<{ messageId: string }> {
    this.assertOpen()
    const executor = this.executor
    if (executor === undefined) throw new Error('native SDK: initialize first')
    const sessionId = nonempty(raw.sessionId, 'sessionId')
    const parts = this.promptParts(raw)
    const commands: NativeCommandOperations | undefined = this.context.optional('commands')
    const commandLine = parts.length === 1 && parts[0]?.type === 'text' ? parts[0].text : undefined
    const command = commandLine === undefined ? undefined : commands?.parse(commandLine)
    const previous = this.sessions.get(sessionId)
    const accepted = Promise.withResolvers<string>()
    const admission: NativeSdkTurnAdmission = { received: false, controller: new AbortController(), settled: Promise.resolve() }
    const task = (async () => {
      const evidenceObs: { turnEndKind: TaskEvidenceTurnEndKind; hadToolFailure: boolean } = {
        turnEndKind: 'absent',
        hadToolFailure: false,
      }
      let turnExitCode = 1
      let shouldExportEvidence = false
      let sessionEvidence: { readonly service: NativeTaskEvidence; readonly binding: TurnEvidenceBinding } | undefined
      try {
        if (previous !== undefined) await previous
        this.activeTurns.set(sessionId, admission)
        const signal = AbortSignal.any([lifetime, this.abort.signal, admission.controller.signal])
        signal.throwIfAborted()
        const id = SessionId(sessionId)
        const resume = await this.context.require('sessionPersistence').stat(id, { signal }) !== undefined
        const available = command === undefined ? undefined : commands?.list(this.context.scope)
          .some(descriptor => descriptor.name === command.name)
        if (command !== undefined && available === true && commands !== undefined) {
          await executor.executeSessionOperation({ id, resume }, async (owner, effective) => {
            if (executor.rootExecution.capture(owner).id !== SDK_ROOT_ROUTE) throw new Error('native SDK: command requires this application root owner')
            this.acceptedRootSessions.add(sessionId)
            const release = owner.onEvent((event) => {
              this.notifySessionEvent(transport, sessionId, event)
              if (!admission.received && event.type === 'command/run' && event.data.name === command.name) {
                admission.received = true
                accepted.resolve(String(event.data.commandId))
                transport.notify('session.status', { sessionId, status: 'running' })
              }
            })
            try {
              if (!commands.list(owner.agent.scope).some(descriptor => descriptor.name === command.name)) {
                throw new Error(`native SDK: command /${command.name} is unavailable to this root owner`)
              }
              const result = await commands.dispatch({ agent: owner.agent, session: owner.session,
                line: commandLine as string, attachments: [], signal: effective })
              if (result === undefined) throw new Error(`native SDK: command /${command.name} is no longer available`)
              return result
            } finally { release() }
          }, signal)
        } else {
          shouldExportEvidence = true
          if (this.rootWorkspaceCwd !== undefined) {
            sessionEvidence = this.beginTaskEvidenceExecutionSafely(this.rootWorkspaceCwd)
          }
          let message: UserMessage | undefined
          const turnResult = await executor.executeRootTurn({ id, resume,
            prepareMessage: async (_model, owner, effective) => {
              const builder = await this.messageBuilder(parts, effective)
              if (builder.receiptIds.length === 0) {
                message = builder.createMessage([])
                return message
              }
              const fileAdmission = executor.rootExecution.stagedFiles.prepare({ owner,
                receiptIds: builder.receiptIds, signal: effective, createMessage: builder.createMessage })
              message = fileAdmission.message
              return fileAdmission
            },
            onChunk: (chunk): void => { transport.notify('session.chunk', { sessionId, chunk }) }, onEvent: (event) => {
              this.notifySessionEvent(transport, sessionId, event)
              if (event.type === 'tool/result' && event.data.message.content.some(b => b.isError)) {
                evidenceObs.hadToolFailure = true
              }
              if (event.type === 'turn/end') {
                evidenceObs.turnEndKind = toTaskEvidenceTurnEndKind(event.data.reason)
              }
              const messageId = message?.id
              if (!admission.received && messageId !== undefined && event.type === 'agent/inbox/spliced'
              && event.data.inserted.some(input => input.id === messageId)) {
                admission.received = true
                this.acceptedRootSessions.add(sessionId)
                accepted.resolve(String(messageId))
                transport.notify('session.status', { sessionId, status: 'running' })
              }
            } }, signal)
          const observedExitCode: unknown = Reflect.get(Object(turnResult), 'exitCode')
          if (typeof observedExitCode === 'number') turnExitCode = observedExitCode
        }
        if (!admission.received) throw new Error('native SDK: Session prompt ended without a durable input receipt')
      } catch (error: unknown) {
        if (admission.controller.signal.aborted || lifetime.aborted || this.abort.signal.aborted) turnExitCode = 130
        if (error instanceof AggregateError) admission.failure = error
        if (admission.received) process.stderr.write(`native SDK: Session ${sessionId} failed: ${String(error)}\n`)
        else accepted.reject(error)
      } finally {
        if (this.activeTurns.get(sessionId) === admission) this.activeTurns.delete(sessionId)
        if (shouldExportEvidence && admission.received && this.rootWorkspaceCwd !== undefined && sessionEvidence !== undefined) {
          const hadFailure = evidenceObs.hadToolFailure || turnExitCode !== 0 || evidenceObs.turnEndKind !== 'completed'
          await this.exportTaskEvidenceSafely(sessionEvidence, this.rootWorkspaceCwd, evidenceObs.turnEndKind, turnExitCode, hadFailure)
        }
        if (admission.received) transport.notify('session.status', { sessionId, status: 'idle' })
      }
    })()
    admission.settled = task
    this.sessions.set(sessionId, task)
    void this.track(task)
    return { messageId: await accepted.promise }
  }

  private beginTaskEvidenceExecutionSafely(
    workspaceRoot: string,
  ): { readonly service: NativeTaskEvidence; readonly binding: TurnEvidenceBinding } | undefined {
    let service: NativeTaskEvidence | undefined
    try {
      service = this.context.optional('taskEvidence')
    } catch {
      /* Test callers omitting taskEvidence from optional[] treat task evidence as absent. */
      return undefined
    }
    if (service === undefined || !service.enabled) return undefined
    try {
      const binding = service.beginTurnExecution(workspaceRoot)
      return binding === undefined ? undefined : { service, binding }
    } catch {
      /* Pre-turn evidence binding is best-effort so boundary or I/O failures never alter SDK turn execution. */
      return undefined
    }
  }

  private async exportTaskEvidenceSafely(
    sessionEvidence: { readonly service: NativeTaskEvidence; readonly binding: TurnEvidenceBinding },
    workspaceRoot: string,
    turnEndKind: TaskEvidenceTurnEndKind,
    exitCode: number,
    hadExecutionFailure: boolean,
  ): Promise<void> {
    try {
      await sessionEvidence.service.exportAfterTask({
        binding: sessionEvidence.binding,
        workspaceRoot,
        turnEndKind,
        exitCode,
        hadExecutionFailure,
      })
    } catch {
      /* Post-task evidence export is best-effort so boundary or I/O failures never alter SDK turn idle settlement. */
    }
  }
}

/** Host installation selected by the shipped native-sdk profile. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-native-sdk-server', targets: ['host'],
  requires: ['fs', 'sessionPersistence', 'model', 'modelExecution', 'agents', 'sessionExecution', 'activeSessions', 'attachments'],
  optional: ['subagents', 'tools', 'promptSections', 'sandboxPolicy', 'approval', 'codeRuntime', 'timeContext', 'tmuxContext', 'agentInstructions', 'rsiPolicy', 'taskEvidence', 'modelSelection',
    'agentPresets', 'workspaceRegistry', 'commands', 'requestContexts', 'sessionReference'],
  provides: ['application', 'rootExecution'],
  resolve(input) {
    const config = resolveConfig(input)
    return (context) => {
      const application = new NativeSdkApplication(context, config)
      context.provide('application', application)
      context.provide('rootExecution', application.rootExecution)
    }
  },
}
