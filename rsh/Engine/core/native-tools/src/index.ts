/** Reversible native tool contributions consumed by a selected application. */
import { HarnessError, type ContentBlock, type ToolCallId, type ToolSchema, type UserMessage } from '@redspark/rsh-llm/native'
import type { StoredImageAttachment } from '@redspark/rsh-attachment/native'
import { assertNever, deepFreeze, snapshotJsonValue, type JsonValue } from '@redspark/rsh-util-values'
import { type NativeAgent, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeContributions, type NativeScope } from '@redspark/rsh-native-runtime'
import type {
  Session, SessionEvent, SessionEventMap, SessionEventType, SurfaceEventType, SurfaceIntent,
} from '@redspark/rsh-session/native'
import { assertSupportedJsonSchema, type JsonSchemaNode, ToolArgsError, validateJsonSchemaValue } from './json-schema.ts'
import type { ToolSdkSchema } from './ts-types.ts'
import type { NativeToolDelegationContext, NativeToolRestriction } from './types.ts'
import {
  registerAsyncPolicy, processAsyncWaterfall, processExecutionChain, processInterceptionChain,
  type AsyncPolicyRegistration,
} from './result-processing.ts'
import { admittedArguments, replacesArguments, type NativeToolPostDecision, type NativeToolPostInterceptor,
  type NativeToolPreCall, type NativeToolPreCallInput, type NativeToolPreDecision,
  type NativeToolPreInterceptor } from './tool-interception.ts'
export { createNativePtcDispatch, type NativePtcDispatch } from './ptc-dispatch.ts'

/** Model transport selection; program bindings retain the same scoped business capabilities. */
export type NativeToolMode = 'native' | 'ptc' | 'both'

/** Exact asynchronous disposer returned by one tool registration. */
export type NativeToolRegistration = () => Promise<void>

/** Captured Registry entries for one model catalog or program binding set. */
export interface NativeToolExecutionSnapshot {
  /** Schemas captured from the exact visible registrations admitted to this operation. */
  readonly schemas: readonly ToolSchema[]
  /** Canonical input/output schemas captured for PTC bindings; absent for model-only snapshots. */
  readonly programSchemas?: readonly ToolSdkSchema[]
  /**
   * Return whether this exact registered contribution belongs to the captured catalog.
   * @param registration - disposer returned by the contribution.
   * @returns whether the registration identity was captured.
   */
  includesRegistration(registration: NativeToolRegistration): boolean
  /**
   * Refuse a captured shell that cannot use the declared roots for foreground execution.
   * @param session - exact Session admitted by the one-shot application.
   * @param roots - additional directories granted for this invocation.
   */
  assertOneShotShells(session: Session, roots: readonly string[]): void
  /** Cancellation for this snapshot; callers combine it with their operation signal. */
  readonly signal: AbortSignal
  /** @param call - invocation with its original Agent, Session, and parsed arguments. @returns exact admitted preparation. */
  prepare(call: NativeToolExecution): Promise<NativePreparedToolInvocation>
  /** @param call - pending invocation. @returns overlap only when the captured registration permits it. */
  executionMode(call: Pick<NativeToolExecution, 'agent' | 'name' | 'arguments'>): 'parallel' | 'exclusive'
  /** @param call - invocation with its original Agent, Session, and parsed arguments. @returns the admitted call and result. */
  execute(call: NativeToolExecution): Promise<{ readonly call: NativeToolExecution; readonly result: NativeToolResult }>
  /** Close admission, cancel accepted executions and wait for their body pipelines to settle. */
  dispose(): Promise<void>
}

/** One model-requested tool invocation with its Session and cancellation. */
export interface NativeToolExecution {
  /** Exact live Agent that owns this invocation's scope and initiator attribution. */
  readonly agent: NativeAgent
  readonly callId: ToolCallId
  readonly name: string
  readonly arguments: unknown
  readonly session: Session
  readonly signal: AbortSignal
  /** Open turn the invocation belongs to; absent for calls outside a recorded turn. */
  readonly turn?: number
  /** Exact enclosing admitted invocation for a nested program call. */
  readonly parent?: NativeToolExecution
  /** Exact external-child route and resource ceilings inherited by nested delegation. */
  readonly delegationContext?: NativeToolDelegationContext
  /** Exact program/business registrations captured for this external operation's PTC bindings. */
  readonly programSnapshot?: NativeToolExecutionSnapshot
  /** Unbound application approval authority; the registry binds it to each admitted invocation. */
  readonly approvalAuthority?: NativeToolApprovalAuthority
  /**
   * Apply the application's per-invocation requirement before the registered body can execute.
   * @param call - exact prepared call and its merged cancellation signal.
   * @throws when this invocation cannot proceed.
   */
  readonly beforeBody?: (call: NativeToolExecution) => Promise<void>
  /** Append and persist a tool-owned Session event before returning a model-visible result. */
  readonly appendEvent: <T extends SessionEventType>(
    type: T, data: SessionEventMap[T], ...opts: T extends SurfaceEventType ? [opts: SurfaceIntent<T>] : []
  ) => Promise<SessionEvent<T>>
  /** Ask the consuming application's selected policy before a protected tool executes. */
  readonly authorize?: (approval: NativeToolApproval, signal: AbortSignal) => Promise<NativeToolAuthorization>
  /** Obtain the audited decision for a one-call escalation without a second generic approval. */
  readonly requestApproval?: (approval: NativeToolApproval, signal: AbortSignal) => Promise<NativeToolApprovalOutcome>
}

/** Invocation facts supplied by the registry to the application's approval authority. */
export interface NativeToolApprovalRequest {
  readonly agent: NativeAgent
  readonly session: Session
  readonly callId: ToolCallId
  readonly toolName: string
  readonly reason?: string
  /** Require the Program's exact live owner channel instead of generic answerers. */
  readonly authority?: 'session-owner'
  /** Frozen validated parameters and complete tool-owned context, only for ordinary root authorization. */
  readonly sessionGrant?: {
    readonly parameters: JsonValue
    readonly context: NativeToolApprovalContext
  }
  readonly signal: AbortSignal
}

/** Application-owned approval policy and durable request/decision recording. */
export interface NativeToolApprovalAuthority {
  /**
   * Obtain a one-call decision for the exact admitted invocation.
   * @param request - invocation attribution, reason and merged cancellation.
   * @returns the audited decision before protected execution.
   */
  request(request: NativeToolApprovalRequest): Promise<NativeToolApprovalOutcome>
  /**
   * Require approval before an ordinary protected invocation.
   * @param request - invocation attribution, reason and merged cancellation.
   * @returns any required filesystem publication scope; rejects when execution is forbidden.
   */
  authorize(request: NativeToolApprovalRequest): Promise<NativeToolAuthorization>
}

/** Ordinary authorization, optionally limited to descriptor-bound publication under a canonical root. */
export type NativeToolAuthorization = void | { readonly publicationRoot: string }

/** Closed answer returned to a tool that handles its own approval outcome. */
export type NativeToolApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** Complete resolved facts supplied by an operation owner; no borrowed paths or reason text. */
export interface NativeToolApprovalContext {
  /** Native filesystem mutation whose exact resolved destination the tool will use. */
  readonly kind?: 'filesystem-mutation'
  /** Stable filesystem target identity of the effective execution cwd. */
  readonly cwdKey: string
  /** Stable identity of the exact resolved target used for execution. */
  readonly targetKey: string
  /** Backend display path of that target before symlink resolution, when supplied by a filesystem mutation. */
  readonly displayPath?: string
}

/** Optional pre-execution approval requested by one tool contribution. */
export interface NativeToolApproval {
  /** Human-readable explanation for the answerer and durable audit. */
  readonly reason?: string
  /** Select one-call approval from the exact live owner; omit for ordinary approval. */
  readonly authority?: 'session-owner'
  /** Omit unless the tool can reuse the same resolved target and supply complete execution facts. */
  readonly sessionContext?: NativeToolApprovalContext
}

/** Model-visible outcome to append once to the authoritative Session. */
export interface NativeToolResult {
  readonly content: readonly ContentBlock[]
  readonly isError: boolean
  /** Tool-owned JSON presentation facts persisted with the result, outside model content. */
  readonly meta?: JsonValue
  readonly error?: { readonly name: string; readonly code: string }
  /** Detached, validated JSON for program calls; absent for presentation-only contributions. */
  readonly value?: JsonValue
  /** Sourced inputs appended after this tool result and before the next model request, including on failure. */
  readonly additionalContexts?: readonly UserMessage[]
  /** A successful result may finish the turn after the current model batch settles. */
  readonly concludesTurn?: true
}

