# 会话引用

[English](session-reference.md) | 中文

由 Host 支撑的文件发现，以及结构化的跨会话引用请求与准备后的消息上下文。[文件引用约定](../../Engine/context/file-reference)负责仅含路径的补全记录与语法；[会话引用约定](../../Engine/context/session-reference)定义规范 URI、当前表层投影、标签安全的 JSON 与字节保留、稳定错误和不可信的模型提示词。宿主适配器使用这些类型，而不会把各自 UI 的提及语法传入 agent（智能体）核心。

来源：[`rsh/Engine/context/file-reference/src/types.ts`](../../Engine/context/file-reference/src/types.ts) · [`rsh/Engine/context/session-reference/src/types.ts`](../../Engine/context/session-reference/src/types.ts)

## 文件候选项

`FileReferenceCandidate` 是仅含路径的发现结果。被寻址的 agent 提供工作目录范围；提供方负责排序和命名空间访问，但不会读取文件内容。

```ts type-equiv
/** One path-only completion candidate inside the target session cwd. */
interface FileReferenceCandidate {
  /** User-facing path accepted by normal prompts and filesystem tools. */
  path: string
  /** Directories keep completion open; files finish the mention. */
  kind: 'file' | 'directory'
}
```

Native 消费方请求候选时会使用确切的活动 Agent 与 Session；Native 提供方通过活动会话 owner 解析这对身份，并通过所选文件系统服务读取路径。

```ts type-equiv
/** Path-only candidates from the exact active Agent and Session workspace. */
interface NativeFileReferenceOperations {
  /**
   * List deterministic path candidates without reading file contents.
   * @param agent - exact Native Agent whose scope is consuming the candidates.
   * @param session - exact live Session whose cwd bounds discovery.
   * @param query - path text following `@` or `@"`.
   * @param signal - caller cancellation.
   * @returns ranked workspace-relative file and directory candidates.
   * @throws when the exact Agent and Session do not have a live owner.
   */
  list(agent: NativeAgent, session: Session, query: string, signal: AbortSignal): Promise<FileReferenceCandidate[]>
}
```

来源：[`rsh/Engine/context/file-reference/src/native.ts`](../../Engine/context/file-reference/src/native.ts)

## 输入与候选项

`SessionReferenceInput` 是与宿主无关的选择。id 具有权威性；label 是随快照携带的显示元数据。

```ts type-equiv
/** One source session selected by a host. */
interface SessionReferenceInput {
  /** Opaque source session identity. */
  sessionId: SessionId
  /** Optional user-facing mention label. */
  label?: string
}
```

`SessionReferenceCandidate` 是面向宿主的发现输出。存在最新会话标题时，它的 label 使用该标题；筛选搜索该 label 以及 session id 和 cwd，绝不搜索 transcript（文本记录）。

```ts type-equiv
/** One host-facing candidate from exact session metadata. */
interface SessionReferenceCandidate {
  /** Opaque source session identity. */
  sessionId: SessionId
  /** Latest log-backed title, falling back to the opaque session id. */
  label: string
  /** Source session working directory, when recorded. */
  cwd?: string
  /**
   * True when {@link SessionReferenceCandidate.cwd} is recorded and equals the
   * requesting agent's. Hosts that only surface a distinguishing location
   * read this instead of comparing paths they never received.
   */
  sameWorkspace: boolean
  /** Source session creation time in Unix epoch milliseconds. */
  createdAt: number
}
```

[Web 引用客户端](../../Programs/Web/client/ui-reference/README.zh.md) 使用可见的 Session 列表生成规范提示词 mention。

```ts type-equiv
/** One discovery candidate carrying its canonical prompt mention. */
interface SessionReferenceMentionCandidate extends SessionReferenceCandidate {
  /** Canonical `@[label](dsh-session:…)` mention serialized into the prompt draft. */
  mention: string
}
```

## 准备后的消息

准备过程保留可读的当前消息内容，并最多返回一个聚合上下文。其持久 source 记录会把 `capturedThroughSeq` 保留为被引用 Session 原始 generation 中的坐标，绝不会把它重新解释为所在 Session 的 seq。`capturedFormatVersion` 记录该 generation；缺失表示已发布格式 v0。

```ts type-equiv
/** Durable source session, cited event seqs, and snapshot facts for prepared cross-session context. */
interface SessionReferenceSource {
  kind: 'session-reference'
  /** Material lifted out of another session's log (`recall` context form). */
  form: 'recall'
  version: 1
  references: {
    sessionId: string
    label: string
    /** Source Session format generation; absence identifies version 0. */
    capturedFormatVersion?: number
    capturedThroughSeq: OptionalSessionSeq
    compacted: boolean
    originalMessages: number
    retainedMessages: number
    omittedMessages: number
    omittedBytes: number
    truncated: boolean
    inputIndex: number
  }[]
}
```

```ts type-equiv
/** Direct message content and optional referenced-session context. */
interface PreparedReferencedMessage {
  /** A clone of the direct message content supplied to preparation. */
  content: ContentBlock[]
  /** Aggregated untrusted snapshot, absent when the message has no references. */
  additionalContext?: UserMessage
}
```

`NativeSessionReferenceOperations` 通过 `NativeSessionQueryOperations` 为新准入的规范 mention 准备上下文，但不会修改输入消息。Native headless 消费方通过既有 Session writer 将返回的上下文与输入一起追加；之后的历史重建会读取已持久化上下文消息，而不会再次解析历史 URI。

```ts type-equiv
/** Native read-only context preparation over the exact session query owner. */
interface NativeSessionReferenceOperations {
  /**
   * Prepare durable untrusted contexts for newly admitted user messages without rewriting inputs.
   * The caller appends them through its existing Session writer; cancellation or failure waits for
   * started reads and spills to settle before preparation rejects.
   */
  prepare(session: Session, inputs: readonly UserMessage[], signal: AbortSignal): Promise<readonly UserMessage[]>
  /**
   * Replace each canonical mention with its display label, leaving the reference ids in
   * the accompanying context the caller appends.
   * @param inputs - newly admitted user messages.
   * @returns the same messages with mentions normalized for durable storage.
   */
  rewrite(inputs: readonly UserMessage[]): readonly UserMessage[]
}
```

来源：[`rsh/Engine/context/session-reference/src/native.ts`](../../Engine/context/session-reference/src/native.ts)

## 错误

`SessionReferenceError.code` 区分无效配置或输入、自引用、数量限制、源读取失败、预算失败和取消。宿主协议会把这些 code 映射到各自的错误封装，无需检查提示词字节。

```ts type-equiv
/** Stable failure codes exposed to host adapters. */
type SessionReferenceErrorCode =
  | 'SESSION_REFERENCE_INVALID_CONFIG'
  | 'SESSION_REFERENCE_INVALID_REFERENCE'
  | 'SESSION_REFERENCE_SELF_REFERENCE'
  | 'SESSION_REFERENCE_TOO_MANY'
  | 'SESSION_REFERENCE_READ_FAILED'
  | 'SESSION_REFERENCE_BUDGET_EXCEEDED'
  | 'SESSION_REFERENCE_CANCELLED'
```

## 文件补全

Native `fileReferences` 能力针对确切的活跃 Agent 和会话列出经排序的工作区相对路径候选。宿主驱动的客户端调用 `fileReferences/list`，可在输入变化时取消请求。所选提供方负责访问、排序和失效。参见[发现接口](../../Engine/context/file-reference/README.zh.md)。
