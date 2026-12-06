# Compaction

English | [中文](compaction.zh.md)

The Native compaction service comprises the [service definition](../../Engine/compaction/compaction/README.md), a Provider such as [compaction-basic](../../Engine/compaction/compaction-basic/README.md), and the [`/compact` command](../../Engine/compaction/command-compact/README.md). The Provider replaces an older conversation span through the Program’s active Session owner.

Source: [`rsh/Engine/compaction/compaction/src/types.ts`](../../Engine/compaction/compaction/src/types.ts)

## The `compaction/*` session events

Compaction extends [`SessionEventMap`](session.md) with log-only transaction and pricing events. The summary reaches the model as a replacement `user/message` with `surfaceOp: { op: 'replace', startSeq, endSeq }`.

| Event | Payload | Role |
|---|---|---|
| `compaction/start` | `{ compactionId, sourceCommandId?, turn }` | acquires the log-recorded lock; a number identifies the open automatic turn, while `null` identifies a standalone manual attempt |
| `compaction/summary` | `{ compactionId, sourceCommandId?, summary, rawOutput?, llmStreamCall?, shadowedRange, shadowedSeqs, shadowedTokenCount, provider, model, maxTokens?, usage? }` | the safe summary projection, optional complete provider output and usage, an `llmStreamCall: true` marker when producing the result consumed exactly one call through the selected model stream (which requires complete `rawOutput`), the shadowed surface-boundary pair (`start`/`end` seqs — a position span, not a numeric interval), the shadowed seqs in surface order, the estimated token count, and the summarize call's envelope (`provider`, `model`, plus its generation cap when one applied) — logged so the one-shot request is reconstructable from log + code (the reconstructability Agent Note); unmarked `rawOutput` does not identify the call path |
| `compaction/end` | `{ compactionId, sourceCommandId?, turn, error? }` | releases the lock with the same numeric-or-null owner (`error` records an unsuccessful attempt) |

The lock brackets the **whole** operation: `compaction/start` is appended first, then summarization, the `compaction/summary` record, and the `user/message` replacement all land, and only then `compaction/end`. Releasing the lock last turns a crash mid-operation into a detectable orphaned lock (a `compaction/start` with no matching `compaction/end`) rather than a `compaction/end` that falsely claims compaction finished.

The markers are lock time points, not an exclusive container. An unrelated idle injection can appear between a standalone manual start and end while summarization is pending. The manual path revalidates only its selected positional span, so that injected context survives after the replacement checkpoint. A live unmatched start blocks every entry point; an unmatched start before a newer `session/end-seed` is stale evidence from a prior lifecycle and is ignored.

## `CompactionResult`

What a successful compaction returns to its caller: the bookkeeping-event seqs, safe summary projection, shadowed range and seqs, and estimated token count.

```ts type-equiv
/** Result of a successful compaction operation. */
interface CompactionResult {
  /** Stable identity shared by this compaction's complete durable lifecycle. */
  compactionId: CompactionId
  /** Human command that initiated this compaction, when it was manual. */
  sourceCommandId?: CommandId
  /** The seq of the appended `compaction/start` event. */
  startSeq: SessionSeq
  /** The seq of the appended `compaction/summary` event. */
  summarySeq: SessionSeq
  /** The seq of the appended `compaction/end` event. */
  endSeq: SessionSeq
  /** The summary content blocks produced by the backend. */
  summary: ContentBlock[]
  /**
   * The surface-boundary pair that was shadowed: the seqs of the first
   * (`start`) and last (`end`) surface nodes of the replaced range. A
   * surface-POSITION span, not a numeric seq interval — after a prior replace
   * lands a fresh high-seq summary node at an older range's position, `start`
   * can be GREATER than `end`. {@link CompactionResult.shadowedSeqs} is the
   * authoritative set of shadowed nodes, in surface order.
   */
  shadowedRange: { start: SessionSeq; end: SessionSeq }
  /** The seqs of all shadowed surface nodes, in surface order. */
  shadowedSeqs: SessionSeq[]
  /** Estimated token count of the shadowed content. */
  shadowedTokenCount: number
}
```