/** One wire-parsed product tool call admitted from a recorded external model response. */
export interface NativeExternalToolCall {
  readonly callId: ToolCallId
  readonly name: string
  readonly arguments: JsonValue
}

/** Result whose acceptance is deferred until its external-operation event is durable. */
export interface NativeExternalToolInvocation {
  readonly result: NativeToolResult
  /** @returns settlement contexts and turn conclusion after the Engine records this exact result. */
  acceptRecordedResult(): Promise<{ readonly settlementContexts: readonly UserMessage[]; readonly concludesTurn: boolean }>
  /**
   * Read verified bytes referenced by this result and its accepted settlement contexts.
   * @returns each referenced image once, in first-occurrence order.
   * @throws before this invocation's result is accepted or after its captured owner closes.
   */
  readAcceptedImages(): Promise<readonly StoredImageAttachment[]>
}

export type { StoredImageAttachment } from '@redspark/rsh-attachment/native'

/** Captured Engine tool authority for one external operation. */
export interface NativeExternalToolOperations {
  /** Schemas from the exact filtered tool registrations admitted to this operation. */
  readonly schemas: readonly ToolSchema[]
  /** Canonical program-only bindings from the same exact filtered Registry registrations. */
  readonly programSchemas: readonly ToolSdkSchema[]
  /** Prompt sections rendered against this operation's captured direct and program catalogs. */
  readonly promptText: string
  /** @param call - one wire-parsed model call. @param signal - external operation cancellation. @returns its unaccepted result. */
  execute(call: NativeExternalToolCall, signal: AbortSignal): Promise<NativeExternalToolInvocation>
  /** Close admission, cancel active calls, and await their body pipelines and cleanup.
   * The Engine broker owns durable result acceptance and settlement.
   */
  dispose(): Promise<void>
}

/** A tool whose canonical JSON result is validated before presentation or program consumption. */
export interface NativeValueToolContribution {
  readonly schema: ToolSchema
  readonly approval?: NativeToolApproval
  /** Resolve the additional roots enforced by this contribution's foreground shell. */
  readonly oneShotShellRoots?: (session: Session) => readonly string[] | undefined
  /** Optional body overlap policy; undeclared contributions execute exclusively. */
  readonly isConcurrencySafe?: NativeToolConcurrencyClassifier
  /** Await tool-owned decoration after result policies and before Session persistence. */
  readonly finalizeResult?: NativeToolResultFinalizer
  /** Cooperative body budget in milliseconds, enforced only by an installed execution policy. */
  readonly timeoutMs?: number
  readonly output: {
    readonly schema: JsonSchemaNode
    /**
     * Render the frozen canonical value without supplying a second canonical result.
     * @param call - admitted invocation whose operation has completed.
     * @param value - detached JSON validated against the captured output schema.
     * @returns the model-visible presentation recorded by the application.
     */
    readonly render: (call: NativeToolExecution, value: JsonValue) => Omit<NativeToolResult, 'value'>
  }
  /**
   * Execute the operation; output validation belongs to the registry.
   * @param call - admitted invocation with merged cancellation and application callbacks.
   * @returns the candidate JSON result to validate before rendering or program consumption.
   */
  execute(call: NativeToolExecution): Promise<unknown>
}

/** Composite operation retaining canonical JSON separately from its model-context effects. */
export interface NativeProjectedToolOutcome {
  /** Candidate canonical JSON validated against the contribution's captured output schema. */
  readonly value: unknown
  /** Sourced messages kept outside canonical JSON and retained on rendered failure. */
  readonly additionalContexts?: readonly UserMessage[]
  /** Applied only when the rendered result succeeds. */
  readonly concludesTurn?: true
}

/** Value contribution whose execution also produces sourced contexts or a successful turn conclusion. */
export interface NativeProjectedToolContribution extends Omit<NativeValueToolContribution, 'execute'> {
  /** @param call - admitted invocation. @returns canonical value and its separately owned model-context effects. */
  execute(call: NativeToolExecution): Promise<NativeProjectedToolOutcome>
}

/** Tool schema and execution supplied by one installation. */
export interface NativeToolContribution {
  readonly schema: ToolSchema
  /** Resolve the additional roots enforced by this contribution's foreground shell. */
  readonly oneShotShellRoots?: NativeValueToolContribution['oneShotShellRoots']
  /** Optional body overlap policy; undeclared contributions execute exclusively. */
  readonly isConcurrencySafe?: NativeToolConcurrencyClassifier
  /** Require the consuming application to authorize this exact invocation before execute(). */
  readonly approval?: NativeToolApproval
  /** Await tool-owned decoration after result policies and before Session persistence. */
  readonly finalizeResult?: NativeToolResultFinalizer
  /** Cooperative body budget in milliseconds, enforced only by an installed execution policy. */
  readonly timeoutMs?: number
  execute(call: NativeToolExecution): Promise<NativeToolResult>
}

/**
 * Classify body overlap after captured parameter validation.
 * @param args - detached, frozen JSON arguments visible to this tool's executing Agent.
 * @returns true when this operation may overlap other parallel operations; false requires exclusive execution.
 */
export type NativeToolConcurrencyClassifier = (args: unknown) => boolean

/**
 * Synchronous policy over an admitted invocation; guards cannot override another guard's denial.
 * @param call - fixed invocation identity and frozen JSON arguments.
 * @returns a denial reason, or undefined when this guard does not deny execution.
 */
export type NativeToolGuard = (call: Readonly<NativeToolExecution>) => string | undefined

/**
 * Observe a final tool result after its Session owner has persisted it.
 * @param call - exact admitted execution; nested calls retain their enclosing execution identity.
 * @param result - detached immutable outcome; observers cannot replace the accepted result.
 * @returns completion of any follow-up writes through the owning execution.
 */
export type NativeToolResultObserver = (call: NativeToolExecution, result: Readonly<NativeToolResult>) => void | Promise<void>

/**
 * Transform a completed result before its Session owner records it.
 * @param call - admitted invocation with cancellation of every captured policy.
 * @param original - immutable operation result before any policy transforms it.
 * @param next - delegate exactly once to the remaining policies.
 * @returns the selected result after downstream processing settles.
 */
export type NativeToolResultPolicy = (
  call: NativeToolExecution, original: Readonly<NativeToolResult>, next: () => Promise<NativeToolResult>,
) => Promise<NativeToolResult>

/**
 * Decorate the policy-selected result while its tool registration still owns the invocation.
 * @param call - admitted invocation; cancellation prevents new decoration.
 * @param original - operation result with its original canonical value and content identities.
 * @param selected - result returned by the complete policy chain.
 * @returns the final result to validate and return to the Session owner.
 */
export type NativeToolResultFinalizer = (
  call: NativeToolExecution, original: Readonly<NativeToolResult>, selected: NativeToolResult,
) => Promise<NativeToolResult>

/** Registered facts about the dispatched contribution that execution policies may enforce. */
export interface NativeToolDeclaration {
  /** Positive cooperative body budget declared by the contribution; absent declares none. */
  readonly timeoutMs?: number
}

/**
 * Surround one admitted body dispatch, for example to enforce its declared timeout.
 * @param call - admitted invocation; its signal already carries registry, policy and caller cancellation.
 * @param tool - immutable declaration of the dispatched contribution.
 * @param next - delegate exactly once; the supplied signal is fused with `call.signal`, so it can only add cancellation.
 * @returns the body outcome, or a replacement result selected after `next` settles; the registry still awaits `next`.
 */
export type NativeToolExecutionPolicy = (
  call: NativeToolExecution, tool: NativeToolDeclaration, next: (signal: AbortSignal) => Promise<NativeToolResult>,
) => Promise<NativeToolResult>

/** Final model-visible outcome of one tool call after its Session owner recorded it. */
export interface NativeToolSettlement {
  readonly agent: NativeAgent
  readonly session: Session
  readonly callId: ToolCallId
  readonly name: string
  /** Parsed JSON arguments, or the raw argument text when the model sent invalid JSON. */
  readonly arguments: unknown
  /** Recorded outcome, including denials, failures and application built-ins. */
  readonly result: Readonly<NativeToolResult>
}

