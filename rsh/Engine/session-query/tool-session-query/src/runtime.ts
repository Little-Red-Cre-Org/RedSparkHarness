/** Service ports used by the Native Session query tools. */
import type { SessionQueryOperations } from '@redspark/rsh-session-query/native'
import type { Session } from '@redspark/rsh-session/native'
import type { TurnBoundaryProjection } from '@redspark/rsh-native-agent/turn-boundary'

/** Services used by the shared workspace authorization and tool operations. */
export interface SessionQueryToolServices {
  readonly sessionQuery: SessionQueryOperations
  readonly sessionProjections: {
    stateOf(session: Session, key: 'turnBoundary'): TurnBoundaryProjection | undefined
  }
  readonly warn?: (message: string) => void
}

/** Exact Session and cancellation supplied by the Native tool call. */
export interface SessionQueryToolInvocation {
  readonly session: Session
  readonly signal: AbortSignal
}
