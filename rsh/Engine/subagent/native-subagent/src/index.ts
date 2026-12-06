/** Native Subagent Definition and in-process spawn Provider. */
import { randomUUID } from 'node:crypto'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import type { NativePlugin, NativeContext } from '@redspark/rsh-native-runtime'
import { createUserMessage, type ContentBlock, type ReasoningEffortId, type StreamChunk, type MessageId,
  type ToolCallId } from '@redspark/rsh-llm/native'
import { SessionId, type Session, type SessionEvent, type SessionHeader, type TurnEndReason } from '@redspark/rsh-session/native'
import { NativeSubagentContinuations } from './continuation.ts'
import { appendDelegatedPolicy, captureDelegatedPolicy } from './delegated-policy.ts'
import type { NativeActiveSessionOwner, NativeDelegationSetup,
  NativeSessionConfiguration } from '@redspark/rsh-native-session-execution'
import type { NativeJobId, NativeJobRegistry } from '@redspark/rsh-native-jobs'
import type { NativeToolDelegationContext, NativeToolRestriction } from '@redspark/rsh-native-tools/types'
import { assertObjectJsonSchema, type ObjectJsonSchema } from '@redspark/rsh-native-tools/json-schema'
import { AssistantOutputFold, snapshotSubagentDescriptor, SUBAGENT_DELEGATION_CONTEXT } from '@redspark/rsh-subagent-protocol'
import { attachNativeStructuredOutput, type NativeStructuredAttachment } from './structured.ts'
import type {} from '@redspark/rsh-native-prompt'
import type {} from '@redspark/rsh-native-tools'
import type { NativeExternalToolOperations, NativeToolRegistry } from '@redspark/rsh-native-tools'
import type { NativeResponsesPreparedGeneration } from '@redspark/rsh-native-model-execution/responses-transport'
import type { NativeResponsesTransport } from '@redspark/rsh-native-model-execution/responses-transport'
import type { NativeExternalSubagentDriver, NativeExternalSubagentFinishedEvent, NativeExternalSubagentId,
  NativeExternalSubagentApprovalOutcome, NativeExternalSubagentApprovalRelay, NativeExternalSubagentApprovalRequest,
  NativeExternalSubagentApprovalRequester, NativeExternalSubagentOutcome, NativeExternalSubagentRequest, NativeExternalSubagentResult,
  NativeExternalToolCall, NativeExternalToolCallGrant, NativeExternalToolSettlement,
  NativeExternalSubagentRouteOverrides, NativeExternalSubagentStartedEvent, NativeExternalSubagentRouteField,
  NativeExternalModelAttemptLease, NativeExternalModelFailure, NativeExternalModelRequest, NativeExternalModelResponse,
  NativeExternalOperationEvent, NativeExternalSubagentModelOperations, NativeSubagentStopReason } from './external-driver.ts'
import { acceptExternalOutcome, issueNativeExternalModelAttemptLease, issueNativeExternalToolCallGrant } from './external-driver.ts'

export type * from './external-driver.ts'
export { serializeNativeExternalJson } from './external-driver.ts'

declare module '@redspark/rsh-native-tools' {
  interface NativeToolExecution {
    /** Exact external operation generation available only to nested subagent resolution. */
    readonly responsesGeneration?: NativeResponsesPreparedGeneration
  }
}

/** Explicit deployment choices for one fresh child. */
export interface NativeSubagentOptions {
  readonly maxDepth: number
  readonly maxSteps?: number
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: ReasoningEffortId
  readonly maxTokens?: number
  readonly persona?: string
  readonly toolFilter?: NativeToolRestriction
  /**
   * Copy the parent's completed turns into the child once. The open turn stays out.
   * With no completed turn the child starts empty, the same as spawn.
   */
  readonly inheritCompletedTurns?: boolean
  /**
   * A successful run needs one schema-valid structured_output commit. Failed attempts may retry; normal completion without one is an error.
   */
  readonly outputSchema?: ObjectJsonSchema
}

/** Exact initiating parent and resolved child composition. */
export interface NativeSubagentRequest {
  readonly agent: NativeAgent
  readonly session: Session
  /** Caller-selected durable child identity; a fresh id is generated when omitted. */
  readonly id?: SessionId
  readonly label: string
  readonly prompt: readonly ContentBlock[]
  readonly config: NativeSessionConfiguration
  readonly maxDepth: number
  /** Explicit product route overrides; an external Provider never receives its parent route or identity objects. */
  readonly routeOverrides: NativeExternalSubagentRouteOverrides
  readonly persona?: string
  readonly toolFilter?: NativeToolRestriction
  /** Effective parent route, budgets, depth and capabilities when called from an external child. */
  readonly delegationContext?: NativeToolDelegationContext
  /** Process-local generation capability inherited by one nested Responses operation. */
  readonly responsesGeneration?: NativeResponsesPreparedGeneration
  /** Copy the parent's completed turns into the child once. The open turn stays out. */
  readonly inheritCompletedTurns?: boolean
  readonly outputSchema?: ObjectJsonSchema
}

/** Durable child's real result after writer and owned resource release. */
export interface NativeSubagentResult {
  readonly id: SessionId
  readonly provider: string
  readonly output: readonly ContentBlock[]
  /** Accepted schema-valid structured_output value when requested and committed. */
  readonly structured?: unknown
  readonly stopReason: NativeSubagentStopReason
}

/** One admitted one-shot child whose real Session identity is published after initial facts persist. */
export interface NativeSubagentRun {
  readonly id: SessionId
  readonly result: Promise<NativeSubagentResult>
  /** Abort this child and await its writer and owned-resource release. @returns quiescent completion. */
  dispose(): Promise<void>
}

/** One completed one-shot run or settled continuable residency epoch associated with its exact caller. */
export interface NativeSubagentFinished {
  readonly parentAgent: NativeAgent
  readonly parentSession: Session
  readonly result: NativeSubagentResult
}

/** One external child after its real provider handshake and durable parent lineage commit. */
export interface NativeExternalSubagentStarted {
  readonly parentAgent: NativeAgent
  readonly parentSession: Session
  readonly event: NativeExternalSubagentStartedEvent
}

/** Exact parent and durable terminal fact after external range cleanup. */
export interface NativeExternalSubagentFinished {
  readonly parentAgent: NativeAgent
  readonly parentSession: Session
  readonly event: NativeExternalSubagentFinishedEvent
  readonly result?: NativeExternalSubagentResult
}

/** Observer of settled in-process child results; returned promises are observed without delaying settlement.
 * @param finished - exact parent and child result.
 * @returns optional asynchronous observer work; the Provider does not await it.
 */
export type NativeSubagentFinishedListener = (finished: NativeSubagentFinished) => void | Promise<void>

/** Observer of durably published external child identities. */
export type NativeExternalSubagentStartedListener = (started: NativeExternalSubagentStarted) => void | Promise<void>

/** Observer of external terminal facts after the parent writer flushed the cleanup fact. */
export type NativeExternalSubagentFinishedListener = (finished: NativeExternalSubagentFinished) => void | Promise<void>

/** Published Agent-owned child after its first durable turn facts are committed. */
export interface NativeSubagentBackground {
  readonly id: SessionId
  readonly jobId: NativeJobId
  readonly provider: string
}

/** Agent-owned job for one external one-shot child. The id is the parent-owned operation, not a child Session. */
export interface NativeExternalSubagentBackground {
  readonly id: NativeExternalSubagentId
  readonly remoteId: string
  readonly jobId: NativeJobId
  readonly provider: string
}

/** Durable continuation and initial inbox acceptance. */
export interface NativeSubagentContinuation {
  readonly id: SessionId
  readonly provider: string
  readonly messageId: MessageId
}

/** Exact active caller addressing one existing child or its direct parent. */
export interface NativeSubagentControlRequest {
  readonly agent: NativeAgent
  readonly session: Session
  readonly target: SessionId
  /** Effective logical-parent context for a control request issued inside an inherited child. */
  readonly delegationContext?: NativeToolDelegationContext
}

/** Continuable catalog row or a per-item durable inspection diagnostic. */
export type NativeSubagentCatalogEntry =
  | { readonly kind: 'child'; readonly id: SessionId; readonly label: string; readonly status: 'running' | 'idle' | 'ready'; readonly parent?: SessionId; readonly depth?: number }
  | { readonly kind: 'diagnostic'; readonly id: SessionId; readonly reason: 'corrupt' | 'unsupported' | 'unavailable'; readonly parent?: SessionId; readonly depth?: number }

/** Actual control tools bound to the selected Provider and registry. */
export interface NativeSubagentControlTools {
  readonly subagents: NativeSubagentOperations
  readonly tools: NativeToolRegistry
}

/** Program-owned Fleet quota and archive policy for Session-backed children. */
export interface NativeSubagentFleetPolicy {
  /** Reserve one child slot before its Session starts.
   * @param parent - exact initiating Session header.
   * @param id - reserved child identity.
   * @param continuable - whether acceptance retains the slot between turns.
   * @param signal - admission cancellation.
   * @returns exact slot settlement, retained only after continuable input acceptance.
   */
  reserve(parent: SessionHeader, id: SessionId, continuable: boolean, signal: AbortSignal): Promise<(retained: boolean) => void>
  /** Check whether a child no longer accepts messages.
   * @param id - addressed child.
   * @returns whether closing or durable archiving has begun.
   */
  isClosed(id: SessionId): boolean
  /** Admit a durable continuation the Program has not yet accounted for.
   * @param parent - exact initiating Session header.
   * @param child - validated direct child persisted by the Program.
   * @param signal - cancellation before slot admission.
   * @returns when the existing child holds a slot.
   */
  retainExisting(parent: SessionHeader, child: SessionId, signal: AbortSignal): Promise<void>
  /** Verify direct ownership, close admission, and persist the child's archival.
   * @param parent - exact active requesting Session header.
   * @param target - direct child identity.
   * @param close - quiesce a resident child before committing the archive.
   * @param signal - cancellation before archive admission.
   * @returns when the closure and archival commit have settled.
   */
  archive(parent: SessionHeader, target: SessionId, close: () => Promise<void>, signal: AbortSignal): Promise<void>
}