/**
 * Derive sourced model context from a recorded tool outcome, including failures and denials.
 * @param settlement - detached immutable facts of the recorded call.
 * @returns user messages placed before the result's own additional contexts; empty when nothing applies.
 */
export type NativeToolSettlementPolicy = (settlement: NativeToolSettlement) => readonly UserMessage[]

/** Log-only projection of one nested dispatch; program results remain unchanged. */
export interface NativePtcDispatchLog {
  readonly content: readonly ContentBlock[]
  readonly isError: boolean
}

/**
 * Project nested result text before the parent Session persists its dispatch event.
 * @param call - exact nested invocation; its execution signal may already be aborted by normal program close.
 * @param original - completed program result, preserved for bindings and result observers.
 * @param next - delegate exactly once to remaining log policies.
 * @param signal - log-policy and registry cancellation, independent of program-end cancellation.
 * @returns only the content and error status to record in the dispatch log.
 */
export type NativePtcDispatchLogPolicy = (
  call: NativeToolExecution, original: Readonly<NativeToolResult>, next: () => Promise<NativePtcDispatchLog>, signal: AbortSignal,
) => Promise<NativePtcDispatchLog>

export type { NativeToolDelegationContext, NativeToolRestriction } from './types.ts'
export type { ToolSdkSchema } from './ts-types.ts'
export type {
  NativeToolPostCall, NativeToolPostDecision, NativeToolPostInterceptor,
  NativeToolPreCall, NativeToolPreCallInput, NativeToolPreDecision, NativeToolPreInterceptor,
} from './tool-interception.ts'

/**
 * Name the model-visible reason a closed approval outcome denies a call.
 * @param name - tool name the refusal is about.
 * @param outcome - decision returned by the application's approval authority.
 * @returns the failure to record, or undefined when the call may run.
 */
function approvalRefusal(name: string, outcome: NativeToolApprovalOutcome): HarnessError | undefined {
  switch (outcome) {
    case 'allowed-once': return undefined
    case 'rejected': return new HarnessError(`the user rejected tool "${name}"`, 'TOOL_INTERCEPTED')
    case 'cancelled': return new HarnessError(`approval for tool "${name}" was cancelled`, 'TOOL_INTERCEPTED')
    case 'unavailable': return new HarnessError(
      `tool "${name}" requires approval, but no approval channel is available`, 'TOOL_DENIED')
    default: return assertNever(outcome, 'NativeToolApprovalOutcome')
  }
}

interface CompiledToolRestriction {
  readonly allow?: ReadonlySet<string>
  readonly deny?: ReadonlySet<string>
}

/** One prepared invocation retaining its selected contribution until dispatch or cancellation. */
export interface NativePreparedToolInvocation {
  /** Exact frozen invocation admitted by the Registry. */
  readonly call: NativeToolExecution
  /** @returns the contribution result; rejects cancellation or a second dispatch. */
  execute(): Promise<NativeToolResult>
  /** Release an invocation that will not be dispatched; repeated abandonment has no effect. */
  abandon(): void
}

interface ToolRegistration {
  readonly tool: NativeToolContribution
  readonly declaration: NativeToolDeclaration
  readonly schema: ToolSchema
  readonly outputSchema?: JsonSchemaNode
  readonly isConcurrencySafe?: NativeToolConcurrencyClassifier
  readonly validate: (args: unknown) => void
  readonly controller: AbortController
  readonly pending: Set<Promise<void>>
  readonly dispose: () => Promise<void>
}

type ResultPolicyRegistration = AsyncPolicyRegistration<NativeToolResultPolicy>
type ExecutionPolicyRegistration = AsyncPolicyRegistration<NativeToolExecutionPolicy>

/** Node schedules longer delays as one millisecond, so a larger declared budget cannot be enforced. */
const MAX_TOOL_TIMEOUT_MS = 2_147_483_647
type PtcLogPolicyRegistration = AsyncPolicyRegistration<NativePtcDispatchLogPolicy>

/** A registry whose disposer cancels and drains only the contribution it installed. */
export class NativeToolRegistry {
  private readonly tools: NativeContributions<ToolRegistration>
  private readonly guards: NativeContributions<NativeToolGuard>
  private readonly restrictions: NativeContributions<CompiledToolRestriction>
  private readonly presentations: NativeContributions<NativeToolMode>
  private readonly resultObservers: NativeContributions<NativeToolResultObserver>
  private readonly resultPolicies: NativeContributions<ResultPolicyRegistration>
  private readonly preInterceptors: NativeContributions<AsyncPolicyRegistration<NativeToolPreInterceptor>>
  private readonly postInterceptors: NativeContributions<AsyncPolicyRegistration<NativeToolPostInterceptor>>
  private readonly preInterceptorRegistrations = new Set<AsyncPolicyRegistration<NativeToolPreInterceptor>>()
  private readonly postInterceptorRegistrations = new Set<AsyncPolicyRegistration<NativeToolPostInterceptor>>()
  private preInterceptorSequence = 0
  private postInterceptorSequence = 0
  private readonly executionPolicies: NativeContributions<ExecutionPolicyRegistration>
  private readonly executionPolicyRegistrations = new Set<ExecutionPolicyRegistration>()
  private executionPolicySequence = 0
  private readonly settlementPolicies: NativeContributions<NativeToolSettlementPolicy>
  private settlementPolicySequence = 0
  private readonly ptcLogPolicies: NativeContributions<PtcLogPolicyRegistration>
  private readonly ptcLogPolicyRegistrations = new Set<PtcLogPolicyRegistration>()
  private readonly ptcLogPending = new Set<Promise<void>>()
  private readonly ptcLogController = new AbortController()
  private ptcLogSequence = 0
  private readonly policyRegistrations = new Set<ResultPolicyRegistration>()
  private readonly resultInvocations = new WeakMap<NativeToolExecution, { execution: NativeToolExecution; settled: boolean }>()
  private resultObserverSequence = 0
  private resultPolicySequence = 0
  private guardSequence = 0
  private restrictionSequence = 0
  private readonly registrations = new Set<ToolRegistration>()
  private disposal: Promise<void> | undefined

  /**
   * @param agents - live native Agent authority selected by this tool scope.
   * @param scope - Provider scope containing every contribution and executing Agent.
   * @param modelMode - model transport selection, defaulting to both for in-process assemblies.
   */
  constructor(
    private readonly agents: NativeAgentRegistry, private readonly scope: NativeScope, readonly modelMode: NativeToolMode = 'both',
  ) {
    this.tools = new NativeContributions(scope)
    this.guards = new NativeContributions(scope)
    this.resultObservers = new NativeContributions(scope)
    this.resultPolicies = new NativeContributions(scope)
    this.preInterceptors = new NativeContributions(scope)
    this.postInterceptors = new NativeContributions(scope)
    this.executionPolicies = new NativeContributions(scope)
    this.settlementPolicies = new NativeContributions(scope)
    this.ptcLogPolicies = new NativeContributions(scope)
    this.restrictions = new NativeContributions(scope)
    this.presentations = new NativeContributions(scope)
  }

  /**
   * Shadow the Provider transport for one descendant scope and its descendants.
   * @param mode - model transport for Agents in that scope.
   * @param scope - descendant installation scope; the Provider scope uses the mode config.
   * @returns an exact disposer for context.effect().
   */
  presentAs(mode: NativeToolMode, scope: NativeScope): () => void {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const modes: readonly string[] = ['native', 'ptc', 'both']
    if (!modes.includes(mode)) {
      throw new Error('native-tools: presentation mode must be native, ptc or both')
    }
    if (scope === this.scope) throw new Error('native-tools: presentation overrides require a descendant scope')
    return this.presentations.register('mode', mode, scope)
  }

  /**
   * Resolve the model transport for one Agent scope.
   * @param scope - consuming Agent scope, defaulting to the Provider scope.
   * @returns the nearest descendant declaration, or the Provider mode.
   */
  modelModeFor(scope: NativeScope = this.scope): NativeToolMode {
    if (scope === this.scope) return this.modelMode
    return this.presentations.visible(scope).get('mode') ?? this.modelMode
  }

