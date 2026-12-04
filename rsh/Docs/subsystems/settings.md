# User Settings

English | [中文](settings.zh.md)

[dsh-settings](../../Modules/Official/settings/settings) manages one user document organized by namespace. Resolution applies schema defaults, installation config, and the user section in that order. [dsh-settings-file](../../Modules/Official/settings/settings-file) persists the raw document and reloads outside edits. Consumers register a resolver, read accepted values, and observe changes through [Native Settings](../../Core/settings/settings-definition/src/native.ts).

## Native Host

The [Native Settings declarations](../../Core/settings/settings-definition/src/native.ts) define `NativeSettingsService`, implemented by the Provider in [dsh-settings](../../Modules/Official/settings/settings/src/native.ts). `NativeSettings.register(namespace, base, resolve, validateWrite, presentation)` becomes available after its Provider loads the document. The returned owner scope reads a deep-frozen value, merges or replaces only its raw user section, accepts an optional expected revision, watches valid resolved changes and unregisters on disposal. Native watcher callbacks run serially per callback in commit order; their sync throws and async rejections are logged. A watcher disposer skips queued invocations, and Host teardown waits for started callbacks. The [file Provider](../../Modules/Official/settings/settings-file/src/native.ts) reads and writes the same YAML/JSON document under a cross-process lock; `llm-pi-ai` consumes its namespace on the next model request.

Native configuration UI exposure is opt-in through `presentation`. `describe()` returns only active registrations with presentation metadata; its descriptor carries the serialized schema, redacted resolved/base/user values, secret paths and presence, active credential references, apply timing and user-section revision. `mutate(namespace, ops, expectedRevision)` applies path edits to that user section in one revision-checked commit. A caller must send edits rather than reconstruct a whole section from its redacted view. The Service accepts a `set` on a non-secret array field's parent path, subject to the owner validator; this can replace the whole array with a different length or order. Edits that descend through array indices must use existing indices; they cannot create gaps or unset an array entry. The Service rejects edits to schema-declared secrets or replacement of an ancestor that contains one. Separately, the JSON editor refuses array resizing or row reordering and emits path edits only while array length and row order stay unchanged.

```ts type-equiv
/** When a namespace's changes take effect for its owner. */
type SettingsApplies = 'live' | 'restart'
```

```ts type-equiv
/** Raw per-namespace overrides in the Settings document. */
type NativeSettingsSection = Record<string, unknown>
```

```ts type-equiv
/** Storage commits a complete document against its latest durable revision. */
interface NativeSettingsStorage {
  /** Read the complete persisted settings document. @returns the stored raw sections. */
  load(): Promise<NativeSettingsSection>
  /**
   * Commit a document update against the latest persisted version.
   * @param update - transforms the latest raw document.
   * @returns the committed raw document.
   */
  persist(update: (document: NativeSettingsSection) => NativeSettingsSection): Promise<NativeSettingsSection>
  /** Local document a user may open in a text editor; absent when storage has no such file. */
  readonly documentPath?: string
}
```

```ts type-equiv
/** Optional metadata needed before a registration is exposed to Native UI. */
interface NativeSettingsPresentation {
  /** Live schema whose JSON and role metadata describe this registration. */
  readonly schema: { toJSON(): unknown }
  /** When the owner applies changes; defaults to `live`. */
  readonly applies?: SettingsApplies
}
```

```ts type-equiv
/** One redacted registration exposed to a Native settings page. */
interface NativeSettingsDescriptor {
  /** Owning Settings namespace. */
  readonly namespace: string
  /** Serialized schema without defaults. */
  readonly schema: unknown
  /** Redacted resolved values. */
  readonly value: unknown
  /** Redacted composition base. */
  readonly base: unknown
  /** Redacted stored user overrides. */
  readonly user: unknown
  /** When the owner applies changes. */
  readonly applies: SettingsApplies
  /** Secret paths and whether each hidden value is currently present. */
  readonly secrets: readonly { readonly path: string[]; readonly set: boolean }[]
  /** Active credential references. */
  readonly credentialRefs: readonly string[]
  /** Revision of the stored user section. */
  readonly revision: number
}
```

```ts type-equiv
/** One path-addressed change to a registered namespace's raw user section. */
type NativeSettingsPathOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] }
```