/** Replaceable Subagent Provider; Programs retain Agent execution and Session writing. */
export interface NativeSubagentOperations {
  /** Selected native child transport name. */
  readonly providerName: string
  /** Jobs registry selected by this Provider for background starts; absent in foreground-only assemblies. */
  readonly backgroundJobs: NativeJobRegistry | undefined
  /** Tools registry selected for child permissions and continuation controls; absent in tool-free assemblies. */
  readonly continuationTools: NativeToolRegistry | undefined
  /**
   * Observe in-process results after cleanup; an interrupted turn does not finish a still-resident continuation.
   * @param listener - exact parent and completed result observer.
   * @returns idempotent observer removal; synchronous throws and rejected observer promises are reported without changing child settlement.
   */
  onFinished(listener: NativeSubagentFinishedListener): () => void
  /** Observe external children after the selected writer flushed their Native lineage fact. */
  onExternalStarted(listener: NativeExternalSubagentStartedListener): () => void
  /** Observe external terminal facts after the owned process range is quiescent and the parent writer flushed. */
  onExternalFinished(listener: NativeExternalSubagentFinishedListener): () => void
  /**
   * Resolve the latest logged parent route, budgets and scoped deployment choices, bounded by an external caller when present.
   * @param request - exact active initiating parent, prompt and deployment policy.
   * @returns explicit detached child request, including disabled builtin tools.
   */
  resolve(request: {
    readonly agent: NativeAgent
    readonly session: Session
    readonly label: string
    readonly prompt: readonly ContentBlock[]
    readonly options: NativeSubagentOptions
    readonly delegationContext?: NativeToolDelegationContext
    readonly responsesGeneration?: NativeResponsesPreparedGeneration
    readonly approvalRequester?: NativeExternalSubagentApprovalRequester
  }): NativeSubagentRequest
  /**
   * Spawn one fresh child through the parent's existing executor.
   * @param request - resolved child request.
   * @param signal - caller cancellation, owning execution through final cleanup.
   * @returns actual output and terminal reason after writer and resource release.
   */
  run(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeSubagentResult | NativeExternalSubagentResult>
  /**
   * Publish one child handle only after the selected executor reports durable initial readiness.
   * @param request - resolved child composition.
   * @param signal - caller cancellation, retained through child settlement.
   * @returns the actual Session identity and result owned by the existing executor.
   */
  start(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeSubagentRun>
  /**
   * Start an Agent-owned child under the selected Jobs registry.
   * An external driver starts a one-shot product run and returns its parent-owned operation id, not a child Session.
   * @param request - resolved child request with the foreground permission restrictions.
   * @param signal - startup cancellation, relinquished only after actual child readiness.
   * @returns child identity and job handle after initial durable facts are committed; startup failures reject after cleanup.
   */
  startBackground(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeSubagentBackground | NativeExternalSubagentBackground>
  /** Create a durable continuable child and accept its first message without waiting for model output.
   * @param request - resolved child permissions and startup composition.
   * @param signal - cancellation before durable message acceptance.
   * @returns actual child and accepted input identities.
   */
  startContinuable(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeSubagentContinuation>
  /** Send to an adjacent live child or cold-resume a durable continuable child.
   * @param request - exact caller, recipient and authored content.
   * @param signal - cancellation before durable acceptance.
   * @returns the accepted message id, independently of its eventual answer.
   */
  sendMessage(request: NativeSubagentControlRequest & { readonly content: readonly ContentBlock[] },
    signal: AbortSignal): Promise<MessageId>
  /** List continuable children without loading Agents or granting control permissions.
   * @param request - exact initiating Agent, active Session and resolved listing scope.
   * @param signal - corpus and per-item read cancellation.
   * @returns stable direct-child or pre-order descendant rows and per-item diagnostics.
   */
  list(request: { readonly agent: NativeAgent; readonly session: Session; readonly scope: 'children' | 'descendants' },
    signal: AbortSignal): Promise<readonly NativeSubagentCatalogEntry[]>
  /** Interrupt a live descendant's current turn while retaining pending input.
   * @param request - exact active ancestor and addressed child; absent targets are a no-op.
   */
  interrupt(request: NativeSubagentControlRequest): void
  /** Install the selected Program's Fleet controls for the local Session transport.
   * @param policy - quota reservation and archive authority.
   * @returns disposer for this registration.
   */
  registerFleetPolicy?(policy: NativeSubagentFleetPolicy): () => void
  /** Close and archive one exact direct child under the installed policy.
   * @param request - active parent and addressed child.
   * @param signal - cancellation before admission.
   * @returns completion after the archive is durable.
   */
  archive?(request: NativeSubagentControlRequest, signal: AbortSignal): Promise<void>
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices {
    subagents: NativeSubagentOperations
    subagentControls: NativeSubagentControlTools
  }
}

interface ExternalAdmission {
  readonly request: NativeSubagentRequest
  readonly driver: NativeExternalSubagentDriver
  readonly parent: NativeActiveSessionOwner
  readonly root: NativeActiveSessionOwner
  readonly parentEpoch: string
  readonly rootEpoch: string
  readonly approvalRequester?: NativeExternalSubagentApprovalRequester
  state: 'issued' | 'consumed'
}

interface ExternalOperation {
  readonly parent: NativeActiveSessionOwner
  readonly root: NativeActiveSessionOwner
  readonly controller: AbortController
  readonly settled: PromiseWithResolvers<void>
  readonly modelReady: PromiseWithResolvers<void>
  readonly modelAttempts: Map<NativeExternalModelAttemptLease, ExternalModelAttemptState>
  readonly toolCallGrants: WeakMap<NativeExternalToolCallGrant, ExternalToolCallState>
  readonly issuedToolCalls: Set<ExternalToolCallState>
  readonly unsettledToolCalls: Set<ExternalToolCallState>
  readonly toolPending: Set<Promise<void>>
  readonly approvalRequests: Set<Promise<void>>
  readonly drainFailures: unknown[]
  modelAdmissionSettled: PromiseWithResolvers<void>
  toolOperations?: NativeExternalToolOperations
  responsesTransport?: NativeResponsesTransport
  toolLane: Promise<void>
  modelReadyState: 'pending' | 'ready' | 'rejected'
  modelAttemptCount: number
  modelAdmissionPending: boolean
  modelAdmissionClosed: boolean
  toolAdmissionClosed: boolean
  turnConcluded: boolean
  fatalError?: Error
}

interface ExternalModelAttemptState {
  readonly settled: PromiseWithResolvers<void>
  state: 'pending' | 'settling' | 'settled'
}

interface ExternalToolCallState {
  readonly sequence: number
  readonly call: NativeExternalToolCall
  state: 'issued' | 'settling' | 'settled'
}

type ExternalOperationEventPayload = NativeExternalOperationEvent extends infer Event
  ? Event extends NativeExternalOperationEvent
    ? Omit<Event, 'version' | 'id' | 'parentSessionId' | 'parentEpoch' | 'rootSessionId' | 'rootEpoch'>
    : never
  : never

type ExternalCleanup = { readonly kind: 'quiescent' } | { readonly kind: 'failed'; readonly error: unknown }
interface ExternalDrainFailure { readonly error: unknown }

function stopReason(reason: TurnEndReason | undefined): NativeSubagentResult['stopReason'] {
  switch (reason?.kind) {
    case 'completed': return 'completed'
    case 'max-tokens': return 'max-tokens'
    case 'aborted': return 'aborted'
    case 'blocked': return 'refusal'
    case 'interrupted':
    case 'error':
    default: return 'error'
  }
}

/** One in-process Provider without a second Agent loop, result registry or writer. */
export class NativeSpawnSubagents implements NativeSubagentOperations {
  private readonly pending = new Map<Promise<unknown>, AbortSignal>()
  private readonly finished = new Set<NativeSubagentFinishedListener>()
  private readonly externalStarted = new Set<NativeExternalSubagentStartedListener>()
  private readonly externalFinished = new Set<NativeExternalSubagentFinishedListener>()
  private readonly externalOperations = new Set<ExternalOperation>()
  private externalDrainFailure: ExternalDrainFailure | undefined
  private readonly ownerDrains = new WeakMap<NativeActiveSessionOwner, Promise<void>>()
  private readonly ownerDrainFailures = new WeakMap<NativeActiveSessionOwner, ExternalDrainFailure>()
  private readonly epochs = new WeakMap<NativeActiveSessionOwner, string>()
  private readonly externalAdmissions = new WeakMap<NativeSubagentRequest, ExternalAdmission>()
  private readonly externalAttemptOwners = new WeakMap<NativeExternalModelAttemptLease, ExternalOperation>()
  private readonly externalDriver: NativeExternalSubagentDriver | undefined
  private readonly continuations: NativeSubagentContinuations
  private fleetPolicy: NativeSubagentFleetPolicy | undefined
  private readonly fleetRuns = new Map<SessionId, () => Promise<void>>()
  private readonly cancellation = new AbortController()
  private readonly removeDetached: () => Promise<void>
  private closing = false
  private disposal: Promise<void> | undefined
  constructor(private readonly context: NativeContext, readonly providerName: string) {
    const driver = context.optional('externalSubagentDriver')
    if (providerName === 'spawn' ? driver !== undefined : driver === undefined || driver.name !== providerName) {
      throw new Error(`native-subagent: providerName "${providerName}" does not select the installed external driver`)
    }
    this.externalDriver = driver
    this.removeDetached = context.require('activeSessions').onDetached(owner => this.closeExternalForOwner(owner))
    this.continuations = new NativeSubagentContinuations(context, providerName, (request, setup) => { this.prepare(request, setup) },
      (event) => { this.publishFinished(event) }, id => this.fleetPolicy?.isClosed(id) === true,
      (parent, child, signal) => this.fleetPolicy?.retainExisting(parent, child, signal) ?? Promise.resolve())
  }

  /** @inheritdoc */
  get backgroundJobs(): NativeJobRegistry | undefined { return this.context.optional('jobs') }

  /** @inheritdoc */
  get continuationTools(): NativeToolRegistry | undefined { return this.context.optional('tools') }

  /** @inheritdoc */
  onFinished(listener: NativeSubagentFinishedListener): () => void {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    this.finished.add(listener)
    return () => { this.finished.delete(listener) }
  }

  /** @inheritdoc */
  onExternalStarted(listener: NativeExternalSubagentStartedListener): () => void {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    this.externalStarted.add(listener)
    return () => { this.externalStarted.delete(listener) }
  }

  /** @inheritdoc */
  onExternalFinished(listener: NativeExternalSubagentFinishedListener): () => void {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    this.externalFinished.add(listener)
    return () => { this.externalFinished.delete(listener) }
  }

  /** @inheritdoc */
  resolve(request: Parameters<NativeSubagentOperations['resolve']>[0]): NativeSubagentRequest {
    if (request.options.inheritCompletedTurns === true && this.externalDriver !== undefined) {
      throw new Error('native-subagent: completed-turn seed requires the in-process executor')
    }
    const { agent, session, options } = request
    const inherited = request.delegationContext
    const parent = this.context.require('sessionExecution').configuration(agent, session)
    const latest = session.requestHeader()?.config
    const parentProvider = inherited?.provider ?? latest?.provider ?? parent.provider
    const parentModel = inherited?.model ?? latest?.model ?? parent.model
    const parentMaxSteps = inherited?.maxSteps ?? parent.maxSteps
    const parentMaxTokens = inherited === undefined ? latest === undefined ? parent.maxTokens : latest.maxTokens : inherited.maxTokens
    const provider = options.provider ?? parentProvider
    const model = options.model ?? parentModel
    const changedRoute = provider !== parentProvider || model !== parentModel
    const reasoningEffort = options.reasoningEffort ?? (changedRoute ? undefined
      : inherited === undefined ? latest === undefined ? parent.reasoningEffort : latest.reasoningEffort : inherited.reasoningEffort)
    const maxSteps = Math.min(options.maxSteps ?? parentMaxSteps, parentMaxSteps)
    const maxTokens = options.maxTokens === undefined ? parentMaxTokens
      : parentMaxTokens === undefined ? options.maxTokens : Math.min(options.maxTokens, parentMaxTokens)
    const maxDepth = inherited === undefined ? options.maxDepth : Math.min(options.maxDepth, inherited.maxDepth)
    if (options.toolFilter !== undefined && this.context.optional('tools') === undefined) {
      throw new Error('native-subagent: toolFilter requires tools')
    }
    if (options.outputSchema !== undefined) {
      assertObjectJsonSchema(options.outputSchema)
      if (this.context.optional('tools') === undefined) throw new Error('native-subagent: outputSchema requires tools')
    }
    const routeOverrides: NativeExternalSubagentRouteOverrides = {
      ...options.provider === undefined ? {} : { provider: options.provider },
      ...options.model === undefined ? {} : { model: options.model },
      ...options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort },
    }
    const restrictNames = (names: readonly string[] | undefined): readonly string[] | undefined => names === undefined ? undefined
      : names.filter(name => (options.toolFilter?.allow === undefined || options.toolFilter.allow.includes(name))
        && !options.toolFilter?.deny?.includes(name))
    const delegationContext = inherited === undefined ? undefined : Object.freeze({
      ...inherited,
      maxDepth,
      toolNames: Object.freeze([...(restrictNames(inherited.toolNames) ?? [])]),
      builtinToolNames: Object.freeze([...(restrictNames(inherited.builtinToolNames) ?? [])]),
      programToolNames: Object.freeze([...(restrictNames(inherited.programToolNames) ?? [])]),
    })
    const canonical: NativeSubagentRequest = Object.freeze({ agent, session, label: request.label,
      prompt: structuredClone(request.prompt), maxDepth,
      config: Object.freeze({ cwd: inherited?.cwd ?? parent.cwd, provider, model, systemPrompt: parent.systemPrompt,
        maxSteps, builtinTools: false,
        ...reasoningEffort === undefined ? {} : { reasoningEffort }, ...maxTokens === undefined ? {} : { maxTokens } }),
      routeOverrides: Object.freeze(routeOverrides),
      ...options.persona === undefined ? {} : { persona: options.persona },
      ...options.toolFilter === undefined ? {} : { toolFilter: structuredClone(options.toolFilter) },
      ...delegationContext === undefined ? {} : { delegationContext },
      ...request.responsesGeneration === undefined ? {} : { responsesGeneration: request.responsesGeneration },
      ...options.inheritCompletedTurns === true ? { inheritCompletedTurns: true } : {},
      ...options.outputSchema === undefined ? {} : { outputSchema: structuredClone(options.outputSchema) } })
    const resolved: NativeSubagentRequest = Object.freeze({ ...canonical, prompt: structuredClone(canonical.prompt),
      config: Object.freeze({ ...canonical.config }), routeOverrides: Object.freeze({ ...canonical.routeOverrides }),
      ...canonical.delegationContext === undefined ? {} : { delegationContext: Object.freeze({
        ...canonical.delegationContext,
        toolNames: Object.freeze([...canonical.delegationContext.toolNames]),
        builtinToolNames: Object.freeze([...canonical.delegationContext.builtinToolNames]),
        programToolNames: Object.freeze([...canonical.delegationContext.programToolNames]),
      }) },
      ...canonical.toolFilter === undefined ? {} : { toolFilter: structuredClone(canonical.toolFilter) },
      ...canonical.outputSchema === undefined ? {} : { outputSchema: structuredClone(canonical.outputSchema) } })
    if (this.externalDriver !== undefined) {
      const owners = this.captureExternalOwners(agent, session)
      const admission: ExternalAdmission = { request: canonical, driver: this.externalDriver,
        parent: owners.parent, root: owners.root, parentEpoch: this.epoch(owners.parent), rootEpoch: this.epoch(owners.root),
        ...request.approvalRequester === undefined ? {} : { approvalRequester: request.approvalRequester }, state: 'issued' }
      this.assertExternalAdmission(admission)
      this.externalAdmissions.set(resolved, admission)
    }
    return resolved
  }

  /** @inheritdoc */
  run(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeSubagentResult | NativeExternalSubagentResult> {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    const effective = AbortSignal.any([signal, this.context.signal, this.cancellation.signal])
    const driver = this.externalDriver
    if (driver !== undefined) {
      const admission = this.externalAdmissions.get(request)
      if (admission === undefined || admission.state !== 'issued' || admission.driver !== driver) {
        throw new Error('native-subagent: external child requires an unused request issued by this Provider')
      }
      this.assertExternalAdmission(admission)
      admission.state = 'consumed'
      return this.track(this.executeExternal(admission, effective), effective)
    }
    return this.track(this.execute(request, effective), effective)
  }

  /** @inheritdoc */
  async start(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeSubagentRun> {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    this.assertSessionBackedProvider()
    signal.throwIfAborted()
    const cancellation = new AbortController()
    const effective = AbortSignal.any([signal, this.context.signal, cancellation.signal, this.cancellation.signal])
    const id = SessionId(randomUUID())
    const ready = Promise.withResolvers<void>()
    let published = false
    const task = this.track(this.execute(request, effective, { id, onReady: () => {
      effective.throwIfAborted()
      published = true
      ready.resolve()
    } }), effective)
    void task.then(() => {
      if (!published) ready.reject(new Error('native-subagent: child settled before readiness'))
    }, ready.reject)
    await ready.promise
    let disposal: Promise<void> | undefined
    return { id, result: task, dispose: () => {
      if (disposal !== undefined) return disposal
      if (!effective.aborted) cancellation.abort({ kind: 'native-subagent-run-disposed' })
      disposal = task.then(() => {}, (error: unknown) => {
        if (effective.aborted && isCancellation(error, effective.reason)) return
        throw error
      })
      return disposal
    } }
  }

  /** @inheritdoc */
  async startBackground(
    request: NativeSubagentRequest,
    signal: AbortSignal,
  ): Promise<NativeSubagentBackground | NativeExternalSubagentBackground> {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    if (this.externalDriver !== undefined) return this.startExternalBackground(request, signal)
    this.assertSessionBackedProvider()
    const jobs = this.backgroundJobs
    if (jobs === undefined) throw new Error('native-subagent: background execution requires jobs')
    signal.throwIfAborted()
    const id = SessionId(randomUUID())
    const ready = Promise.withResolvers<void>()
    const startup = new AbortController()
    const cancelStartup = (): void => { startup.abort(signal.reason) }
    signal.addEventListener('abort', cancelStartup, { once: true })
    const publication = { ready: false }
    let task: Promise<NativeSubagentResult> | undefined
    try {
      const jobId = jobs.start({ agent: request.agent, kind: 'subagent', label: request.label,
        run: async (jobSignal, publishOutput) => {
          const effective = AbortSignal.any([jobSignal, startup.signal, this.context.signal, this.cancellation.signal])
          task = this.track(this.execute(request, effective, { id, agentLifetime: true, onReady: () => {
            if (publication.ready) return
            effective.throwIfAborted()
            publication.ready = true
            signal.removeEventListener('abort', cancelStartup)
            ready.resolve()
          }, isPublished: () => publication.ready, publishOutput }), effective)
          try {
            const result = await task
            return { status: result.stopReason === 'completed' ? 'completed'
              : result.stopReason === 'aborted' ? 'cancelled' : 'failed', detail: result.stopReason,
            output: result.output.filter(block => block.type === 'text').map(block => block.text).join('\n') }
          } finally {
            if (!publication.ready) ready.resolve()
          }
        },
      })
      await ready.promise
      // Readiness failures settle only after delegation has drained its owned resources.
      if (!publication.ready) {
        await task
        throw new Error('native-subagent: child ended before readiness')
      }
      return { id, jobId, provider: this.providerName }
    } finally {
      signal.removeEventListener('abort', cancelStartup)
    }
  }

  private async startExternalBackground(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeExternalSubagentBackground> {
    const driver = this.externalDriver
    if (driver === undefined) throw new Error('native-subagent: external background requires an external driver')
    const jobs = this.backgroundJobs
    if (jobs === undefined) throw new Error('native-subagent: background execution requires jobs')
    signal.throwIfAborted()
    const admission = this.externalAdmissions.get(request)
    if (admission === undefined || admission.state !== 'issued' || admission.driver !== driver) {
      throw new Error('native-subagent: external child requires an unused request issued by this Provider')
    }
    this.assertExternalAdmission(admission)
    admission.state = 'consumed'
    const ready = Promise.withResolvers<void>()
    const startup = new AbortController()
    const cancelStartup = (): void => { startup.abort(signal.reason) }
    signal.addEventListener('abort', cancelStartup, { once: true })
    const publication: { ready: boolean; id?: NativeExternalSubagentId; remoteId?: string } = { ready: false }
    let task: Promise<NativeExternalSubagentResult> | undefined
    try {
      const jobId = jobs.start({ agent: request.agent, kind: 'subagent', label: request.label,
        run: async (jobSignal, publishOutput) => {
          const effective = AbortSignal.any([jobSignal, startup.signal, this.context.signal, this.cancellation.signal])
          task = this.track(this.executeExternal(admission, effective, {
            onReady: (started) => {
              if (publication.ready) return
              effective.throwIfAborted()
              publication.ready = true
              publication.id = started.id
              publication.remoteId = started.remoteId
              signal.removeEventListener('abort', cancelStartup)
              ready.resolve()
            },
          }), effective)
          try {
            const result = await task
            const partial = result.output.filter(block => block.type === 'text').map(block => block.text).join('')
            const diagnostic = result.diagnostic !== undefined && result.diagnostic.length > 0
              ? `Diagnostic: ${result.diagnostic}` : ''
            const text = [diagnostic, partial].filter(part => part.length > 0).join('\n')
            if (text.length > 0) publishOutput(text)
            return { status: result.stopReason === 'completed' ? 'completed'
              : result.stopReason === 'aborted' ? 'cancelled' : 'failed', detail: result.stopReason, output: text }
          } finally {
            if (!publication.ready) ready.resolve()
          }
        },
      })
      await ready.promise
      if (!publication.ready || publication.id === undefined || publication.remoteId === undefined) {
        await task
        throw new Error('native-subagent: external child ended before readiness')
      }
      return { id: publication.id, remoteId: publication.remoteId, jobId, provider: this.providerName }
    } finally {
      signal.removeEventListener('abort', cancelStartup)
    }
  }

  /** @inheritdoc */
  startContinuable(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeSubagentContinuation> {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    if (request.inheritCompletedTurns === true) {
      throw new Error('native-subagent: completed-turn seed supports one-shot runs only')
    }
    this.assertSessionBackedProvider()
    const effective = AbortSignal.any([signal, this.context.signal, this.cancellation.signal])
    return this.track(this.createContinuable(request, effective), effective)
  }

  private async createContinuable(request: NativeSubagentRequest, signal: AbortSignal): Promise<NativeSubagentContinuation> {
    if (this.fleetPolicy === undefined) return this.continuations.start(request, signal)
    const id = request.id ?? SessionId(randomUUID())
    const release = await this.fleetPolicy.reserve(request.session.header, id, true, signal)
    let retained = false
    try {
      return await this.continuations.start({ ...request, id }, signal, () => { retained = true })
    } finally { release(retained) }
  }

  /** @inheritdoc */
  sendMessage(request: NativeSubagentControlRequest & { readonly content: readonly ContentBlock[] },
    signal: AbortSignal): Promise<MessageId> {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    const effective = AbortSignal.any([signal, this.context.signal, this.cancellation.signal])
    return this.track(this.continuations.send(request.agent, request.session, request.target, request.content,
      effective, request.delegationContext), effective)
  }

  /** @inheritdoc */
  list(request: Parameters<NativeSubagentOperations['list']>[0], signal: AbortSignal): Promise<readonly NativeSubagentCatalogEntry[]> {
    if (this.closing) throw new Error('native-subagent: Provider is closing')
    const effective = AbortSignal.any([signal, this.context.signal, this.cancellation.signal])
    return this.track(this.continuations.list(request.agent, request.session, request.scope, effective), effective)
  }

  /** @inheritdoc */
  interrupt(request: NativeSubagentControlRequest): void {
    this.continuations.interrupt(request.agent, request.session, request.target)
  }

  /** @inheritdoc */
  registerFleetPolicy(policy: NativeSubagentFleetPolicy): () => void {
    this.assertSessionBackedProvider()
    if (this.fleetPolicy !== undefined) throw new Error('native subagent: Fleet policy is already registered')
    this.fleetPolicy = policy
    return () => { if (this.fleetPolicy === policy) this.fleetPolicy = undefined }
  }

  /** @inheritdoc */
  async archive(request: NativeSubagentControlRequest, signal: AbortSignal): Promise<void> {
    this.context.require('sessionExecution').configuration(request.agent, request.session)
    const policy = this.fleetPolicy
    if (policy === undefined) throw new Error('native subagent: Fleet policy is unavailable')
    const effective = AbortSignal.any([signal, this.context.signal, this.cancellation.signal])
    await this.track(policy.archive(request.session.header, request.target, async () => {
      const stop = this.fleetRuns.get(request.target)
      if (stop !== undefined) await stop()
      else await this.continuations.close(request.target)
    }, effective), effective)
  }

  private assertSessionBackedProvider(): void {
    if (this.externalDriver !== undefined) {
      throw new Error(`native-subagent: "${this.providerName}" provides external one-shot runs, not local Session children`)
    }
  }

  private captureExternalOwners(agent: NativeAgent, session: Session): {
    readonly parent: NativeActiveSessionOwner
    readonly root: NativeActiveSessionOwner
  } {
    const active = this.context.require('activeSessions')
    const parent = active.owner(agent, session)
    if (parent === undefined) throw new Error('native-subagent: external child requires the exact active parent owner')
    const bySession = new Map(active.owners().map(owner => [owner.session.id, owner]))
    const visited = new Set<SessionId>([parent.session.id])
    let root = parent
    while (root.invocation !== 'root') {
      const parentId = root.session.header.parentSession
      if (parentId === undefined || visited.has(parentId)) {
        throw new Error('native-subagent: active delegated parent has no valid invocation-root lineage')
      }
      visited.add(parentId)
      const ancestor = bySession.get(parentId)
      if (ancestor === undefined) throw new Error('native-subagent: invocation root is not an active owner')
      root = ancestor
    }
    if (active.owner(parent.agent, parent.session) !== parent || active.owner(root.agent, root.session) !== root) {
      throw new Error('native-subagent: parent or invocation-root owner was released during admission')
    }
    return { parent, root }
  }

  private assertExternalAdmission(admission: ExternalAdmission): void {
    const active = this.context.require('activeSessions')
    if (active.owner(admission.parent.agent, admission.parent.session) !== admission.parent
      || active.owner(admission.root.agent, admission.root.session) !== admission.root
      || !this.externalEpochsMatch(admission)) {
      throw new Error('native-subagent: resolved external child belongs to a released or replaced parent/root owner')
    }
  }

  private externalModelAdmissionClosed(operation: ExternalOperation): boolean {
    return operation.modelAdmissionClosed
  }

  private externalEpochsMatch(admission: ExternalAdmission): boolean {
    return this.epoch(admission.parent) === admission.parentEpoch && this.epoch(admission.root) === admission.rootEpoch
  }

  private settleExternalModelGate(operation: ExternalOperation, error?: Error): void {
    if (operation.modelReadyState !== 'pending') return
    if (error === undefined) {
      operation.modelReadyState = 'ready'
      operation.modelReady.resolve()
    } else {
      operation.modelReadyState = 'rejected'
      operation.modelReady.reject(error)
    }
  }

  private failExternalOperation(operation: ExternalOperation, error: Error): void {
    if (operation.fatalError !== undefined) return
    operation.fatalError = error
    this.abandonExternalToolCallGrants(operation)
    this.settleExternalModelGate(operation, error)
    if (!operation.controller.signal.aborted) operation.controller.abort(error)
  }

  private abandonExternalToolCallGrants(operation: ExternalOperation): void {
    for (const state of operation.issuedToolCalls) {
      state.state = 'settled'
      operation.unsettledToolCalls.delete(state)
    }
    operation.issuedToolCalls.clear()
  }

  private async waitForExternalModelGate(operation: ExternalOperation, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (operation.modelReadyState === 'ready') return
    if (operation.modelReadyState === 'rejected') throw operation.fatalError ?? new Error('native-subagent: external model admission closed')
    let onAbort: (() => void) | undefined
    try {
      await Promise.race([
        operation.modelReady.promise,
        new Promise<void>((resolve) => {
          onAbort = () => { resolve() }
          signal.addEventListener('abort', onAbort, { once: true })
        }),
      ])
    } finally {
      if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
    }
    signal.throwIfAborted()
  }

  private externalOperationEvent(admission: ExternalAdmission, id: NativeExternalSubagentId,
    event: ExternalOperationEventPayload): NativeExternalOperationEvent {
    return { version: 0, id, parentSessionId: admission.parent.session.id, parentEpoch: admission.parentEpoch,
      rootSessionId: admission.root.session.id, rootEpoch: admission.rootEpoch, ...event }
  }

  private async persistExternalOperationEvent(admission: ExternalAdmission, operation: ExternalOperation,
    event: NativeExternalOperationEvent): Promise<void> {
    if (!this.externalEpochsMatch(admission)) {
      const error = new Error('native-subagent: external model operation belongs to a changed parent/root epoch')
      this.failExternalOperation(operation, error)
      throw error
    }
    try {
      admission.parent.append('subagent/external-operation', event)
      await admission.parent.flush()
      if (!this.externalEpochsMatch(admission)) {
        throw new Error('native-subagent: external model operation parent/root epoch changed during persistence')
      }
    } catch (error: unknown) {
      this.recordExternalDrainFailure(operation, error)
      this.failExternalOperation(operation, error instanceof Error ? error : new Error(String(error)))
      throw error
    }
  }

  private externalModelOperations(admission: ExternalAdmission, operation: ExternalOperation, id: NativeExternalSubagentId,
    route: NativeExternalSubagentRequest['route'], signal: AbortSignal, maxSteps: number,
    tools: NativeExternalToolOperations): NativeExternalSubagentModelOperations {
    const throwIfFailed = (): void => {
      const error = operation.fatalError
      if (error !== undefined) throw error
    }
    const failAttempt = async (lease: NativeExternalModelAttemptLease, failure: NativeExternalModelFailure): Promise<void> => {
      const attempt = operation.modelAttempts.get(lease)
      if (this.externalAttemptOwners.get(lease) !== operation || attempt === undefined || attempt.state !== 'pending') {
        const error = new Error('native-subagent: external model attempt lease is foreign, settled, or already settling')
        this.failExternalOperation(operation, error)
        throw error
      }
      attempt.state = 'settling'
      try {
        const event = this.externalOperationEvent(admission, id,
          { kind: 'model-failure', sequence: lease.sequence, failure: structuredClone(failure), at: Date.now() })
        await this.persistExternalOperationEvent(admission, operation, event)
      } finally {
        attempt.state = 'settled'
        attempt.settled.resolve()
      }
    }
    const model: NativeExternalSubagentModelOperations = {
      tools: Object.freeze({ schemas: tools.schemas, programSchemas: tools.programSchemas, promptText: tools.promptText }),
      admitModelRequest: async (request: NativeExternalModelRequest): Promise<NativeExternalModelAttemptLease> => {
        if (operation.modelAdmissionClosed) throw new Error('native-subagent: external model admission is closed')
        if (operation.modelAdmissionPending) {
          const error = new Error('native-subagent: concurrent external model requests are not allowed')
          this.failExternalOperation(operation, error)
          throw error
        }
        operation.modelAdmissionPending = true
        operation.modelAdmissionSettled = Promise.withResolvers<void>()
        let attempt: ExternalModelAttemptState | undefined
        let rejectAdmissionOnly = false
        try {
          this.assertExternalAdmission(admission)
          signal.throwIfAborted()
          throwIfFailed()
          if (operation.turnConcluded) {
            rejectAdmissionOnly = true
            throw new Error('native-subagent: a settled tool call concluded the external turn')
          }
          if ([...operation.modelAttempts.values()].some(attempt => attempt.state !== 'settled')
            || operation.unsettledToolCalls.size > 0) {
            rejectAdmissionOnly = true
            throw new Error('native-subagent: the previous model/tool batch has not settled')
          }
          if (request.route.provider !== route.provider || request.route.model !== route.model) {
            throw new Error('native-subagent: external model request route differs from the Engine-selected route')
          }
          if (operation.modelAttemptCount >= maxSteps) {
            throw new RangeError(`native-subagent: external model attempts exceed maxSteps (${maxSteps})`)
          }
          const sequence = ++operation.modelAttemptCount
          await this.waitForExternalModelGate(operation, signal)
          this.assertExternalAdmission(admission)
          throwIfFailed()
          signal.throwIfAborted()
          const lease = issueNativeExternalModelAttemptLease(sequence, signal)
          attempt = { settled: Promise.withResolvers<void>(), state: 'pending' }
          operation.modelAttempts.set(lease, attempt)
          this.externalAttemptOwners.set(lease, operation)
          const event = this.externalOperationEvent(admission, id,
            { kind: 'model-request', sequence, route: request.route, requestBody: request.requestBody, at: Date.now() })
          await this.persistExternalOperationEvent(admission, operation, event)
          this.assertExternalAdmission(admission)
          signal.throwIfAborted()
          if (this.externalModelAdmissionClosed(operation)) {
            throw new Error('native-subagent: external model admission closed during request persistence')
          }
          throwIfFailed()
          return lease
        } catch (error: unknown) {
          if (attempt?.state === 'pending') {
            attempt.state = 'settled'
            attempt.settled.resolve()
          }
          if (!rejectAdmissionOnly && operation.fatalError === undefined) {
            this.failExternalOperation(operation, error instanceof Error ? error : new Error(String(error)))
          }
          throw error
        } finally {
          operation.modelAdmissionPending = false
          operation.modelAdmissionSettled.resolve()
        }
      },
      recordModelResponse: async (lease: NativeExternalModelAttemptLease,
        response: NativeExternalModelResponse): Promise<readonly NativeExternalToolCallGrant[]> => {
        const attempt = operation.modelAttempts.get(lease)
        if (this.externalAttemptOwners.get(lease) !== operation || attempt === undefined || attempt.state !== 'pending') {
          const error = new Error('native-subagent: external model response lease is foreign, settled, or already settling')
          this.failExternalOperation(operation, error)
          throw error
        }
        attempt.state = 'settling'
        const capturedResponse = structuredClone(response)
        try {
          const event = this.externalOperationEvent(admission, id,
            { kind: 'model-response', sequence: lease.sequence, events: capturedResponse.events,
              completed: capturedResponse.completed, toolCalls: capturedResponse.toolCalls, at: Date.now() })
          await this.persistExternalOperationEvent(admission, operation, event)
          this.assertExternalAdmission(admission)
          signal.throwIfAborted()
          if (operation.modelAdmissionClosed) throw new Error('native-subagent: external model admission closed during response persistence')
          const callIds = new Set<ToolCallId>()
          const schemaNames = new Set(tools.schemas.map(schema => schema.name))
          for (const call of capturedResponse.toolCalls) {
            if (callIds.has(call.callId) || !schemaNames.has(call.name)) {
              throw new Error(`native-subagent: external response contains a duplicate or unauthorized tool call "${call.name}"`)
            }
            callIds.add(call.callId)
          }
          const grants = capturedResponse.toolCalls.map((call) => {
            const capturedCall = Object.freeze({ ...call, arguments: structuredClone(call.arguments) })
            const grant = issueNativeExternalToolCallGrant(capturedCall)
            const state: ExternalToolCallState = { sequence: lease.sequence, call: capturedCall, state: 'issued' }
            operation.toolCallGrants.set(grant, state)
            operation.issuedToolCalls.add(state)
            operation.unsettledToolCalls.add(state)
            return grant
          })
          return Object.freeze(grants)
        } catch (error: unknown) {
          this.failExternalOperation(operation, error instanceof Error ? error : new Error(String(error)))
          throw error
        } finally {
          attempt.state = 'settled'
          attempt.settled.resolve()
        }
      },
      recordModelFailure: failAttempt,
      executeTool: (grant: NativeExternalToolCallGrant, toolSignal: AbortSignal): Promise<NativeExternalToolSettlement> => {
        if (operation.toolAdmissionClosed) {
          return Promise.reject(new Error('native-subagent: external tool admission is closed'))
        }
        const state = operation.toolCallGrants.get(grant)
        if (state === undefined || state.state !== 'issued') {
          const error = new Error('native-subagent: external tool-call grant is foreign, settled, or already settling')
          this.failExternalOperation(operation, error)
          return Promise.reject(error)
        }
        state.state = 'settling'
        operation.issuedToolCalls.delete(state)
        const work = operation.toolLane.then(() => this.executeExternalTool(admission, operation, id, state, signal, toolSignal))
        operation.toolLane = work.then(() => {}, () => {})
        const settled = work.then(() => {}, () => {})
        operation.toolPending.add(settled)
        return work.finally(() => { operation.toolPending.delete(settled) })
      },
      fatal: (error: Error): void => { this.failExternalOperation(operation, error) },
    }
    return Object.freeze(model)
  }

  private async executeExternalTool(admission: ExternalAdmission, operation: ExternalOperation,
    id: NativeExternalSubagentId, state: ExternalToolCallState, signal: AbortSignal,
    toolSignal: AbortSignal): Promise<NativeExternalToolSettlement> {
    const effective = AbortSignal.any([signal, toolSignal])
    const { sequence, call } = state
    const throwIfFailed = (): void => {
      const error = operation.fatalError
      if (error !== undefined) throw error
    }
    try {
      effective.throwIfAborted()
      this.assertExternalAdmission(admission)
      throwIfFailed()
      await this.persistExternalOperationEvent(admission, operation, this.externalOperationEvent(admission, id, {
        kind: 'tool-call', modelSequence: sequence, callId: call.callId, name: call.name,
        arguments: structuredClone(call.arguments), at: Date.now(),
      }))
      this.assertExternalAdmission(admission)
      effective.throwIfAborted()
      throwIfFailed()
      const tools = operation.toolOperations
      if (tools === undefined) throw new Error('native-subagent: external tool capture is unavailable')
      const invocation = await tools.execute(call, effective)
      const result = structuredClone(invocation.result)
      await this.persistExternalOperationEvent(admission, operation, this.externalOperationEvent(admission, id, {
        kind: 'tool-result', modelSequence: sequence, callId: call.callId, name: call.name,
        arguments: structuredClone(call.arguments), result, at: Date.now(),
      }))
      this.assertExternalAdmission(admission)
      effective.throwIfAborted()
      throwIfFailed()
      const accepted = await invocation.acceptRecordedResult()
      const settlement = Object.freeze({ result, settlementContexts: structuredClone(accepted.settlementContexts),
        concludesTurn: accepted.concludesTurn })
      operation.turnConcluded ||= accepted.concludesTurn
      await this.persistExternalOperationEvent(admission, operation, this.externalOperationEvent(admission, id, {
        kind: 'tool-settlement', modelSequence: sequence, callId: call.callId,
        settlementContexts: settlement.settlementContexts, concludesTurn: settlement.concludesTurn, at: Date.now(),
      }))
      effective.throwIfAborted()
      throwIfFailed()
      const images = await invocation.readAcceptedImages()
      effective.throwIfAborted()
      throwIfFailed()
      return Object.freeze({ ...settlement, images })
    } catch (error: unknown) {
      if (!effective.aborted) {
        this.failExternalOperation(operation, error instanceof Error ? error : new Error(String(error)))
      }
      throw error
    } finally {
      state.state = 'settled'
      operation.unsettledToolCalls.delete(state)
    }
  }

  private epoch(owner: NativeActiveSessionOwner): string {
    let epoch = this.epochs.get(owner)
    if (epoch === undefined) {
      epoch = randomUUID()
      this.epochs.set(owner, epoch)
    }
    return epoch
  }

  private closeExternalForOwner(owner: NativeActiveSessionOwner): Promise<void> {
    const prior = this.ownerDrains.get(owner)
    if (prior !== undefined) return prior
    const drain = this.drainExternalForOwner(owner)
    this.ownerDrains.set(owner, drain)
    return drain
  }

  private async drainExternalForOwner(owner: NativeActiveSessionOwner): Promise<void> {
    const affected = [...this.externalOperations].filter(operation => operation.parent === owner || operation.root === owner)
    for (const operation of affected) operation.controller.abort({ kind: 'native-subagent-owner-released' })
    await Promise.all(affected.map(operation => operation.settled.promise))
    const failure = this.ownerDrainFailures.get(owner)
    if (failure !== undefined) throw new AggregateError([failure.error], 'native-subagent: external child owner drain failed')
  }

  private recordExternalDrainFailure(operation: ExternalOperation, error: unknown): void {
    operation.drainFailures.push(error)
  }

  private async executeExternal(admission: ExternalAdmission, signal: AbortSignal, hooks?: {
    readonly onReady?: (started: { readonly id: NativeExternalSubagentId; readonly remoteId: string }) => void
  }): Promise<NativeExternalSubagentResult> {
    const { request, driver, parent: parentOwner, root: rootOwner, parentEpoch, rootEpoch } = admission
    const routeFields = Object.keys(request.routeOverrides) as NativeExternalSubagentRouteField[]
    const unsupported = routeFields.find(field => !driver.routeFields.includes(field))
    if (unsupported !== undefined) throw new Error(`native-subagent: external driver "${driver.name}" does not support route field "${unsupported}"`)
    for (const field of ['persona', 'toolFilter', 'outputSchema'] as const) {
      if (request[field] !== undefined && !driver.capabilities[field]) {
        throw new Error(`native-subagent: external driver "${driver.name}" does not support "${field}"`)
      }
    }
    if (driver.modelProtocol === 'responses' && request.delegationContext !== undefined
      && request.responsesGeneration === undefined) {
      throw new Error('native-subagent: nested Responses delegation requires its outer operation generation')
    }
    const owners = { parent: parentOwner, root: rootOwner }
    const parentDepth = request.delegationContext?.depth ?? owners.parent.session.header.delegationDepth ?? 0
    if (!Number.isSafeInteger(request.maxDepth) || request.maxDepth < 0 || parentDepth + 1 > request.maxDepth) {
      throw new RangeError('native-subagent: child depth exceeds maxDepth')
    }
    const parentConfig = this.context.require('sessionExecution').configuration(request.agent, request.session)
    const parentCwd = request.delegationContext?.cwd ?? parentConfig.cwd
    const parentMaxSteps = request.delegationContext?.maxSteps ?? parentConfig.maxSteps
    const parentMaxTokens = request.delegationContext === undefined ? parentConfig.maxTokens : request.delegationContext.maxTokens
    if (request.config.cwd !== parentCwd || request.config.maxSteps > parentMaxSteps
      || parentMaxTokens !== undefined && request.config.maxTokens !== undefined
        && request.config.maxTokens > parentMaxTokens
      || request.routeOverrides.provider !== undefined && request.routeOverrides.provider !== request.config.provider
      || request.routeOverrides.model !== undefined && request.routeOverrides.model !== request.config.model
      || request.routeOverrides.reasoningEffort !== undefined
        && request.routeOverrides.reasoningEffort !== request.config.reasoningEffort) {
      throw new Error('native-subagent: external child route, workspace, or budget exceeds its parent authority')
    }
    if (!Number.isSafeInteger(request.config.maxSteps) || request.config.maxSteps < 1
      || request.config.maxTokens !== undefined && (!Number.isSafeInteger(request.config.maxTokens) || request.config.maxTokens < 1)) {
      throw new Error('native-subagent: external child limits must be positive safe integers')
    }
    const maxTokens = request.config.maxTokens
      ?? (request.delegationContext === undefined ? parentConfig.maxTokens : undefined)
    const id = randomUUID() as NativeExternalSubagentId
    this.assertExternalAdmission(admission)
    const modelReady = Promise.withResolvers<void>()
    // Startup or log-flush failure can reject the shared gate before admission awaits it.
    void modelReady.promise.catch(() => {})
    const modelAdmissionSettled = Promise.withResolvers<void>()
    modelAdmissionSettled.resolve()
    const operation: ExternalOperation = { ...owners, controller: new AbortController(),
      settled: Promise.withResolvers<void>(), modelReady, modelReadyState: 'pending', modelAttemptCount: 0,
      modelAttempts: new Map(), toolCallGrants: new WeakMap(), issuedToolCalls: new Set(), unsettledToolCalls: new Set(),
      toolPending: new Set(), toolLane: Promise.resolve(),
      approvalRequests: new Set(), drainFailures: [], modelAdmissionSettled,
      modelAdmissionPending: false, modelAdmissionClosed: false, toolAdmissionClosed: false, turnConcluded: false }
    this.externalOperations.add(operation)
    const effective = AbortSignal.any([signal, this.context.signal, this.cancellation.signal, operation.controller.signal])
    let child: Awaited<ReturnType<NativeExternalSubagentDriver['start']>> | undefined
    let dispose: Promise<ExternalCleanup> | undefined
    const cleanupFailed = Promise.withResolvers<unknown>()
    let started: NativeExternalSubagentStartedEvent | undefined
    let startedPersisted = false
    let outcome: NativeExternalSubagentOutcome | undefined
    let failure: { readonly error: unknown } | undefined
    let cleanupConfirmed = child === undefined
    let cancelInstalled = false
    const disposeChild = (): Promise<ExternalCleanup> => child === undefined ? Promise.resolve({ kind: 'quiescent' as const })
      : dispose ??= Promise.resolve().then(() => child?.dispose()).then(
        () => ({ kind: 'quiescent' as const }),
        (error: unknown) => {
          this.recordExternalDrainFailure(operation, error)
          cleanupFailed.resolve(error)
          return { kind: 'failed', error }
        })
    const cancelChild = (): void => {
      this.abandonExternalToolCallGrants(operation)
      void disposeChild()
    }
    try {
      effective.throwIfAborted()
      const route = Object.freeze({ provider: request.config.provider, model: request.config.model,
        ...request.config.reasoningEffort === undefined ? {} : { reasoningEffort: request.config.reasoningEffort },
        overrides: Object.freeze({ ...request.routeOverrides }) })
      const authority = this.context.require('sessionExecution').delegationAuthority(request.agent, request.session)
      if (authority === undefined) {
        throw new Error('native-subagent: external children require a parent delegation-authority snapshot')
      }
      const inherited = request.delegationContext
      const parentAuthority = inherited === undefined ? authority : {
        ...authority,
        toolNames: Object.freeze(authority.toolNames.filter(name => inherited.toolNames.includes(name))),
        programToolNames: Object.freeze(authority.programToolNames.filter(name => inherited.programToolNames.includes(name))),
        builtinToolNames: Object.freeze(authority.builtinToolNames.filter(name => inherited.builtinToolNames.includes(name))),
      }
      const builtinWriteGrant = parentAuthority.builtinToolNames.includes('write_file')
      const approvalRequester = admission.approvalRequester
      const canRelayApproval = driver.capabilities.approvalRelay === true
        && approvalRequester !== undefined && parentAuthority.approvalRequired && builtinWriteGrant
        && parentAuthority.sandboxPolicy?.mode === 'workspace-write'
      const childAuthority = Object.freeze({ ...parentAuthority,
        builtinToolNames: Object.freeze(parentAuthority.builtinToolNames.filter(name =>
          name === 'read_file' || name === 'write_file' && canRelayApproval)) })
      const approvalIds = new Set<string>()
      const approval: NativeExternalSubagentApprovalRelay | undefined = canRelayApproval
        ? Object.freeze({
          operationId: id,
          request: async (input: unknown) => {
            if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'unavailable'
            const fields = input as Record<string, unknown>
            if (fields.operationId !== id || fields.toolName !== 'write_file'
              || typeof fields.requestId !== 'string' || fields.requestId.length === 0
              || typeof fields.callId !== 'string' || fields.callId.length === 0
              || fields.reason !== undefined && typeof fields.reason !== 'string'
              || !(fields.signal instanceof AbortSignal)) return 'unavailable'
            const approvalRequest: NativeExternalSubagentApprovalRequest = {
              operationId: id, requestId: fields.requestId, toolName: 'write_file', callId: fields.callId,
              ...fields.reason === undefined ? {} : { reason: fields.reason }, signal: fields.signal,
            }
            const approvalSignal = AbortSignal.any([effective, approvalRequest.signal])
            this.assertExternalAdmission(admission)
            approvalSignal.throwIfAborted()
            if (approvalIds.has(approvalRequest.requestId)) {
              return 'unavailable' satisfies NativeExternalSubagentApprovalOutcome
            }
            approvalIds.add(approvalRequest.requestId)
            const work = approvalRequester({ ...approvalRequest, signal: approvalSignal })
            const settled = work.then(() => undefined, () => undefined)
            operation.approvalRequests.add(settled)
            try {
              const outcome = await work
              approvalSignal.throwIfAborted()
              this.assertExternalAdmission(admission)
              return outcome
            } finally {
              operation.approvalRequests.delete(settled)
            }
          },
        })
        : undefined
      const allowsTool = (name: string): boolean => (request.toolFilter?.allow === undefined
        || request.toolFilter.allow.includes(name)) && !request.toolFilter?.deny?.includes(name)
      const allowedBuiltins = parentAuthority.builtinToolNames.filter(name => allowsTool(name)
        && (name !== 'write_file' || parentAuthority.sandboxPolicy?.mode === 'workspace-write'))
      const deniedBuiltins = new Set(parentAuthority.builtinToolNames.filter(name => !allowedBuiltins.includes(name)))
      const toolContext: NativeToolDelegationContext = Object.freeze({
        depth: parentDepth + 1, maxDepth: request.maxDepth, cwd: request.config.cwd,
        provider: route.provider, model: route.model,
        ...route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort },
        maxSteps: request.config.maxSteps,
        ...maxTokens === undefined ? {} : { maxTokens },
        toolNames: Object.freeze(parentAuthority.toolNames.filter(name => allowsTool(name) && !deniedBuiltins.has(name))),
        builtinToolNames: Object.freeze(allowedBuiltins),
        programToolNames: Object.freeze(parentAuthority.programToolNames.filter(allowsTool)),
      })
      const execution = this.context.require('sessionExecution')
      const responsesCapture = driver.modelProtocol === 'responses'
        ? await execution.captureExternalResponses(request.agent, request.session,
          { provider: route.provider, model: route.model }, maxTokens, route.reasoningEffort, effective,
          request.responsesGeneration)
        : undefined
      const responsesTransport = responsesCapture?.transport
      if (responsesTransport !== undefined) operation.responsesTransport = responsesTransport
      const toolOperations = await execution.captureExternalTools(request.agent, request.session, toolContext, effective,
        responsesCapture?.generation)
      operation.toolOperations = toolOperations
      const model = this.externalModelOperations(admission, operation, id, route, effective, request.config.maxSteps, toolOperations)
      const externalRequest: NativeExternalSubagentRequest = Object.freeze({
        id, parentSessionId: owners.parent.session.id, rootSessionId: owners.root.session.id, parentEpoch, rootEpoch,
        parentDepth, maxDepth: request.maxDepth,
        limits: Object.freeze({ maxSteps: request.config.maxSteps,
          ...maxTokens === undefined ? {} : { maxTokens } }),
        authority: childAuthority,
        label: request.label, cwd: request.config.cwd, prompt: Object.freeze(structuredClone(request.prompt)), route,
        model,
        ...responsesTransport === undefined ? {} : { responses: responsesTransport },
        ...approval === undefined ? {} : { approval },
        ...request.persona === undefined ? {} : { persona: request.persona },
        ...request.toolFilter === undefined ? {} : { toolFilter: structuredClone(request.toolFilter) },
        ...request.outputSchema === undefined ? {} : { outputSchema: structuredClone(request.outputSchema) },
      })
      child = await driver.start(externalRequest, effective)
      effective.throwIfAborted()
      if (child.remoteId.length === 0) throw new Error('native-subagent: external driver returned an empty remote identity')
      effective.addEventListener('abort', cancelChild, { once: true })
      cancelInstalled = true
      if (effective.aborted) cancelChild()
      this.assertExternalAdmission(admission)
      started = { version: 0, id, provider: driver.name, remoteId: child.remoteId, label: request.label,
        parentSessionId: owners.parent.session.id, parentEpoch, rootSessionId: owners.root.session.id, rootEpoch,
        startedAt: Date.now() }
      try {
        owners.parent.append('subagent/external-start', started)
        await owners.parent.flush()
      } catch (error: unknown) {
        this.recordExternalDrainFailure(operation, error)
        this.failExternalOperation(operation, error instanceof Error ? error : new Error(String(error)))
        throw error
      }
      startedPersisted = true
      this.settleExternalModelGate(operation)
      this.publishExternalStarted({ parentAgent: owners.parent.agent, parentSession: owners.parent.session, event: started })
      hooks?.onReady?.({ id, remoteId: child.remoteId })
      const terminal = child.result.then(
        result => ({ kind: 'result' as const, result }),
        (error: unknown) => ({ kind: 'failure' as const, error }))
      const cleanupFailure = cleanupFailed.promise.then((error: unknown) => ({ kind: 'cleanup-failure' as const, error }))
      const settled = await Promise.race([terminal, cleanupFailure])
      if (settled.kind === 'result') outcome = acceptExternalOutcome(settled.result)
      else if (settled.kind === 'failure') failure = { error: settled.error }
    } catch (error: unknown) {
      failure = { error }
      if (!startedPersisted) this.settleExternalModelGate(operation,
        error instanceof Error ? error : new Error(String(error)))
    }
    operation.modelAdmissionClosed = true
    operation.toolAdmissionClosed = true
    if (cancelInstalled) effective.removeEventListener('abort', cancelChild)
    if (child !== undefined) {
      const cleanup = await disposeChild()
      if (cleanup.kind === 'quiescent') cleanupConfirmed = true
      else {
        cleanupConfirmed = false
        failure = failure === undefined || failure.error === cleanup.error ? { error: cleanup.error } : {
          error: new AggregateError([failure.error, cleanup.error], 'native-subagent: external result and range cleanup failed') }
      }
    }
    if (operation.modelAdmissionPending) await operation.modelAdmissionSettled.promise
    if (outcome?.stopReason === 'completed' && operation.issuedToolCalls.size > 0) {
      const error = new Error('native-subagent: external product completed with recorded tool calls that it did not execute')
      this.failExternalOperation(operation, error)
      failure = failure === undefined ? { error } : {
        error: new AggregateError([failure.error, error], 'native-subagent: external result omitted recorded tool calls') }
    }
    this.abandonExternalToolCallGrants(operation)
    const normalCompletion = outcome?.stopReason === 'completed' && failure === undefined
      && operation.fatalError === undefined && !effective.aborted
    if (normalCompletion) await Promise.all([...operation.toolPending])
    if (operation.toolOperations !== undefined) {
      try {
        await operation.toolOperations.dispose()
      } catch (error: unknown) {
        this.recordExternalDrainFailure(operation, error)
        cleanupConfirmed = false
        failure = failure === undefined ? { error } : {
          error: new AggregateError([failure.error, error], 'native-subagent: external tool capture cleanup failed') }
      }
    }
    await Promise.allSettled([...operation.approvalRequests])
    await Promise.all([...operation.toolPending])
    await Promise.all([...operation.modelAttempts.values()].map(attempt => attempt.settled.promise))
    if (operation.responsesTransport !== undefined) {
      try { await operation.responsesTransport.close() }
      catch (error: unknown) {
        this.recordExternalDrainFailure(operation, error)
        cleanupConfirmed = false
        failure = failure === undefined ? { error } : {
          error: new AggregateError([failure.error, error], 'native-subagent: captured Responses transport cleanup failed') }
      }
    }
    if (operation.fatalError !== undefined && failure?.error !== operation.fatalError) {
      failure = failure === undefined ? { error: operation.fatalError } : {
        error: new AggregateError([failure.error, operation.fatalError], 'native-subagent: external fatal operation failure and cleanup failed') }
    }
    try {
      if (startedPersisted && started !== undefined && child !== undefined && cleanupConfirmed) {
        const event: NativeExternalSubagentFinishedEvent = { version: 0, id, provider: driver.name, remoteId: child.remoteId,
          stopReason: operation.fatalError !== undefined ? 'error' : outcome?.stopReason ?? (effective.aborted ? 'aborted' : 'error'),
          finishedAt: Date.now() }
        try {
          owners.parent.append('subagent/external-end', event)
          await owners.parent.flush()
          this.publishExternalFinished({ parentAgent: owners.parent.agent, parentSession: owners.parent.session, event,
            ...outcome === undefined || operation.fatalError !== undefined ? {} : {
              result: { id, provider: driver.name, remoteId: child.remoteId, ...outcome } } })
        } catch (error: unknown) {
          this.recordExternalDrainFailure(operation, error)
          failure = failure === undefined ? { error } : {
            error: new AggregateError([failure.error, error], 'native-subagent: external result and parent persistence failed') }
        }
      }
    } finally {
      if (operation.drainFailures.length > 0) {
        const failure = { error: operation.drainFailures.length === 1 ? operation.drainFailures[0]
          : new AggregateError(operation.drainFailures, 'native-subagent: external cleanup and persistence failed') }
        this.externalDrainFailure ??= failure
        for (const owner of new Set([operation.parent, operation.root])) {
          this.ownerDrainFailures.set(owner, this.ownerDrainFailures.get(owner) ?? failure)
        }
      }
      this.externalOperations.delete(operation)
      operation.settled.resolve()
    }
    if (failure !== undefined) throw failure.error
    if (outcome === undefined || child === undefined) throw new Error('native-subagent: external child settled without a result')
    return { id, provider: driver.name, remoteId: child.remoteId, ...outcome }
  }

  private track<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
    this.pending.set(task, signal)
    const settled = (): void => { this.pending.delete(task) }
    void task.then(settled, settled)
    return task
  }

  private publishFinished(finished: NativeSubagentFinished): void {
    const reportFailure = (error: unknown): void => {
      console.warn('native-subagent: finished observer failed', error)
    }
    for (const listener of this.finished) {
      try {
        const result = listener(finished)
        if (result !== undefined) void result.catch(reportFailure)
      }
      catch (error: unknown) { reportFailure(error) }
    }
  }

  private publishExternalStarted(started: NativeExternalSubagentStarted): void {
    const reportFailure = (error: unknown): void => { console.warn('native-subagent: external-start observer failed', error) }
    for (const listener of this.externalStarted) {
      try {
        const result = listener(started)
        if (result !== undefined) void result.catch(reportFailure)
      } catch (error: unknown) { reportFailure(error) }
    }
  }

  private publishExternalFinished(finished: NativeExternalSubagentFinished): void {
    const reportFailure = (error: unknown): void => { console.warn('native-subagent: external-finish observer failed', error) }
    for (const listener of this.externalFinished) {
      try {
        const result = listener(finished)
        if (result !== undefined) void result.catch(reportFailure)
      } catch (error: unknown) { reportFailure(error) }
    }
  }

  /** Close new starts, cancel accepted execution and await its owned cleanup.
   * @returns settlement after every accepted run releases its resources; cleanup failures reject.
   */
  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.closing = true
    this.cancellation.abort(new Error('native-subagent: Provider is closing'))
    const pending = [...this.pending]
    this.disposal = this.finishDispose(pending)
    return this.disposal
  }

  private async finishDispose(pending: readonly (readonly [Promise<unknown>, AbortSignal])[]): Promise<void> {
    const results = await Promise.allSettled([...pending.map(([task]) => task), this.continuations.dispose(), this.removeDetached()])
    this.externalStarted.clear()
    this.externalFinished.clear()
    this.finished.clear()
    const errors = results.flatMap((result, index) => {
      if (result.status !== 'rejected') return []
      const run = pending[index]
      if (run !== undefined && (this.externalDriver !== undefined || isCancellation(result.reason, run[1].reason))) return []
      return [result.reason as unknown]
    })
    const contains = (value: unknown, target: unknown): boolean => value === target
      || value instanceof AggregateError && value.errors.some(nested => contains(nested, target))
    const failure = this.externalDrainFailure
    if (failure !== undefined && !errors.some(error => contains(error, failure.error))) {
      errors.push(failure.error)
    }
    if (errors.length > 0) throw new AggregateError(errors, 'native-subagent: accepted run cleanup failed')
  }

  /**
   * Parent events through the last completed turn. The open turn is excluded.
   * An empty result starts the child the same way as spawn.
   */
  private async completedTurnPrefix(agent: NativeAgent, session: Session, signal: AbortSignal): Promise<readonly SessionEvent[]> {
    const owner = this.context.require('activeSessions').owner(agent, session)
    if (owner === undefined) throw new Error('native-subagent: fork requires the active parent Session')
    const events = await owner.readEvents({ signal })
    const lastEnd = events.findLast(event => event.type === 'turn/end')
    if (lastEnd === undefined) return []
    return events.slice(0, lastEnd.seq + 1)
  }

  private prepare(request: NativeSubagentRequest, setup: NativeDelegationSetup): NativeStructuredAttachment | undefined {
    const { agent, own } = setup
    const prompt = this.context.require('promptSections')
    own(prompt.register({ name: 'subagent:delegation', order: 100, text: () => SUBAGENT_DELEGATION_CONTEXT }, agent.scope))
    if (request.toolFilter !== undefined) {
      const tools = this.context.optional('tools')
      if (tools === undefined) throw new Error('native-subagent: toolFilter requires tools')
      own(tools.restrict(request.toolFilter, agent.scope))
    }
    const persona = request.persona
    if (persona !== undefined) {
      own(prompt.register({ name: 'deployment:persona-prefix', order: 0, text: () => persona }, agent.scope))
    }
    const schema = request.outputSchema
    if (schema === undefined) return undefined
    const tools = this.context.optional('tools')
    if (tools === undefined) throw new Error('native-subagent: outputSchema requires tools')
    return attachNativeStructuredOutput(setup, tools, prompt, schema)
  }

  private async execute(request: NativeSubagentRequest, signal: AbortSignal, background?: {
    readonly id: SessionId
    readonly onReady?: () => void
    readonly isPublished?: () => boolean
    readonly publishOutput?: (text: string) => void
    readonly agentLifetime?: boolean
  }): Promise<NativeSubagentResult> {
    const fleet = this.fleetPolicy
    if (fleet === undefined) return this.executeLocal(request, signal, background)
    const id = background?.id ?? request.id ?? SessionId(randomUUID())
    const release = await fleet.reserve(request.session.header, id, false, signal)
    const cancellation = new AbortController()
    const effective = AbortSignal.any([signal, cancellation.signal])
    const task = this.executeLocal({ ...request, id }, effective, background)
    this.fleetRuns.set(id, async () => {
      cancellation.abort({ kind: 'subagent-archived' })
      try { await task } catch (error: unknown) {
        if (!isCancellation(error, cancellation.signal.reason)) throw error
      }
    })
    try { return await task } finally {
      this.fleetRuns.delete(id)
      release(false)
    }
  }

  private async executeLocal(request: NativeSubagentRequest, signal: AbortSignal, background?: {
    readonly id: SessionId
    readonly onReady?: () => void
    readonly isPublished?: () => boolean
    readonly publishOutput?: (text: string) => void
    readonly agentLifetime?: boolean
  }): Promise<NativeSubagentResult> {
    const authority = this.context.require('sessionExecution').delegationAuthority(request.agent, request.session)
    const delegatedPolicy = captureDelegatedPolicy(request.session, authority?.approvalRequired === true)
    const id = background?.id ?? request.id ?? SessionId(randomUUID())
    const output = new AssistantOutputFold()
    let end: TurnEndReason | undefined
    const descriptor = snapshotSubagentDescriptor({ mode: 'one-shot', provider: this.providerName, label: request.label })
    let structured: NativeStructuredAttachment | undefined
    try {
      const seed = request.inheritCompletedTurns === true
        ? await this.completedTurnPrefix(request.agent, request.session, signal) : undefined
      await this.context.require('sessionExecution').delegate(request.agent, request.session, {
        id, config: request.config, maxDepth: request.maxDepth,
        ...seed === undefined || seed.length === 0 ? {} : { seed },
        ...request.delegationContext === undefined ? {} : { delegationContext: request.delegationContext },
        ...background?.agentLifetime === true ? { lifetime: 'agent' as const } : {},
        ...background?.onReady === undefined ? {} : { onReady: background.onReady },
        ...background?.publishOutput === undefined ? {} : { onChunk: (chunk: StreamChunk) => {
          if (chunk.type === 'text-delta') background.publishOutput?.(chunk.text)
        } },
        message: createUserMessage({ source: { kind: 'user' }, content: [...request.prompt] }),
        prepare: (setup) => { structured = this.prepare(request, setup) },
        initialize: (append) => {
          append('subagent/descriptor', descriptor)
          appendDelegatedPolicy(append, delegatedPolicy)
        },
        onEvent: (event) => {
          output.push(event)
          if (event.type === 'turn/end') end = event.data.reason
        },
      }, signal)
    } catch (error: unknown) {
      // Node cancellation adapters retain the original signal reason as AbortError.cause.
      const cancelled = background?.isPublished?.() === true && signal.aborted && end?.kind === 'aborted'
        && (error === signal.reason || error instanceof Error && error.name === 'AbortError' && error.cause === signal.reason)
      const failed = !cancelled && (signal.aborted || error instanceof AggregateError || end?.kind !== 'error')
      if (failed && end !== undefined) {
        this.publishFinished({ parentAgent: request.agent, parentSession: request.session,
          result: { id, provider: this.providerName, output: error instanceof AggregateError ? [] : output.collect() ?? [],
            stopReason: error instanceof AggregateError ? 'error' : stopReason(end) } })
      }
      if (failed) throw error
    }
    const captured = structured?.captured()
    const terminal = stopReason(end)
    const result: NativeSubagentResult = { id, provider: this.providerName, output: output.collect() ?? [],
      ...captured === undefined ? {} : { structured: captured.value },
      stopReason: request.outputSchema !== undefined && terminal === 'completed' && captured === undefined ? 'error' : terminal }
    this.publishFinished({ parentAgent: request.agent, parentSession: request.session, result })
    return result
  }

}

function isCancellation(error: unknown, reason: unknown): boolean {
  return error === reason || error instanceof Error && error.name === 'AbortError' && error.cause === reason
}

/** Native in-process spawn Provider; deployment selects its advertised name. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-native-subagent', targets: ['host'],
  requires: ['sessionExecution', 'activeSessions', 'promptSections'], optional: ['tools', 'jobs', 'externalSubagentDriver'], provides: ['subagents'],
  resolve(input) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('native-subagent: configuration must be an object')
    const fields = input as Record<string, unknown>
    if (Object.keys(fields).some(key => key !== 'providerName') || typeof fields.providerName !== 'string' || fields.providerName.length === 0) {
      throw new Error('native-subagent: providerName must be a nonempty string and the only configuration field')
    }
    const providerName = fields.providerName
    return (context) => {
      const provider = new NativeSpawnSubagents(context, providerName)
      context.own(() => provider.dispose())
      context.provide('subagents', provider)
    }
  },
}