  /**
   * Filter inherited capabilities in a descendant scope; restrictions intersect along the ancestry.
   * @param filter - allow names must already be inherited; deny names also hide a tool an ancestor registers later.
   * Empty allow hides every inherited tool. A name registered later on that scope is hidden the same way.
   * @param scope - descendant installation scope; a Provider-wide restriction is forbidden.
   * @returns an exact idempotent disposer for context.effect().
   */
  restrict(filter: NativeToolRestriction, scope: NativeScope): () => void {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    this.tools.visible(scope)
    if (scope === this.scope) throw new Error('native-tools: restrictions require a descendant scope')
    if (filter.allow === undefined && filter.deny === undefined) throw new Error('native-tools: restriction must declare allow or deny')
    const inherited = this.tools.visible(scope.parent)
    const names = [...filter.allow ?? [], ...filter.deny ?? []]
    if (names.includes('run_code')) throw new Error('native-tools: restrict end capabilities rather than run_code transport')
    const unknownAllow = (filter.allow ?? []).filter(name => !inherited.has(name))
    if (unknownAllow.length > 0) throw new Error(`native-tools: restriction names unknown inherited tools: ${unknownAllow.join(', ')}`)
    return this.restrictions.register(`restriction:${this.restrictionSequence++}`, {
      ...filter.allow === undefined ? {} : { allow: new Set(filter.allow) },
      ...filter.deny === undefined ? {} : { deny: new Set(filter.deny) },
    }, scope)
  }

  /**
   * Report whether this scope's allow and deny lists leave one model-facing name visible.
   * Unregistered builtin names use this, so an allow list that names only bash hides read_file and run_code.
   * The inherited `run_code` Registry transport is not decided here.
   * @param name - tool name a model request might publish.
   * @param scope - consuming Agent scope, defaulting to the Provider scope.
   * @returns false when a visible restriction omits or denies the name.
   */
  allowsModelName(name: string, scope: NativeScope = this.scope): boolean {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const filters = [...this.restrictions.visible(scope).values()]
    return filters.every(filter =>
      (filter.allow === undefined || filter.allow.has(name)) && filter.deny?.has(name) !== true)
  }

  private visible(scope = this.scope): Map<string, ToolRegistration> {
    const all = this.tools.visible(scope)
    if (scope === this.scope) return all
    const inherited = this.tools.visible(scope.parent)
    const filters = [...this.restrictions.visible(scope).values()]
    const visible = new Map<string, ToolRegistration>()
    for (const [name, entry] of inherited) {
      if (name === 'run_code' || filters.every(filter =>
        (filter.allow === undefined || filter.allow.has(name)) && !filter.deny?.has(name))) {
        visible.set(name, entry)
      }
    }
    for (const [name, entry] of all) {
      if (entry === inherited.get(name)) continue
      if (!filters.every(filter =>
        (filter.allow === undefined || filter.allow.has(name)) && filter.deny?.has(name) !== true)) continue
      visible.set(name, entry)
    }
    return visible
  }

  private assertVisible(call: NativeToolExecution, entry: ToolRegistration): void {
    if (this.visible(call.agent.scope).get(call.name) !== entry) {
      throw new HarnessError(`native-tools: tool ${call.name} is no longer visible`, 'TOOL_DENIED')
    }
  }

  /**
   * Install a monotonic guard in a Provider or descendant scope, visible to its descendants.
   * @param guard - synchronous denial policy checked before approval and immediately before body entry.
   * @param scope - policy installation scope, defaulting to the Provider scope.
   * @returns the exact idempotent disposer; installation owners register it through context.effect().
   */
  guard(guard: NativeToolGuard, scope?: NativeScope): () => void {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    return this.guards.register(`guard:${this.guardSequence++}`, guard, scope)
  }

  /**
   * Observe immutable settlement in the executing Agent's scope.
   * @param observer - synchronous observer called only after owner acceptance.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns an exact idempotent disposer owned by the installing module.
   */
  onResult(observer: NativeToolResultObserver, scope?: NativeScope): () => void {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    return this.resultObservers.register(`result:${this.resultObserverSequence++}`, observer, scope)
  }

  /**
   * Register scoped asynchronous result processing before durable acceptance.
   * @param policy - waterfall delegate; every listener calls next exactly once.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns disposer that closes admission, cancels captured calls and awaits settlement.
   */
  postResult(policy: NativeToolResultPolicy, scope?: NativeScope): () => Promise<void> {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const entry = registerAsyncPolicy(this.resultPolicies, this.policyRegistrations,
      `policy:${this.resultPolicySequence++}`, policy, scope)
    return () => entry.dispose()
  }

  /**
   * Answer before a tool body runs, in the executing Agent's scope and for nested program calls.
   * @param interceptor - waterfall delegate that may allow, deny, ask, or replace the body arguments.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns disposer that closes admission, cancels captured calls and awaits their settlement.
   */
  interceptBeforeCall(interceptor: NativeToolPreInterceptor, scope?: NativeScope): () => Promise<void> {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const entry = registerAsyncPolicy(this.preInterceptors, this.preInterceptorRegistrations,
      `intercept:${this.preInterceptorSequence++}`, interceptor, scope)
    return () => entry.dispose()
  }

  /**
   * Answer after a tool body produced a result, before the application records it.
   * @param interceptor - waterfall delegate that may pass, block with feedback, or attach model context.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns disposer that closes admission, cancels captured calls and awaits their settlement.
   */
  interceptAfterCall(interceptor: NativeToolPostInterceptor, scope?: NativeScope): () => Promise<void> {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const entry = registerAsyncPolicy(this.postInterceptors, this.postInterceptorRegistrations,
      `intercept:${this.postInterceptorSequence++}`, interceptor, scope)
    return () => entry.dispose()
  }

  /**
   * Ask the pre-tool interception points about one call and adopt their answer.
   * @param call - invocation whose Agent, Session and cancellation remain fixed.
   * @param candidate - parsed arguments the body would receive before any rewrite.
   * @param append - the application's tracked appender an interceptor may record through.
   * @returns allow/deny/ask decision, with the arguments the body must run with.
   */
  async decideBeforeCall(
    call: NativeToolPreCallInput, candidate: unknown, append?: NativeToolPreCall['appendEvent'],
  ): Promise<NativeToolPreDecision> {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const interceptors = [...this.preInterceptors.visible(call.agent.scope).values()]
    if (interceptors.length === 0) return { kind: 'allow' }
    const signal = this.interceptionSignal(call, interceptors)
    const facts: NativeToolPreCall = Object.freeze({
      agent: call.agent, session: call.session, callId: call.callId, name: call.name,
      arguments: deepFreeze(structuredClone(candidate)), signal,
      ...call.turn === undefined ? {} : { turn: call.turn },
      ...append === undefined ? {} : { appendEvent: append },
    })
    const completion = this.beginInterception(interceptors)
    try {
      const decision = await processInterceptionChain<NativeToolPreDecision>(interceptors.length, signal,
        () => ({ kind: 'allow' }), (index, next) => {
          const entry = interceptors[index]
          if (entry === undefined) throw new Error('native-tools: captured pre-tool interceptor is missing')
          return entry.policy(facts, next)
        })
      return this.adoptPreDecision(call.name, decision)
    } finally { this.endInterception(interceptors, completion) }
  }

  /**
   * Ask the post-tool interception points about one body result and adopt their answer.
   * @param call - admitted invocation, or the application's own builtin facts.
   * @param result - body result before any post-tool decision transforms it.
   * @param append - the application's tracked appender an interceptor may record through.
   * @returns the result to record, with decision contexts retained on it.
   */
  async decideAfterCall(
    call: NativeToolPreCallInput, result: NativeToolResult, append?: NativeToolPreCall['appendEvent'],
  ): Promise<NativeToolResult> {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const interceptors = [...this.postInterceptors.visible(call.agent.scope).values()]
    if (interceptors.length === 0) return result
    const signal = this.interceptionSignal(call, interceptors)
    const completion = this.beginInterception(interceptors)
    try {
      const original = deepFreeze(result)
      const decision = await processInterceptionChain<NativeToolPostDecision>(interceptors.length, signal,
        () => ({ kind: 'pass' }), (index, next) => {
          const entry = interceptors[index]
          if (entry === undefined) throw new Error('native-tools: captured post-tool interceptor is missing')
          return entry.policy(Object.freeze({
            agent: call.agent, session: call.session, callId: call.callId, name: call.name,
            arguments: call.arguments, signal, result: original,
            ...call.turn === undefined ? {} : { turn: call.turn },
            ...append === undefined ? {} : { appendEvent: append },
          }), next)
        })
      return this.adoptPostDecision(call, original, decision)
    } finally { this.endInterception(interceptors, completion) }
  }