```ts type-equiv
/** Resolved namespace owner with writes restricted to its raw user section. */
interface NativeSettingsScope<T> {
  /** Read the current resolved namespace value. @returns the frozen value. */
  get(): T
  /** Current persisted revision of this namespace's user section. */
  readonly revision: number
  /**
   * Merge changes into this namespace's user section.
   * @param patch - raw user-section fields to merge.
   * @param expectedRevision - required current revision.
   * @returns a promise settled after persistence and resolved-value publication.
   *   Watcher callbacks run asynchronously and are drained at service disposal.
   */
  update(patch: NativeSettingsSection, expectedRevision?: number): Promise<void>
  /**
   * Replace this namespace's user section.
   * @param section - complete raw user section.
   * @param expectedRevision - required current revision.
   * @returns a promise settled after persistence and resolved-value publication.
   *   Watcher callbacks run asynchronously and are drained at service disposal.
   */
  replace(section: NativeSettingsSection, expectedRevision?: number): Promise<void>
  /**
   * Observe committed resolved values serially in commit order. The disposer
   * prevents queued callbacks from starting; a started callback settles
   * normally, and service disposal waits for started callbacks to finish.
   * @param callback - receives the next and previous resolved values.
   * @returns a disposer that stops queued and future callbacks from starting.
   */
  watch(callback: (next: T, previous: T) => void | Promise<void>): () => void
  /** Stop observing and release this registered namespace. */
  dispose(): void
}
```

```ts type-equiv
/** State service implemented by the selected Native Settings Provider. */
interface NativeSettingsService {
  /**
   * Load persisted state before namespace owners register.
   * @returns a promise settled when the document is ready.
   */
  start(): Promise<void>
  /**
   * Register one namespace owner.
   * @param namespace - lowercase namespace identifier.
   * @param base - composition values beneath stored user overrides.
   * @param resolve - validates and resolves the effective section.
   * @param validateWrite - optionally rejects a candidate before persistence.
   * @param presentation - metadata required for Native UI exposure.
   * @returns an owner scope for reads, updates, observation, and disposal.
   */
  register<const Namespace extends string, T>(
    namespace: Namespace & SettingsNamespaceInput<Namespace>,
    base: NativeSettingsSection,
    resolve: (value: NativeSettingsSection) => T,
    validateWrite?: (next: T, previous: T) => void,
    presentation?: NativeSettingsPresentation,
  ): NativeSettingsScope<T>
  /** Describe registrations exposed to Native configuration surfaces. @returns redacted descriptors. */
  describe(): NativeSettingsDescriptor[]
  /** Local settings document the Host may open for editing; absent when storage has none. */
  readonly documentPath?: string | undefined
  /**
   * Apply ordered path edits to a namespace's raw user section.
   * @param namespace - namespace to edit.
   * @param ops - ordered path operations.
   * @param expectedRevision - required current revision.
   * @returns a promise settled after persistence and resolved-value publication.
   *   Watcher callbacks run asynchronously and are drained at service disposal.
   */
  mutate<const Namespace extends string>(
    namespace: Namespace & SettingsNamespaceInput<Namespace>,
    ops: readonly NativeSettingsPathOp[], expectedRevision: number,
  ): Promise<void>
  /** Reload the stored document and publish valid resolved changes. @returns a promise settled after all work completes. */
  reload(): Promise<void>
  /** Drain writes and observers before releasing the service. @returns a promise settled after disposal. */
  dispose(): Promise<void>
}
```

## Identity

A namespace names one plugin-owned section of the user document. The brand prevents callers from mixing settings namespaces with other ids passed between packages or processes; construction validates lowercase kebab-case syntax. Literal API arguments are checked against this syntax at compile time, while dynamic strings and branded namespace ids remain accepted.

```ts type-equiv
/** Nominal id of one registered settings namespace. */
type SettingsNamespace = Branded<'SettingsNamespace'>
```

## Change commits

Owners observe valid resolved changes through `scope.watch()`. When a registered raw section changes, the service emits `settings/document-updated` with the namespace and its new revision. The event also fires when the resolved value stays equal because configuration pages need to refresh the stored overrides. A malformed external edit preserves the last accepted section and resolved value for that namespace.

## Browser account authorization

`AuthorizationEntryView` combines an enabled flow's identity and methods with credential metadata, never its payload. `AuthorizationFrame` carries started, notice, prompt, or settled events. Branded `AuthorizationAttemptId` and `AuthorizationPromptId` identify the live attempt and unanswered question; they are process-local, not durable Session ids. The settings controller's `authorizationKeys` selects which registered flows the browser may list and start. Closing the initiating stream is the only browser cancellation path; it withdraws that attempt and releases its pending questions before cleanup completes. Provider failures expose only fixed safe messages and allowlisted authorization codes while retaining the original cause on the Host.

## Native document operations

`SettingsDocumentOpenValue` confirms that `settings/openSettingsDocument` prepared the provider-owned document and handed it to the native text editor. `AgentPresetDirectoryOpenValue` reports either a completed native handoff or the resolved user-preset directory when desktop opening is unavailable. Neither operation accepts a browser-selected Host path.
