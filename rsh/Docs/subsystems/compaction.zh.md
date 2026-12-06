# 压缩（compaction）

[English](compaction.md) | 中文

Native 压缩服务由[服务定义](../../Engine/compaction/compaction/README.zh.md)、[compaction-basic](../../Engine/compaction/compaction-basic/README.zh.md) 等 Provider 以及 [`/compact` 命令](../../Engine/compaction/command-compact/README.zh.md)组成。Provider 通过 Program 当前的 Session 所有者替换较早的对话片段。

源码：[`rsh/Engine/compaction/compaction/src/types.ts`](../../Engine/compaction/compaction/src/types.ts)

## `compaction/*` 会话事件

压缩通过声明合并向 [`SessionEventMap`](session.zh.md) 添加仅写入日志的事务与计量事件。摘要通过带有 `surfaceOp: { op: 'replace', startSeq, endSeq }` 的替换用 `user/message` 进入模型请求。

| 事件 | 载荷 | 作用 |
|---|---|---|
| `compaction/start` | `{ compactionId, sourceCommandId?, turn }` | 获取日志记录的锁；数字标识尚未结束的自动轮次，`null` 标识独立手动尝试 |
| `compaction/summary` | `{ compactionId, sourceCommandId?, summary, rawOutput?, llmStreamCall?, shadowedRange, shadowedSeqs, shadowedTokenCount, provider, model, maxTokens?, usage? }` | 安全摘要投影、可选的完整提供方输出与 usage、生成结果时恰好通过选定的模型流 发起一次调用所带的 `llmStreamCall: true` 标记（此时必须提供完整的 `rawOutput`）、被遮蔽的 surface 边界对（`start`/`end` seq——位置跨度，而非数值区间）、按 surface 顺序排列的被遮蔽 seq、估算 token 数，以及摘要调用的 envelope（`provider`、`model`，若有生成上限则还包括该上限）——写入日志后，该一次性请求可由日志 + 代码重建（见可重建性 Agent Note）；未带标记的 `rawOutput` 并不能判定调用路径 |
| `compaction/end` | `{ compactionId, sourceCommandId?, turn, error? }` | 使用相同的数字或 `null` 归属值释放锁（`error` 记录失败尝试） |

锁括住**整个**操作：先追加 `compaction/start`，然后执行摘要生成、写入 `compaction/summary` 记录与 `user/message` 替换，最后才追加 `compaction/end`。最后释放锁意味着操作中途崩溃会表现为可检测的遗留锁（有 `compaction/start` 而无匹配的 `compaction/end`），而非一个虚假声称压缩已完成的 `compaction/end`。

这些标记表示锁的时间点，而不是排他的容器。摘要等待期间，不相关的空闲注入可以出现在独立的手动 start 与 end 之间。手动路径只重新验证所选位置 span，因此替换检查点之后仍保留该注入上下文。活动的未匹配 start 会阻塞所有入口点；较新 `session/end-seed` 之前的未匹配 start 是先前生命周期留下的陈旧证据，会被忽略。

## `CompactionResult`

成功压缩向调用方返回：记账事件 seq、安全摘要投影、被遮蔽的范围与 seq，以及估算 token 数。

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

## 服务

自动调用方会说明策略为何运行；实现可以比普通压力更激进地处理已确认的溢出。

```ts type-equiv
/** Why automatic policy is asking a backend to consider compaction. */
type CompactionTrigger = 'pressure' | 'context-overflow'
```

`compactIfNeeded(owner, trigger, signal)` 在打开的轮次内检查自动压力或溢出。`compactNow(owner, signal, sourceCommandId?)` 使用空闲 Session 操作，在无可压缩片段时返回 `null`，并在后续排队的提示词读取新呈现层前持久化独立的压缩尝试。后端用 `compactCheckpointSource(compactionId, sourceCommandId?)` 创建替换来源，并将取消信号传给摘要器。

预期的手动失败使用 `ManualCompactionErrorCode`：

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

`changed` 和 `summary` 保持会话表层不变，但仍会闭合失败尝试并将其持久化到日志。`commit` 可能发生在部分变更之后；`persistence` 表示内存中的标记对已闭合，但 flush 失败。取消独立于这些失败，并在完成必要清理后抛出原始 abort 原因。

Provider 在 Native 步骤准入前检查压力。压力或规范化的上下文溢出满足条件后，它可先[裁剪超大的工具结果](../../Engine/compaction/compaction-tool-result-pruner/README.zh.md)再通过 token 计量器重新测量。模型执行只在呈现层替换代次推进后才重试溢出，裁剪成功后摘要失败也适用。切分点保留工具调用和结果的配对，因此可压缩长轮次中已完成的较早步骤。

该 Service Definition 导出 `toolPairingBalancedBefore(session, seq)` 与 `toolPairingBalancedAfter(session, seq)`，用于检查 seq 之前与之后的工具调用/结果配对。两者都会验证当前 surface 成员关系，并拒绝缺失的 seq 与遗留结果；[包约定](../../Engine/compaction/compaction/README.zh.md#tool-pairing-boundaries)定义其缓存行为。

## 原生 Definition

可从 `@redspark/rsh-compaction` 和 `@redspark/rsh-compaction/native` 导入服务类型。Program 保留唯一的 Session 写入方。诊断组合可注册[压缩不变量](../../Engine/compaction/compaction/README.zh.md#runtime-invariants)。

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

## 工具结果剪枝产出

可选的工具结果剪枝服务会报告每次持久内容替换以及 Unicode code point 的总减少量。其公开结果类型位于 [`compaction-tool-result-pruner/src/types.ts`](../../Engine/compaction/compaction-tool-result-pruner/src/types.ts)。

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