  private interceptionSignal(
    call: { readonly signal: AbortSignal }, interceptors: readonly AsyncPolicyRegistration<unknown>[],
  ): AbortSignal {
    return AbortSignal.any([call.signal, ...interceptors.map(entry => entry.controller.signal)])
  }

  private beginInterception(
    interceptors: readonly AsyncPolicyRegistration<unknown>[],
  ): PromiseWithResolvers<void> {
    const completion = Promise.withResolvers<void>()
    for (const entry of interceptors) entry.pending.add(completion.promise)
    return completion
  }

  private endInterception(
    interceptors: readonly AsyncPolicyRegistration<unknown>[], completion: PromiseWithResolvers<void>,
  ): void {
    for (const entry of interceptors) entry.pending.delete(completion.promise)
    completion.resolve()
  }

  private adoptPreDecision(name: string, decision: NativeToolPreDecision): NativeToolPreDecision {
    switch (decision.kind) {
      case 'allow':
        return replacesArguments(decision)
          ? { kind: 'allow', arguments: admittedArguments(name, decision.arguments) }
          : { kind: 'allow' }
      case 'deny':
        if (typeof decision.reason !== 'string' || decision.reason.length === 0) {
          throw new TypeError('native-tools: a pre-tool denial must carry a reason')
        }
        return { kind: 'deny', reason: decision.reason }
      case 'ask':
        return decision.reason === undefined ? { kind: 'ask' } : { kind: 'ask', reason: decision.reason }
      default:
        return assertNever(decision, 'NativeToolPreDecision')
    }
  }

  /**
   * Resolve an allow/deny/ask decision into either dispatch or a recorded denial.
   * @param call - admitted invocation the decision applies to.
   * @param decision - answer from the pre-tool interception points.
   * @returns the failure to record instead of dispatching, or undefined to run the body.
   */
  private async resolvePreDecision(
    call: NativeToolExecution, decision: NativeToolPreDecision,
  ): Promise<HarnessError | undefined> {
    switch (decision.kind) {
      case 'allow': return undefined
      case 'deny': return new HarnessError(decision.reason, 'TOOL_INTERCEPTED')
      case 'ask': {
        const approval: NativeToolApproval = decision.reason === undefined ? {} : { reason: decision.reason }
        if (call.requestApproval !== undefined) {
          return approvalRefusal(call.name, await call.requestApproval(approval, call.signal))
        }
        if (call.authorize === undefined) {
          return new HarnessError(decision.reason
            ?? `tool "${call.name}" requires approval, but no approval channel is available`, 'TOOL_DENIED')
        }
        try { await call.authorize(approval, call.signal) } catch (error: unknown) {
          return new HarnessError(error instanceof Error ? error.message : String(error), 'TOOL_DENIED', { cause: error })
        }
        return undefined
      }
      default: return assertNever(decision, 'NativeToolPreDecision')
    }
  }

  private adoptPostDecision(
    call: { readonly name: string }, original: Readonly<NativeToolResult>, decision: NativeToolPostDecision,
  ): NativeToolResult {
    const decisionContexts = decision.additionalContexts ?? []
    for (const message of decisionContexts) {
      // Interceptors are third-party code; their declared type is not trusted at runtime.
      if ((message as { readonly role: unknown }).role !== 'user') {
        throw new Error('native-tools: post-tool interceptors may only add user messages')
      }
    }
    if (decision.kind === 'block') {
      if (decision.feedback.length === 0) {
        throw new TypeError('native-tools: a post-tool block must carry corrective feedback')
      }
      // A block exposes only the context its own decision supplied, matching the
      // post-execute rule that discarding the body's context is the point of a block.
      const blocked: NativeToolResult = {
        content: [...decision.feedback], isError: true,
        error: { name: 'HarnessError', code: 'TOOL_INTERCEPTED' },
        ...decisionContexts.length === 0 ? {} : { additionalContexts: structuredClone([...decisionContexts]) },
      }
      return this.materializeIntercepted(call, blocked)
    }
    const contexts = [...original.additionalContexts ?? [], ...decisionContexts]
    return this.materializeIntercepted(call, {
      ...original,
      ...contexts.length === 0 ? {} : { additionalContexts: contexts },
    })
  }

  private materializeIntercepted(call: { readonly name: string }, result: NativeToolResult): NativeToolResult {
    const snapshot = snapshotJsonValue(result)
    if (snapshot === undefined) {
      throw new HarnessError(`tool "${call.name}" interceptor produced non-lossless JSON`, 'INVALID_TOOL_OUTPUT')
    }
    return deepFreeze(snapshot)
  }

  /**
   * Surround admitted body dispatch in the executing Agent's scope, including nested program calls.
   * @param policy - wrapper that delegates exactly once and may replace the body outcome after delegation settles.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns disposer that closes admission, cancels captured calls and awaits their settlement.
   */
  aroundExecution(policy: NativeToolExecutionPolicy, scope?: NativeScope): () => Promise<void> {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const entry = registerAsyncPolicy(this.executionPolicies, this.executionPolicyRegistrations,
      `execution:${this.executionPolicySequence++}`, policy, scope)
    return () => entry.dispose()
  }

  /**
   * Register a synchronous context policy over every recorded call outcome in the executing Agent's scope.
   * @param policy - derives sourced user messages from a detached settlement; a throw fails the recording owner.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns an exact idempotent disposer owned by the installing module.
   */
  onSettlement(policy: NativeToolSettlementPolicy, scope?: NativeScope): () => void {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    return this.settlementPolicies.register(`settlement:${this.settlementPolicySequence++}`, policy, scope)
  }

  /**
   * Collect settlement contexts after the Session owner recorded one tool outcome.
   * @param settlement - recorded call facts; builtin, denied and failed calls are included.
   * @returns detached sourced messages in policy registration order, to append before the result's own contexts.
   */
  settlementContexts(settlement: NativeToolSettlement): UserMessage[] {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    if (this.agents.get(settlement.agent.id) !== settlement.agent) {
      throw new Error(`native-tools: Agent "${settlement.agent.id}" is not registered`)
    }
    const policies = [...this.settlementPolicies.visible(settlement.agent.scope).values()]
    if (policies.length === 0) return []
    const detached: NativeToolSettlement = Object.freeze({
      agent: settlement.agent, session: settlement.session, callId: settlement.callId, name: settlement.name,
      arguments: deepFreeze(structuredClone(settlement.arguments)), result: deepFreeze(structuredClone(settlement.result)),
    })
    const contexts: UserMessage[] = []
    for (const policy of policies) {
      for (const message of policy(detached)) {
        // Policies are third-party code; their declared type is not trusted at runtime.
        if ((message as { readonly role: unknown }).role !== 'user') throw new Error('native-tools: settlement policies may only add user messages')
        contexts.push(structuredClone(message))
      }
    }
    return contexts
  }

  /**
   * Register a scoped log-only waterfall for nested program dispatch settlement.
   * @param policy - projection that delegates exactly once and honors its independent cancellation signal.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns disposer that closes admission, cancels captured projections and awaits settlement.
   */
  postPtcDispatchLog(policy: NativePtcDispatchLogPolicy, scope?: NativeScope): () => Promise<void> {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const entry = registerAsyncPolicy(this.ptcLogPolicies, this.ptcLogPolicyRegistrations,
      `ptc-log:${this.ptcLogSequence++}`, policy, scope)
    return () => entry.dispose()
  }

