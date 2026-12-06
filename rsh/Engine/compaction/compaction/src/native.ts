/**
 * Native compaction service definition, durable events, checkpoint sources and
 * manual failure classes.
 * @module @redspark/rsh-compaction/native
 */

import type { CommandId } from '@redspark/rsh-commands/brand'
import { NativeScope } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-native-runtime'
import type { Session } from '@redspark/rsh-session/native'
import type { CompactionTrigger } from './errors.ts'
import type { CompactionResult } from './types.ts'

export type { CompactionResult } from './types.ts'
export { CompactionId } from './brand.ts'
export { compactCheckpointSource, isCompactCheckpointSource } from './checkpoint.ts'
export type { CompactionCheckpointSource } from './checkpoint.ts'
export { toolPairingBalancedAfter, toolPairingBalancedBefore } from './tool-pairing.ts'
export { ManualCompactionError } from './errors.ts'
export type { CompactionTrigger, ManualCompactionErrorCode } from './errors.ts'

/**
 * Exact live Session access a native compaction Provider writes through. A
 * Program's active Session owner satisfies it; every append uses the Program's
 * sole retained writer and `flush()` is its durability barrier.
 */
export interface NativeCompactionOwner {
  readonly session: Session
  /** False after the Program closes writer admission; appends then fail loudly. */
  readonly writerAvailable: boolean
  readonly append: Session['append']
  /**
   * Persist tracked appends through the Program's writer.
   * @returns completion of the durability barrier.
   */
  flush(): Promise<void>
}

/**
 * Native compaction Definition. A Provider owns trigger policy, retention and
 * summarization; a successful run replaces one balanced surface span with one
 * checkpoint `user/message` inside a durable `compaction/start`/`compaction/end`
 * bracket that is also the Session compaction lock.
 */
export interface NativeCompactionOperations {
  /**
   * Consider automatic compaction inside the owner's open turn.
   * @param owner - exact live Session owner with an open turn.
   * @param trigger - normal pressure or provider-confirmed context overflow.
   * @param signal - turn cancellation forwarded to summarization.
   * @returns the latest committed result, or `null` when no compaction was needed or possible.
   */
  compactIfNeeded(owner: NativeCompactionOwner, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null>
  /**
   * Compact one useful span below the automatic threshold between turns. The
   * caller supplies an owner whose idle Session operation excludes new turns.
   * @param owner - exact live Session owner without an open turn.
   * @param signal - cancellation scoped to this request.
   * @param sourceCommandId - initiating human command, when present.
   * @returns the durably flushed result, or `null` when no safe useful span exists.
   * @throws {@link ManualCompactionError} for expected busy, changed-span,
   * summarization, commit-stage or persistence failures; an aborted request
   * preserves its abort reason.
   */
  compactNow(owner: NativeCompactionOwner, signal: AbortSignal, sourceCommandId?: CommandId): Promise<CompactionResult | null>
  /**
   * Skip automatic pressure compaction, overflow recovery, and manual compaction for one scope and its descendants.
   * @param scope - preset or Agent scope that must not replace history.
   * @returns removal of this exact exemption.
   */
  exempt(scope: NativeScope): () => void
  /**
   * Skip the pre-step pressure check while the caller owns that check for one Session.
   * `compactIfNeeded`, overflow recovery, and manual compaction stay available.
   * @param session - exact Session whose next admission checks are held.
   * @returns removal of this hold. A second hold remains until its own removal.
   */
  holdAutomaticPressure(session: Session): () => void
  /**
   * Run the provider's existing step-boundary pressure policy.
   * Automatic compaction that is off, a missing context window, or a non-abort
   * pressure failure returns `null` and leaves the turn running. Overflow recovery
   * stays on `compactIfNeeded`.
   * Disposing the Provider aborts this call and waits until it settles. That shutdown
   * does not commit the in-flight summary.
   * @param owner - exact live Session owner with an open turn.
   * @param signal - turn cancellation forwarded to summarization.
   * @returns the committed result, or `null` when the turn should continue without a replacement.
   */
  stepPressure(owner: NativeCompactionOwner, signal: AbortSignal): Promise<CompactionResult | null>
}

const publishedCompaction = new WeakMap<NativeScope, NativeCompactionOperations>()

/**
 * Publish the compaction Provider visible to the current Host scope.
 * Replacing the Provider releases the previous publication and installs its successor
 * without replacing the Session owner.
 * @param scope - Provider installation scope.
 * @param provider - current compaction Provider.
 * @returns removal of this exact publication.
 */
export function publishNativeCompactionProvider(scope: NativeScope, provider: NativeCompactionOperations): () => void {
  publishedCompaction.set(scope, provider)
  return () => { if (publishedCompaction.get(scope) === provider) publishedCompaction.delete(scope) }
}

/**
 * Read the nearest published compaction Provider.
 * @param scope - Agent or installation scope.
 * @returns the current Provider, or `undefined` when this scope has none.
 */
export function nativeCompactionProvider(scope: NativeScope): NativeCompactionOperations | undefined {
  for (let current: NativeScope | undefined = scope; current !== undefined; current = current.parent) {
    const provider = publishedCompaction.get(current)
    if (provider !== undefined) return provider
  }
  return undefined
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { compaction: NativeCompactionOperations }
}
