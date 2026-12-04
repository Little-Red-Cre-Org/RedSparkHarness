/** Framework-free native approval identities and consumer operations. */
import { brandString, type Branded } from '@redspark/rsh-brand'
import { SessionSeq } from '@redspark/rsh-session/native'
import type { ToolCallId } from '@redspark/rsh-llm/native'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import type { Session, SessionId } from '@redspark/rsh-session/native'
import type {} from '@redspark/rsh-session/types'

/** Deployment policy applied before native answerers receive a request. */
export type NativeApprovalPolicy = 'ask' | 'never'

/** Read the latest durable approval override from the Session that owns an invocation.
 * @param session - the existing Session whose log is the policy authority.
 * @returns its latest explicit approval override, or `undefined` when none was recorded.
 * @throws when the latest recorded override is invalid.
 */
export function sessionApprovalPolicy(session: Session): NativeApprovalPolicy | undefined {
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Keep the pure durable fold until Session exposes its public event iterator.
    const event = session.eventAt(SessionSeq(seq))
    if (event?.type === 'approval/policy') {
      const policy = (event.data as { policy?: unknown } | undefined)?.policy
      if (policy !== 'ask' && policy !== 'never') throw new Error(`approval/policy event ${event.seq} has an invalid policy`)
      return policy
    }
  }
  return undefined
}

/** Opaque native approval identity pairing its durable asked and decided events. */
export type NativeApprovalRequestId = Branded<'NativeApprovalRequestId'>

/**
 * Brand a nonempty native approval request identifier.
 * @param value - raw identifier received at an application or persistence boundary.
 * @returns the opaque native approval request identifier.
 */
export function NativeApprovalRequestId(value: string): NativeApprovalRequestId {
  if (value.length === 0) throw new Error('native-approval: request id must be nonempty')
  return brandString<NativeApprovalRequestId>(value)
}

/** Closed operation outcomes returned by the native approval service. */
export type NativeApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** One exact operation scope granted by the original owning Session. */
export interface NativeApprovalSessionGrant {
  /** Forked or copied history retains this original identity. */
  readonly sessionId: SessionId
  /** Fingerprint of validated parameters and the owner's resolved execution context. */
  readonly scopeKey: string
}

/** A one-call verdict or the human's request to remember this exact Session scope. */
export type NativeApprovalAnswererResult = NativeApprovalOutcome
  | { readonly outcome: 'allowed-once'; readonly remember: 'session' }

/** Complete native decision that the consuming application records exactly once. */
export interface NativeApprovalDecision {
  /** Identifier pairing the decision with the corresponding asked audit event. */
  readonly id: NativeApprovalRequestId
  /** Deployment policy used before answerer dispatch. */
  readonly policy: NativeApprovalPolicy
  /** Closed answer selected by policy or an answerer. */
  readonly outcome: NativeApprovalOutcome
  /** Present only for a human-approved reusable scope; persisted by the consuming writer. */
  readonly sessionGrant?: NativeApprovalSessionGrant
}

/** One native operation whose caller has already written its asked event. */
export interface NativeApprovalRequest {
  /** Fresh identity already written to `native-approval/asked`. */
  readonly id: NativeApprovalRequestId
  /** Registered Agent that owns the requested operation. */
  readonly agent: NativeAgent
  /** Effective durable Session override resolved by its owning Program before dispatch. */
  readonly sessionPolicy?: NativeApprovalPolicy
  /** Model-visible tool name about to execute. */
  readonly toolName: string
  /** Model tool-call identity when available. */
  readonly callId?: ToolCallId
  /** User-facing reason supplied by the contribution or application. */
  readonly reason?: string
  /** Program-owned scope matched only against the sole writer's durable prefix; never supplied by a human answer. */
  readonly sessionGrant?: {
    readonly grant: NativeApprovalSessionGrant
    readonly previouslyGranted: boolean
  }
  /** Cancels the unanswered request and prevents a late answer from applying. */
  readonly signal?: AbortSignal
}

/** Immutable native request given to one answerer. */
export interface NativeApprovalAnswererRequest extends NativeApprovalRequest {
  /** Effective policy selected before answerer dispatch. */
  readonly policy: NativeApprovalPolicy
  /** Aborted by the caller or Provider disposal; answerers must stop owned work. */
  readonly signal: AbortSignal
}

/** One native answerer claims a request with an outcome or returns undefined to delegate. */
export type NativeApprovalAnswerer = (request: NativeApprovalAnswererRequest) =>
  NativeApprovalAnswererResult | undefined | Promise<NativeApprovalAnswererResult | undefined>

/** Native service operations consumed by an application or tool registry. */
export interface NativeApprovalServiceDefinition {
  readonly policy: NativeApprovalPolicy
  /** @param answerer - deployment-owned decision callback. @returns idempotent removal of that answerer. */
  registerAnswerer(answerer: NativeApprovalAnswerer): () => void
  /** @param request - live Agent, operation and identity already recorded by its Session owner. @returns the closed decision. */
  request(request: NativeApprovalRequest): Promise<NativeApprovalDecision>
  /** @returns completion after active decisions and answerer work have settled. */
  dispose(): Promise<void>
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { approval: NativeApprovalServiceDefinition }
}

declare module '@redspark/rsh-session/types' {
  interface SessionEventMap {
    /** Durable per-Session approval override shared by Native and compatibility consumers. */
    'approval/policy': { policy: NativeApprovalPolicy; source?: 'delegation' }
  }
  interface SessionEventMap {
    /** One native approval question before its matching decision is recorded. */
    'native-approval/asked': {
      id: NativeApprovalRequestId
      toolName: string
      callId?: ToolCallId
      reason?: string
    }
    /** Closed native approval outcome paired with a preceding native asked event. */
    'native-approval/decided': {
      id: NativeApprovalRequestId
      policy: NativeApprovalPolicy
      outcome: NativeApprovalOutcome
      sessionGrant?: NativeApprovalSessionGrant
    }
  }
}