  /**
   * Own one nested result's asynchronous log projection without changing its program-visible result.
   * @param call - exact registered Agent and nested invocation attribution.
   * @param result - completed tool result delivered unchanged to the program and result observers.
   * @returns detached log content after captured policy settlement; normal program close does not cancel logging.
   */
  async projectPtcDispatchLog(call: NativeToolExecution, result: NativeToolResult): Promise<NativePtcDispatchLog> {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    if (this.agents.get(call.agent.id) !== call.agent) throw new Error(`native-tools: Agent "${call.agent.id}" is not registered`)
    if (call.parent === undefined) throw new Error('native-tools: PTC log projection requires a nested invocation')
    const policies = [...this.ptcLogPolicies.visible(call.agent.scope).values()]
    const signal = AbortSignal.any([this.ptcLogController.signal, ...policies.map(policy => policy.controller.signal)])
    const completion = Promise.withResolvers<void>()
    this.ptcLogPending.add(completion.promise)
    for (const policy of policies) policy.pending.add(completion.promise)
    try {
      const original = deepFreeze(result)
      const selected = await processAsyncWaterfall(policies.length,
        { content: original.content, isError: original.isError }, signal, (index, next) => {
          const policy = policies[index]
          if (policy === undefined) throw new Error('native-tools: captured log policy is missing')
          return policy.policy(call, original, next, signal)
        })
      signal.throwIfAborted()
      const projected = { content: [...selected.content], isError: selected.isError }
      if (snapshotJsonValue(projected) === undefined) throw new HarnessError('native PTC log must be lossless JSON', 'INVALID_TOOL_OUTPUT')
      return deepFreeze(structuredClone(projected))
    } finally {
      this.ptcLogPending.delete(completion.promise)
      for (const policy of policies) policy.pending.delete(completion.promise)
      completion.resolve()
    }
  }

  private async processResult(
    call: NativeToolExecution, entry: ToolRegistration, policies: readonly ResultPolicyRegistration[],
    wrappers: readonly ExecutionPolicyRegistration[],
  ): Promise<NativeToolResult> {
    const executed = wrappers.length === 0
      ? await entry.tool.execute(call)
      : await processExecutionChain(wrappers.length, call.signal,
        signal => entry.tool.execute(signal === call.signal ? call : { ...call, signal }),
        (index, signal, next) => {
          const wrapper = wrappers[index]
          if (wrapper === undefined) throw new Error('native-tools: captured execution policy is missing')
          return wrapper.policy(signal === call.signal ? call : { ...call, signal }, entry.declaration, next)
        })
    call.signal.throwIfAborted()
    const original = deepFreeze(executed)
    // The post-tool point runs for every call, before result policies transform the
    // outcome, so a blocking decision makes the model read corrective feedback instead
    // of the output it was about to receive.
    // Interceptors may record their own audit facts; they must write through the same
    // tracked appender the application uses, or the next persist sees a seq gap.
    const accepted = await this.decideAfterCall(call, original, call.appendEvent)
    call.signal.throwIfAborted()
    if (policies.length === 0 && entry.tool.finalizeResult === undefined) return accepted
    const selected = await processAsyncWaterfall(policies.length, accepted, call.signal, (index, next) => {
      const policy = policies[index]
      if (policy === undefined) throw new Error('native-tools: captured result policy is missing')
      return policy.policy(call, accepted, next)
    })
    call.signal.throwIfAborted()
    const finalized = entry.tool.finalizeResult === undefined ? selected : await entry.tool.finalizeResult(call, accepted, selected)
    call.signal.throwIfAborted()
    const snapshot = snapshotJsonValue(finalized)
    if (snapshot === undefined) throw new HarnessError(`tool "${call.name}" returned non-lossless JSON`, 'INVALID_TOOL_OUTPUT')
    // A policy-selected failure (for example a timeout) has no canonical value; bindings reject it by isError.
    if (entry.outputSchema !== undefined && !(finalized.isError && finalized.value === undefined)) {
      const violations = validateJsonSchemaValue(entry.outputSchema, finalized.value, 'value')
      if (violations.length > 0) throw new HarnessError(`tool "${call.name}" returned invalid output: ${violations.join('; ')}`, 'INVALID_TOOL_OUTPUT')
    }
    return deepFreeze(snapshot)
  }

  /**
   * Notify settlement after the Session owner persists its final normalized result.
   * @param call - original invocation passed to prepare or execute; unadmitted calls have no observers.
   * @param result - final outcome recorded by the owner, including normalized execution failures.
   * @returns completion of scoped observers after durable result acceptance.
   */
  async acceptResult(call: NativeToolExecution, result: NativeToolResult): Promise<void> {
    const invocation = this.resultInvocations.get(call)
    if (invocation === undefined) return
    if (!invocation.settled) throw new Error('native-tools: cannot accept a result before execution settles')
    this.resultInvocations.delete(call)
    this.resultInvocations.delete(invocation.execution)
    const accepted = deepFreeze(structuredClone(result))
    for (const observer of this.resultObservers.visible(invocation.execution.agent.scope).values()) {
      await observer(invocation.execution, accepted)
    }
  }

  private assertGuards(call: NativeToolExecution): void {
    for (const guard of this.guards.visible(call.agent.scope).values()) {
      const reason = guard(call)
      if (reason !== undefined) throw new HarnessError(reason, 'TOOL_DENIED')
    }
  }

  /**
   * Capture an output schema and renderer using ordinary scoped admission, approval and disposal.
   * @param tool - operation with a canonical JSON result and its presentation.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns the registration's cancellation and settlement disposer.
   */
  registerValueTool(tool: NativeValueToolContribution, scope?: NativeScope): () => Promise<void> {
    return this.registerProjectedTool({ ...tool, execute: async call => ({ value: await tool.execute(call) }) }, scope)
  }

  /**
   * Register a composite value operation without inserting contexts into its program-visible JSON.
   * @param tool - canonical operation, renderer and sourced model-context effects.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns the registration's cancellation and settlement disposer; failed results cannot conclude a turn.
   */
  registerProjectedTool(tool: NativeProjectedToolContribution, scope?: NativeScope): () => Promise<void> {
    const outputSchema = structuredClone(tool.output.schema)
    assertSupportedJsonSchema(outputSchema)
    const render = tool.output.render
    return this.install({
      schema: tool.schema, ...(tool.approval === undefined ? {} : { approval: tool.approval }),
      ...(tool.oneShotShellRoots === undefined ? {} : { oneShotShellRoots: tool.oneShotShellRoots }),
      ...(tool.finalizeResult === undefined ? {} : { finalizeResult: tool.finalizeResult }),
      ...(tool.isConcurrencySafe === undefined ? {} : { isConcurrencySafe: tool.isConcurrencySafe }),
      ...(tool.timeoutMs === undefined ? {} : { timeoutMs: tool.timeoutMs }),
      async execute(call) {
        const candidate = await tool.execute(call)
        const value = snapshotJsonValue(candidate.value)
        if (value === undefined) throw new HarnessError(`tool "${call.name}" returned non-lossless JSON`, 'INVALID_TOOL_OUTPUT')
        const violations = validateJsonSchemaValue(outputSchema, value, 'value')
        if (violations.length > 0) throw new HarnessError(`tool "${call.name}" returned invalid output: ${violations.join('; ')}`, 'INVALID_TOOL_OUTPUT')
        const canonical = deepFreeze(value as JsonValue)
        const { concludesTurn, ...rendered } = render(call, canonical)
        const contexts = [...candidate.additionalContexts ?? [], ...rendered.additionalContexts ?? []]
        const presentation = snapshotJsonValue({ ...rendered,
          ...contexts.length === 0 ? {} : { additionalContexts: contexts },
          ...!rendered.isError && (candidate.concludesTurn === true || concludesTurn === true) ? { concludesTurn: true as const } : {},
        })
        if (presentation === undefined) throw new HarnessError(`tool "${call.name}" rendered non-lossless JSON`, 'INVALID_TOOL_OUTPUT')
        return deepFreeze({ ...presentation, value: canonical })
      },
    }, scope, outputSchema)
  }

  /**
   * Capture one supported schema; duplicates within a scope fail, descendants may shadow ancestors.
   * @param tool - schema and executor supplied by one installation.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns an idempotent disposer that removes the registration, cancels calls and awaits their settlement.
   */
  register(tool: NativeToolContribution, scope?: NativeScope): NativeToolRegistration {
    return this.install(tool, scope)
  }

