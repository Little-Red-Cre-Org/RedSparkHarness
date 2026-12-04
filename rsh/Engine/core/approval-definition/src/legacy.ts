/** Framework-free legacy approval contracts and durable policy projection. */
import { type Branded } from '@redspark/rsh-brand'
import type { ToolCallId } from '@redspark/rsh-llm/native'
import type {} from '@redspark/rsh-session/types'

/** One-shot outcome returned by the compatibility answerer chain. */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** Per-Session policy accepted by compatibility approval consumers. */
export type ApprovalPolicy = 'ask' | 'never'

/** Opaque identity pairing one compatibility approval question with its decision. */
export type ApprovalRequestId = Branded<'ApprovalRequestId'>

/**
 * Brand a string as an {@link ApprovalRequestId}.
 * @param id - the raw id string to brand.
 * @returns the same string carrying the brand.
 */
export function ApprovalRequestId(id: string): ApprovalRequestId {
  return id as ApprovalRequestId
}

/** Framework-free request passed to the compatibility approval service. */
export interface ApprovalRequest<AgentOwner> {
  readonly agent: AgentOwner
  readonly toolName: string
  readonly callId?: ToolCallId
  readonly reason?: string
  readonly signal?: AbortSignal
}

/** Request operation used by the legacy tool registry fixture. */
export interface ApprovalServiceDefinition<AgentOwner> {
  /**
   * Resolve the addressed Agent's request.
   * @param request - exact operation and owner needing a decision.
   * @returns the approval outcome.
   */
  request(request: ApprovalRequest<AgentOwner>): Promise<ApprovalOutcome>
}

declare module '@redspark/rsh-session/types' {
  interface SessionEventMap {
    /** One compatibility approval question before its matching decision. */
    'approval/asked': {
      id: ApprovalRequestId
      toolName: string
      callId?: ToolCallId
      reason?: string
    }
    /** Closed outcome paired with a preceding compatibility approval question. */
    'approval/decided': { id: ApprovalRequestId; outcome: ApprovalOutcome }
  }
}