## The service

Automatic callers state why policy is running; implementations may treat confirmed overflow more aggressively than ordinary pressure.

```ts type-equiv
/** Why automatic policy is asking a backend to consider compaction. */
type CompactionTrigger = 'pressure' | 'context-overflow'
```

`compactIfNeeded(owner, trigger, signal)` considers automatic pressure or overflow inside an open turn. `compactNow(owner, signal, sourceCommandId?)` uses the idle Session operation, returns `null` if there is no useful span, and flushes the standalone attempt before queued prompts can derive from its new surface. Backends create the replacement source with `compactCheckpointSource(compactionId, sourceCommandId?)` and forward cancellation to the summarizer.

Expected manual failures use `ManualCompactionErrorCode`:

```ts type-equiv
/** Expected failure classes for an explicit idle-session compaction request. */
type ManualCompactionErrorCode =
  | 'busy'
  | 'cancelled'
  | 'changed'
  | 'summary'
  | 'commit'
  | 'persistence'
```

`changed` and `summary` leave the conversation surface unchanged but still close and persist the failed attempt in the log. `commit` may follow partial mutation; `persistence` means the in-memory bracket closed but its flush failed. Cancellation remains separate and throws the exact abort reason after required cleanup.

The Provider checks pressure in Native pre-step admission. After pressure or canonical context overflow qualifies, it optionally [prunes oversized tool results](../../Engine/compaction/compaction-tool-result-pruner/README.md) and remeasures through the token meter. Model execution retries overflow only when the surface replacement generation advances, including when pruning lands before a later summary failure. The cuts preserve tool-call/result pairs, allowing older steps of a long open turn to compact.

The Service Definition exports `toolPairingBalancedBefore(session, seq)` and `toolPairingBalancedAfter(session, seq)` for the tool-call/result pairing checks before and after a seq. Both validate current surface membership and reject missing seqs and orphan results; the [package contract](../../Engine/compaction/compaction/README.md#tool-pairing-boundaries) defines their cache behavior.

## Native Definition

The service types are available from `@redspark/rsh-compaction` and `@redspark/rsh-compaction/native`. The Program retains the sole Session writer. A diagnostic composition can register the [compaction invariant](../../Engine/compaction/compaction/README.md#runtime-invariants).

```ts type-equiv
/**
 * Exact live Session access a native compaction Provider writes through. A
 * Program's active Session owner satisfies it; every append uses the Program's
 * sole retained writer and `flush()` is its durability barrier.
 */
interface NativeCompactionOwner {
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
```

```ts type-equiv
/**
 * Native compaction Definition. A Provider owns trigger policy, retention and
 * summarization; a successful run replaces one balanced surface span with one
 * checkpoint `user/message` inside a durable `compaction/start`/`compaction/end`
 * bracket that is also the Session compaction lock.
 */
interface NativeCompactionOperations {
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
```

## Tool-result pruning outcomes

The optional tool-result pruning service reports each durable content replacement and the aggregate Unicode-code-point reduction. Its public result types live in [`compaction-tool-result-pruner/src/types.ts`](../../Engine/compaction/compaction-tool-result-pruner/src/types.ts).

```ts type-equiv
/** Cited source event and size accounting for one landed surface replacement. */
interface PrunedEntry {
  /** Full-fidelity tool-result event shadowed by the replacement. */
  readonly originalSeq: SessionSeq
  /** Newly appended pruned tool-result event. */
  readonly replacementSeq: SessionSeq
  /** Tool call shared by the original and replacement. */
  readonly callId: ToolCallId
  /** Original text size in Unicode code points. */
  readonly charsBefore: number
  /** Replacement text size in Unicode code points. */
  readonly charsAfter: number
}
```

```ts type-equiv
/** Aggregate outcome of one stable-surface pruning pass. */
interface PruneResult {
  /** Replacements in the snapshotted surface order. */
  readonly pruned: readonly PrunedEntry[]
  /** Total Unicode code points removed across replacements. */
  readonly charsRemoved: number
}
```