  private install(tool: NativeToolContribution, scope?: NativeScope, outputSchema?: JsonSchemaNode): NativeToolRegistration {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const schema = structuredClone(tool.schema)
    const parameters = schema.parameters
    assertSupportedJsonSchema(parameters)
    const { timeoutMs } = tool
    if (timeoutMs !== undefined && !(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TOOL_TIMEOUT_MS)) {
      throw new Error(`native-tools: tool ${schema.name} timeoutMs must be a positive finite number no greater than ${MAX_TOOL_TIMEOUT_MS}`)
    }
    let completion: Promise<void> | undefined
    const entry: ToolRegistration = {
      tool, schema, controller: new AbortController(), pending: new Set(),
      declaration: Object.freeze(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(outputSchema === undefined ? {} : { outputSchema }),
      ...(tool.isConcurrencySafe === undefined ? {} : { isConcurrencySafe: tool.isConcurrencySafe }),
      validate: (args) => {
        const violations = validateJsonSchemaValue(parameters, args, '')
        if (violations.length > 0) throw new ToolArgsError(violations)
      },
      dispose: () => {
        if (completion !== undefined) return completion
        completion = Promise.resolve().then(async () => {
          await Promise.allSettled(entry.pending)
          this.registrations.delete(entry)
        })
        unregister()
        entry.controller.abort()
        return completion
      },
    }
    const unregister = this.tools.register(schema.name, entry, scope)
    this.registrations.add(entry)
    return entry.dispose
  }

  /**
   * Return detached visible schemas in ancestor registration order with nearest overrides.
   * @param scope - consuming Agent scope, defaulting to the Provider scope.
   * @returns schemas currently visible to the consuming application.
   */
  schemas(scope?: NativeScope): ToolSchema[] {
    return [...this.visible(scope).values()].map(entry => structuredClone(entry.schema))
  }

  private acceptsModelName(name: string, scope?: NativeScope): boolean {
    const mode = scope === undefined ? this.modelMode : this.modelModeFor(scope)
    return mode === 'both' || (mode === 'ptc' ? name === 'run_code' : name !== 'run_code')
  }

  /**
   * Select model-callable schemas without changing program capability visibility.
   * @param scope - consuming Agent scope, defaulting to the Provider scope.
   * @returns detached schemas for the selected mode; PTC requires a visible run_code transport.
   */
  modelSchemas(scope?: NativeScope): ToolSchema[] {
    const mode = this.modelModeFor(scope ?? this.scope)
    const schemas = this.schemas(scope)
    if (mode === 'ptc' && !schemas.some(schema => schema.name === 'run_code')) {
      throw new Error('native-tools: ptc mode requires a visible run_code transport')
    }
    return schemas.filter(schema => this.acceptsModelName(schema.name, scope))
  }

  /**
   * Capture exact model-callable registrations for one product operation.
   * @param names - additional allowlist intersected with the current model-visible catalog.
   * @param scope - consuming Agent scope, defaulting to the Provider scope.
   * @returns captured schemas and execution authority that rejects removed or replaced registrations.
   */
  captureModelSnapshot(names: readonly string[], scope?: NativeScope): NativeToolExecutionSnapshot {
    return this.captureSnapshot(names, scope, 'model')
  }

  /**
   * Capture exact program-bound registrations without treating them as direct model calls.
   * @param names - additional allowlist intersected with the current SDK binding catalog.
   * @param scope - consuming Agent scope, defaulting to the Provider scope.
   * @returns captured schemas, PTC bindings and exact execution authority.
   */
  captureProgramSnapshot(names: readonly string[], scope?: NativeScope): NativeToolExecutionSnapshot {
    return this.captureSnapshot(names, scope, 'program')
  }

  private captureSnapshot(
    names: readonly string[], scope: NativeScope | undefined, catalog: 'model' | 'program',
  ): NativeToolExecutionSnapshot {
    if (this.disposal !== undefined) throw new Error('native-tools: registry is disposed')
    const catalogNames = new Set(catalog === 'model' ? this.modelSchemas(scope).map(schema => schema.name)
      : this.sdkSchemas(scope).filter(schema => schema.name !== 'run_code').map(schema => schema.name))
    const allowed = new Set(names)
    const registrations = new Map([...this.visible(scope)].filter(([name]) => allowed.has(name) && catalogNames.has(name)))
    const schemas = deepFreeze([...registrations.values()].map(entry => structuredClone(entry.schema)))
    const programSchemas = catalog === 'program' ? deepFreeze([...registrations.values()].map((entry) => {
      if (entry.outputSchema === undefined) throw new Error(`native-tools: tool ${entry.schema.name} has no canonical output schema`)
      return { ...structuredClone(entry.schema), output: structuredClone(entry.outputSchema) }
    })) : undefined
    const controller = new AbortController()
    const pending = new Set<Promise<void>>()
    const undispatched = new Set<() => void>()
    let closed = false
    let disposal: Promise<void> | undefined
    const registrationHandles = new Set([...registrations.values()].map(entry => entry.dispose))
    return {
      schemas,
      ...(programSchemas === undefined ? {} : { programSchemas }),
      signal: controller.signal,
      includesRegistration: registration => registrationHandles.has(registration),
      assertOneShotShells(session, roots) {
        for (const [name, entry] of registrations) {
          if (name === 'terminal_open') throw new Error('native-tools: one-shot writable roots do not support persistent terminals')
          if (name !== 'bash' && name !== 'pwsh') continue
          const selected = entry.tool.oneShotShellRoots?.(session)
          if (selected?.length !== roots.length || selected.some((root, index) => root !== roots[index])) {
            throw new Error(`native-tools: one-shot writable roots require a confined foreground ${name} tool`)
          }
        }
      },
      prepare: async (call) => {
        if (closed) throw new Error('native-tools: model snapshot is closed')
        const entry = registrations.get(call.name)
        if (entry === undefined) throw new HarnessError(`native-tools: tool ${call.name} is outside the captured catalog`, 'TOOL_DENIED')
        const completion = Promise.withResolvers<void>()
        pending.add(completion.promise)
        const admitted = { ...call, signal: AbortSignal.any([call.signal, controller.signal]) }
        try {
          this.assertVisible(admitted, entry)
          const prepared = await this.prepareSelected(admitted, entry)
          if (controller.signal.aborted) {
            prepared.abandon()
            throw new Error('native-tools: captured snapshot closed during preparation')
          }
          let state: 'ready' | 'running' | 'closed' = 'ready'
          const finish = (): void => {
            state = 'closed'
            undispatched.delete(abandon)
            pending.delete(completion.promise)
            completion.resolve()
          }
          const abandon = (): void => {
            if (state !== 'ready') return
            prepared.abandon()
            finish()
          }
          undispatched.add(abandon)
          return {
            call: prepared.call,
            async execute() {
              if (state !== 'ready') throw new Error('native-tools: captured invocation is already dispatched or abandoned')
              state = 'running'
              undispatched.delete(abandon)
              try { return await prepared.execute() }
              finally { finish() }
            },
            abandon,
          }
        } catch (error: unknown) {
          pending.delete(completion.promise)
          completion.resolve()
          throw error
        }
      },
      executionMode: (call) => {
        if (this.agents.get(call.agent.id) !== call.agent) return 'exclusive'
        const entry = registrations.get(call.name)
        if (entry?.isConcurrencySafe === undefined) return 'exclusive'
        try {
          if (this.visible(call.agent.scope).get(call.name) !== entry) return 'exclusive'
          const args = snapshotJsonValue(call.arguments)
          if (args === undefined) return 'exclusive'
          entry.validate(args)
          return entry.isConcurrencySafe(deepFreeze(args)) ? 'parallel' : 'exclusive'
        } catch {
          // Invalid arguments or a failed classifier cannot authorize body overlap.
          return 'exclusive'
        }
      },
      async execute(call) {
        const prepared = await this.prepare(call)
        try { return { call: prepared.call, result: await prepared.execute() } }
        catch (error: unknown) { prepared.abandon(); throw error }
      },
      dispose() {
        if (disposal !== undefined) return disposal
        closed = true
        controller.abort(new Error('native-tools: model snapshot closed'))
        for (const abandon of [...undispatched]) abandon()
        disposal = Promise.all([...pending]).then(() => {})
        return disposal
      },
    }
  }

  /**
   * Reject model calls outside the selected transport before approval or body execution.
   * @param call - model-requested operation and its application-owned Session attribution.
   * @returns the guarded contribution result for the application to record.
   */
  async executeModelCall(call: NativeToolExecution): Promise<NativeToolResult> {
    if (!this.acceptsModelName(call.name, call.agent.scope)) {
      throw new HarnessError(`native-tools: model tool ${call.name} is unavailable in ${this.modelModeFor(call.agent.scope)} mode`, 'TOOL_DENIED')
    }
    return this.execute(call)
  }

  /**
   * Project the same visible registrations for program bindings; every tool must declare a canonical output.
   * @param scope - consuming Agent scope, defaulting to the Provider scope.
   * @returns detached argument and output schemas in visible registration order.
   */
  sdkSchemas(scope?: NativeScope): ToolSdkSchema[] {
    return [...this.visible(scope).values()].map((entry) => {
      if (entry.outputSchema === undefined) throw new Error(`native-tools: tool ${entry.schema.name} has no canonical output schema`)
      return { ...structuredClone(entry.schema), output: structuredClone(entry.outputSchema) }
    })
  }

  /**
   * Validate scoped arguments before approval and execution; model callers use executeModelCall for transport admission.
   * @param call - program or host operation, Session, and cancellation signal.
   * @returns the contribution result for the application to record.
   */
  async execute(call: NativeToolExecution): Promise<NativeToolResult> {
    return (await this.prepare(call)).execute()
  }

  /**
   * Classify pending work using the same visible contribution as execution; failures remain exclusive.
   * @param call - pending invocation identity, scope and parsed arguments.
   * @returns parallel only for a valid visible call whose captured classifier permits overlap.
   */
  executionMode(call: Pick<NativeToolExecution, 'agent' | 'name' | 'arguments'>): 'parallel' | 'exclusive' {
    if (this.agents.get(call.agent.id) !== call.agent) return 'exclusive'
    const entry = this.visible(call.agent.scope).get(call.name)
    if (entry?.isConcurrencySafe === undefined) return 'exclusive'
    try {
      const args = snapshotJsonValue(call.arguments)
      if (args === undefined) return 'exclusive'
      entry.validate(args)
      return entry.isConcurrencySafe(deepFreeze(args)) ? 'parallel' : 'exclusive'
    } catch {
      // Invalid arguments or a failed classifier cannot authorize body overlap.
      return 'exclusive'
    }
  }

  /**
   * Select the scoped contribution, validate arguments and complete approval before dispatch.
   * @param call - invocation whose Agent, Session and cancellation remain fixed through dispatch.
   * @returns a single-use body; callers must execute or abandon it, and cancellation releases undispatched work.
   */
  async prepare(call: NativeToolExecution): Promise<NativePreparedToolInvocation> {
    if (this.agents.get(call.agent.id) !== call.agent) throw new Error(`native-tools: Agent "${call.agent.id}" is not registered`)
    const entry = this.visible(call.agent.scope).get(call.name)
    if (entry === undefined) throw new Error(`native-tools: unknown tool ${call.name}`)
    return this.prepareSelected(call, entry)
  }

  private async prepareSelected(call: NativeToolExecution, entry: ToolRegistration): Promise<NativePreparedToolInvocation> {
    if (this.agents.get(call.agent.id) !== call.agent) throw new Error(`native-tools: Agent "${call.agent.id}" is not registered`)
    const argumentsValue = snapshotJsonValue(call.arguments)
    if (argumentsValue === undefined) throw new ToolArgsError(['arguments must be lossless JSON'])
    const policies = [...this.resultPolicies.visible(call.agent.scope).values()]
    const wrappers = [...this.executionPolicies.visible(call.agent.scope).values()]
    const owners = [...policies, ...wrappers]
    const signal = AbortSignal.any([call.signal, entry.controller.signal, ...owners.map(policy => policy.controller.signal)])
    const authority = call.approvalAuthority
    // The pre-tool point may replace the arguments the body runs with; the approval
    // scope key and the dispatched invocation both read the effective value.
    let effectiveArguments = deepFreeze(argumentsValue) as JsonValue
    const approvalRequest = (approval: NativeToolApproval, requestedSignal: AbortSignal, ordinary: boolean): NativeToolApprovalRequest => ({
      agent: call.agent, session: call.session, callId: call.callId, toolName: call.name,
      ...approval.reason === undefined ? {} : { reason: approval.reason },
      ...approval.authority === undefined ? {} : { authority: approval.authority },
      ...!ordinary || approval.authority !== undefined || call.delegationContext !== undefined
        || approval.sessionContext === undefined ? {} : {
          sessionGrant: { parameters: effectiveArguments, context: Object.freeze({ ...approval.sessionContext }) },
        },
      signal: AbortSignal.any([signal, requestedSignal]),
    })
    const authorities = authority === undefined ? {} : {
      authorize: (approval: NativeToolApproval, requestedSignal: AbortSignal) =>
        authority.authorize(approvalRequest(approval, requestedSignal, true)),
      requestApproval: (approval: NativeToolApproval, requestedSignal: AbortSignal) =>
        authority.request(approvalRequest(approval, requestedSignal, false)),
    }
    let admitted: NativeToolExecution = {
      ...call, arguments: effectiveArguments, signal, ...authorities,
    }
    const completion = Promise.withResolvers<void>()
    entry.pending.add(completion.promise)
    for (const policy of owners) policy.pending.add(completion.promise)
    let phase: 'preparing' | 'ready' | 'running' | 'closed' = 'preparing'
    const release = (): void => {
      phase = 'closed'
      signal.removeEventListener('abort', cancelled)
      entry.pending.delete(completion.promise)
      for (const policy of owners) policy.pending.delete(completion.promise)
      completion.resolve()
    }
    const cancelled = (): void => { if (phase === 'ready') release() }
    signal.addEventListener('abort', cancelled, { once: true })
    try {
      signal.throwIfAborted()
      const decision = await this.decideBeforeCall(admitted, argumentsValue, admitted.appendEvent)
      signal.throwIfAborted()
      const denial = await this.resolvePreDecision(admitted, decision)
      if (denial !== undefined) {
        // A denied or refused call is recorded as an error result by the Session
        // owner; preparing it would run the body the decision forbade.
        release()
        throw denial
      }
      if (decision.kind === 'allow' && decision.arguments !== undefined) {
        effectiveArguments = decision.arguments as JsonValue

        admitted = {
          ...call, arguments: effectiveArguments, signal, ...authorities,
        }
      }
      entry.validate(effectiveArguments)
      this.assertGuards(admitted)
      if (entry.tool.approval !== undefined) {
        if (admitted.authorize === undefined) throw new Error(`native-tools: tool ${call.name} requires an approval authority`)
        await admitted.authorize(entry.tool.approval, signal)
        signal.throwIfAborted()
      }
      signal.throwIfAborted()
      this.assertVisible(admitted, entry)
      this.assertGuards(admitted)
      phase = 'ready'
      const invocation = { execution: admitted, settled: false }
      this.resultInvocations.set(call, invocation)
      this.resultInvocations.set(admitted, invocation)
      const agents = this.agents
      const assertGuards = (): void => { this.assertGuards(admitted) }
      const assertVisible = (): void => { this.assertVisible(admitted, entry) }
      const processResult = (): Promise<NativeToolResult> => this.processResult(admitted, entry, policies, wrappers)
      return {
        call: admitted,
        async execute() {
          signal.throwIfAborted()
          if (phase !== 'ready') throw new Error('native-tools: prepared invocation is already dispatched or abandoned')
          phase = 'running'
          try {
            if (agents.get(call.agent.id) !== call.agent) throw new Error(`native-tools: Agent "${call.agent.id}" is not registered`)
            assertVisible()
            assertGuards()
            if (admitted.beforeBody !== undefined) {
              await admitted.beforeBody(admitted)
              signal.throwIfAborted()
              assertVisible()
              assertGuards()
            }
            return await processResult()
          }
          finally { invocation.settled = true; release() }
        },
        abandon() { if (phase === 'ready') release() },
      }
    } catch (error: unknown) {
      release()
      throw error
    }
  }

  /**
   * Close all registration admission and cancel pending calls when the Provider leaves its scope.
   * @returns shared completion after every admitted call settles; registration remains closed.
   */
  clear(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    const completion = Promise.withResolvers<void>()
    this.disposal = completion.promise
    this.guards.clear()
    this.resultObservers.clear()
    this.settlementPolicies.clear()
    this.restrictions.clear()
    this.ptcLogController.abort()
    const completions = [
      ...[...this.registrations].map(entry => entry.dispose()),
      ...[...this.policyRegistrations].map(entry => entry.dispose()),
      ...[...this.preInterceptorRegistrations].map(entry => entry.dispose()),
      ...[...this.postInterceptorRegistrations].map(entry => entry.dispose()),
      ...[...this.executionPolicyRegistrations].map(entry => entry.dispose()),
      ...[...this.ptcLogPolicyRegistrations].map(entry => entry.dispose()),
      ...this.ptcLogPending,
    ]
    void Promise.all(completions).then(() => { completion.resolve() }, (error: unknown) => { completion.reject(error) })
    return completion.promise
  }
}

export { plugin } from './native.ts'
