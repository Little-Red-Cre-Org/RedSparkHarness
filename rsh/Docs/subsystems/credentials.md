# User Credentials

English | [中文](credentials.zh.md)

The credential seam of [dsh-credentials](../../Modules/Official/credentials/credentials) keeps secrets out of configuration: settings sections and Native profiles carry *references* (environment-variable names), providers such as [dsh-credentials-local](../../Modules/Official/credentials/credentials-local) own the values, and consumers resolve a reference once per operation — the LLM adapters resolve once per model request, so a rotated credential reaches the very next request without any restart. One seam-wide rule binds every provider: an empty stored value is absent everywhere.

Source: [`rsh/Modules/Official/credentials/credentials/src/native.ts`](../../Modules/Official/credentials/credentials/src/native.ts)

## Identity

A reference names one credential as a POSIX-style environment-variable name. The brand prevents callers from mixing credential references with other strings passed between packages or processes; construction validates the shell-identifier syntax.

```ts type-equiv
/** Nominal reference to one credential: a POSIX-style environment-variable name. */
type CredentialRef = Branded<'CredentialRef'>
```

## Resolution

`resolve(ref)` returns the value with the provider-defined source layer that supplied it, or `undefined` while unconfigured. Consumers re-resolve at each operation and never cache across operations — that per-operation read is the hot-update mechanism.

```ts type-equiv
/** A resolved secret and the provider-defined source that supplied it. */
interface NativeResolvedCredential {
  readonly value: string
  readonly source: string
}
```

## Description

`describe(ref)` answers configuration surfaces without ever exposing a value: whether the reference resolves, from which layer, and whether `set` would currently succeed. The local provider reports a reference supplied by the live process environment as `writable: false` — a write would appear to succeed while resolution kept returning the shadowing value, so the seam rejects it and the UI can render the reference read-only up front.

```ts type-equiv
/**
 * Source and writability facts for one reference, safe for configuration UIs —
 * never the value. The view has no slot a value could ride in, which is what
 * lets the whole read half cross the Remote wire.
 */
interface CredentialInfo {
  /** Whether resolving the reference would currently return a value. */
  configured: boolean
  /** Source layer currently supplying the value; absent while unconfigured. */
  source?: string
  /** Whether the active provider can write this reference. */
  writable: boolean
}
```

## Change commits

`credentials/reference-updated (ref)` fires after a committed change to a provider-managed source — a `set`, an `unset`, or an external edit observed in storage. Ambient process-environment changes are not observable and never emit. Consumers do not need the event (they re-resolve per operation); it exists for configuration surfaces refreshing a "configured" badge.

## Native Host service

Native Host consumers receive record changes from the `credentials` Provider selected for their scope. `onRecordUpdated` passes only the branded key after the Provider commits its updated snapshot; the callback runs synchronously, but returned asynchronous work does not delay the credential write. A disposer closes admission and waits for callbacks already in progress, so consumers register it with `context.effect` and call it outside the callback. This service notification is separate from the Cordis event below.

Credential providers also store owner-private JSON metadata by `CredentialKey`. Metadata does not resolve as a credential, appear in `listRecords`, or emit record-update events. A provider may reconcile a legacy record and metadata under one lock, retiring the record only after it verifies the durable metadata value.

```ts type-equiv
/** Service implemented by a native credential Provider. */
interface NativeCredentials {
  resolve(ref: CredentialRef): Promise<NativeResolvedCredential | undefined>
  describe(ref: CredentialRef): Promise<CredentialInfo>
  set(ref: CredentialRef, value: string): Promise<void>
  unset(ref: CredentialRef): Promise<void>
  readRecord(key: CredentialKey): Promise<CredentialRecord | undefined>
  /**
   * Read owner-private JSON metadata kept outside enumerable credential records.
   * @param key - owner-scoped address.
   * @returns the JSON value, or `undefined` while absent.
   */
  readMetadata(key: CredentialKey): Promise<unknown>
  /**
   * Read-decide-replace owner-private JSON metadata under the Provider's write lock.
   * Returning `undefined` leaves the current value unchanged.
   * @param key - owner-scoped address.
   * @param mutate - decides the next JSON value from the current one.
   * @param options - `signal` is checked before mutation begins; once it begins the value is committed.
   * @returns the committed value, or the unchanged current value.
   */
  modifyMetadata(
    key: CredentialKey,
    mutate: (current: unknown) => Promise<unknown>,
    options?: NativeCredentialWriteOptions,
  ): Promise<unknown>
  /**
   * Reconcile a legacy record and metadata value under the shared file lock.
   * Metadata is written and read back before the legacy record is removed; the two writes are not
   * one atomic transaction.
   * @param key - address shared by the old record and new metadata value.
   * @param migrate - validates detached metadata and legacy values; sibling records are detached copies read from the same locked snapshot.
   * @param options - checked when its queued operation starts, before lock acquisition; aborting
   *   afterward does not stop migration.
   * @returns the verified metadata value.
   */
  migrateRecordToMetadata(
    key: CredentialKey,
    migrate: (
      current: unknown,
      legacy: CredentialRecord | undefined,
      readRecord: (key: CredentialKey) => CredentialRecord | undefined,
    ) => Promise<CredentialMetadataMigration>,
    options?: NativeCredentialWriteOptions,
  ): Promise<unknown>
  describeRecord(key: CredentialKey): Promise<NativeCredentialRecordInfo>
  listRecords(): Promise<readonly NativeCredentialRecordEntry[]>
  /**
   * Receive a committed record change from this selected Provider instance.
   * The Provider invokes the listener synchronously after a durable write or
   * removal, or after adopting an observed external change. Asynchronous
   * listener work does not delay the operation. Listener failures are logged
   * and contained; the disposer stops later delivery and drains admitted work.
   * @param listener - callback receiving the changed record address, never its payload.
   * @returns an idempotent disposer; call it outside the listener so it cannot await itself.
   */
  onRecordUpdated(listener: (key: CredentialKey) => void | Promise<void>): () => Promise<void>
  /**
   * Read-decide-replace one record under the Provider's write queue.
   * @param key - record address.
   * @param mutate - decides the next record from the current one; undefined keeps it.
   * @param options - `signal` is checked when the queued write starts, before
   *   reading; once `mutate` begins the write always commits. A queued write
   *   rejects with the signal's reason and writes nothing.
   * @returns the committed record, or the unchanged current one.
   */
  modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
    options?: NativeCredentialWriteOptions,
  ): Promise<CredentialRecord | undefined>
  /**
   * Remove one record under the Provider's write queue.
   * @param key - record address.
   * @param options - `signal` is checked inside the queue before the removal commits;
   *   `when` decides against the record as it stands inside the queue, so a later write is never removed.
   */
  deleteRecord(key: CredentialKey, options?: NativeCredentialDeleteOptions): Promise<void>
}
```

Source: [`rsh/Modules/Official/credentials/credentials/src/native.ts`](../../Modules/Official/credentials/credentials/src/native.ts)

## Authorization attempts

The [Native authorization Provider](../../Modules/Official/credentials/authorization/README.md) admits interactive sign-in flows. Each attempt holds its credential key until it and its writes finish. The `authorization/settled` event carries the key, outcome, and released attempt id for settings refresh and diagnostics.
