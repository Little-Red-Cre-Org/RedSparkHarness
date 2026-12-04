# Session References

English | [中文](session-reference.zh.md)

Host-backed file discovery plus structured cross-session reference requests and prepared message contexts. The [file-reference contract](../../Engine/context/file-reference) owns path-only completion records and grammar; the [session-reference contract](../../Engine/context/session-reference) defines canonical URIs, current-surface projection, tag-safe JSON and byte retention, stable errors, and the untrusted model prompt. Host adapters use these types instead of passing their UI mention syntax into the agent core.

Sources: [`rsh/Engine/context/file-reference/src/types.ts`](../../Engine/context/file-reference/src/types.ts) · [`rsh/Engine/context/session-reference/src/types.ts`](../../Engine/context/session-reference/src/types.ts)

## File candidates

`FileReferenceCandidate` is the path-only discovery result. The addressed agent supplies the working-directory scope; providers decide ranking and namespace access without reading file contents.

```ts type-equiv
/** One path-only completion candidate inside the target session cwd. */
interface FileReferenceCandidate {
  /** User-facing path accepted by normal prompts and filesystem tools. */
  path: string
  /** Directories keep completion open; files finish the mention. */
  kind: 'file' | 'directory'
}
```

Native Consumers use the exact active Agent and Session pair when requesting candidates; the Native Provider resolves that pair through the active-session owner and reads paths through the selected filesystem service.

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

Source: [`rsh/Engine/context/file-reference/src/native.ts`](../../Engine/context/file-reference/src/native.ts)

## Inputs and candidates

`SessionReferenceInput` is the host-independent selection. The id is authoritative; the label is display metadata carried into the snapshot.

```ts type-equiv
/** One source session selected by a host. */
interface SessionReferenceInput {
  /** Opaque source session identity. */
  sessionId: SessionId
  /** Optional user-facing mention label. */
  label?: string
}
```

`SessionReferenceCandidate` is host-facing discovery output. Its label uses the latest session title when present, and filtering searches that label alongside session id and cwd, never transcript text.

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

The [Web reference client](../../Programs/Web/client/ui-reference/README.md) builds canonical prompt mentions from the visible Session list.

```ts type-equiv
/** One discovery candidate carrying its canonical prompt mention. */
interface SessionReferenceMentionCandidate extends SessionReferenceCandidate {
  /** Canonical `@[label](dsh-session:…)` mention serialized into the prompt draft. */
  mention: string
}
```

## Prepared messages

The source record keeps `capturedThroughSeq` in the referenced Session’s original generation. `capturedFormatVersion` identifies that generation. Released v0 records omit it.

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

`NativeSessionReferenceOperations` prepares contexts for newly admitted canonical mentions through `NativeSessionQueryOperations`. `prepare` leaves the input messages unchanged and returns the contexts to append. `rewrite` is the separate normalization the headless consumer applies at the point it persists an admitted message: it replaces each parsed mention with its display label, so the durable transcript records the readable citation while `prepare` still saw the raw URI. The consumer appends the returned contexts through its existing Session writer; later history reconstruction reads those persisted context messages rather than resolving the historical URI again.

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

Source: [`rsh/Engine/context/session-reference/src/native.ts`](../../Engine/context/session-reference/src/native.ts)

## Errors

`SessionReferenceError.code` separates invalid configuration or input, self-reference, count limits, source-read failure, budget failure, and cancellation. Host protocols map these codes to their own error envelopes without inspecting prompt bytes.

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

## File completion

The Native `fileReferences` capability lists ranked, workspace-relative path candidates for the exact active Agent and Session. Host-driven clients call `fileReferences/list`, and can cancel a request when the input changes. The selected provider owns access, ranking, and invalidation. See the [discovery interface](../../Engine/context/file-reference/README.md).
