/**
 * The JSONL provider's session storage runtime: its concrete write/read
 * handle with a per-handle mutation chain and bookkeeping for one active writer per Session. Deliberately
 * provider-local: the persistence seam exposes only the service and handle
 * contracts, and the shared contract suites pin equivalent observable
 * behavior across providers.
 * @module
 */

import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset } from '@redspark/rsh-session/native'
import {
  assertContiguous,
  SessionAlreadyExistsError,
  materializeAppendBatch,
  SessionAlreadyOwnedError,
  SessionHandleClosedError,
  SessionPersistenceNotFoundError,
  SessionPersistenceRevision,
  SessionReadOnlyError,
} from '@redspark/rsh-session-persistence/native'
import type {
  SessionAccess,
  SessionHandle,
  SessionHandleAppendOptions,
  SessionHandleFlushOptions,
  SessionHandleReadOptions,
  SessionHandleReadResult,
} from '@redspark/rsh-session-persistence/native'
import type { SessionWriteLease } from './lease.ts'

/** The file-storage primitives the handle drives on its owning service. */
export interface JsonlHandleStorage {
  /** Append encoded lines; `isMaterialized` selects create-vs-extend publication. */
  persistBatch(
    header: SessionHeader,
    events: readonly SessionEvent[],
    isMaterialized: boolean,
    inheritedEventCount: SessionLogOffset,
  ): Promise<void>
  /** Materialize the header-only artifact for an explicitly flushed empty session. */
  persistHeader(header: SessionHeader, inheritedEventCount: SessionLogOffset): Promise<void>
  /** Truncate a torn physical tail before the first new append lands. */
  truncateTornTail(header: SessionHeader, truncateTo: number): Promise<void>
  /** Resolve the current-generation artifact path, or `undefined` when absent. */
  resolveCurrentLog(id: SessionId, signal?: AbortSignal): Promise<string | undefined>
  /** Read and validate the stored log at `path`, including its established event aliasing state. */
  readStoredLog(path: string, expectedId: SessionId, signal?: AbortSignal): Promise<SessionHandleReadResult>
  /** Whether the id is still a created-but-unmaterialized session here. */
  hasPendingSession(id: SessionId): boolean
  /** Acquire the session's cross-process write lock in its artifact directory. */
  acquireWriteLease(header: SessionHeader): Promise<SessionWriteLease>
  /** Drop the handle's bookkeeping on close. */
  releaseHandle(handle: JsonlSessionHandle, materialized: boolean): void
}

/** Mutable per-handle log state; a write handle is its session's single mutator. */
export interface StorageHandleState {
  /** The stored next-seq (the logical end this handle knows). */
  cursor: number
  /** Original physical Session directory identity; a recreated same-id directory cannot replace it. */
  directoryIdentity?: string
  /** Whether the session has a durable artifact yet. */
  materialized: boolean
  /** Torn-tail truncation point, consumed by the first new append. */
  tornTruncateTo?: number | undefined
  /** Complete events recovered from the torn final frame; the first mutation rewrites them durably. */
  recoveredTail?: SessionEvent[] | undefined
  /** Exact fork-inherited prefix length stored with the log; `0` when unseeded. */
  inheritedEventCount: SessionLogOffset
  /** The validated stored prefix from a write open, served to reads until the first append. */
  primed?: SessionHandleReadResult | undefined
}

/**
 * The JSONL session handle. Mutations serialize on a per-handle promise
 * chain; reads re-scan the artifact on demand and never observe a shorter log
 * than a prior read on this handle. Routed live events buffer in a bounded
 * window and drain through the same chain as explicit appends.
 */
export class JsonlSessionHandle implements SessionHandle {
  private chain: Promise<unknown> = Promise.resolve()
  private closing: Promise<void> | undefined
  private observedLength = 0
  /** Routed live events awaiting their batching deadline (persistence-owned copies). */
  /** Set when a drain failed; the automatic timer stays quiet until the next drain. */

  constructor(
    private readonly storage: JsonlHandleStorage,
    readonly id: SessionId,
    readonly header: SessionHeader,
    readonly access: SessionAccess,
    private readonly state: StorageHandleState,
    /** The cross-process write lock; a create handle acquires it lazily at first materialization. */
    private lease?: SessionWriteLease,
  ) {}

  /** Exact fork-inherited prefix length stored with this session's log. */
  get inheritedEventCount(): SessionLogOffset {
    return this.state.inheritedEventCount
  }

  /**
   * Read a slice of the valid contiguous logical log; see the seam contract.
   * @param offset - first logical seq to include (default 0).
   * @param length - maximum events returned (default: the rest).
   * @param options - optional cancellation.
   * @returns a slice carrying the aliasing state established by its producer.
   */
  async read(offset = 0, length = Number.MAX_SAFE_INTEGER, options?: SessionHandleReadOptions): Promise<SessionHandleReadResult> {
    // Closed-handle refusal precedes argument validation: a closed handle
    // rejects SessionHandleClosedError regardless of the arguments.
    this.assertOpen('read')
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new TypeError(`read offset must be a non-negative safe integer, got ${String(offset)}`)
    }
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new TypeError(`read length must be a non-negative safe integer, got ${String(length)}`)
    }
    options?.signal?.throwIfAborted()
    let result: SessionHandleReadResult
    const primed = this.state.primed
    if (primed !== undefined) {
      if (this.access === 'write') {
        result = this.readPrimed(primed, offset, length)
      } else {
        const currentPath = await this.storage.resolveCurrentLog(this.id, options?.signal)
        if (currentPath === undefined) {
          result = this.readPrimed(primed, offset, length)
        } else {
          this.state.primed = undefined
          result = await this.readCurrent(currentPath, offset, length, options?.signal)
        }
      }
    } else if (this.access === 'write' && !this.state.materialized) {
      result = { eventState: 'detached', events: [] }
    } else {
      const currentPath = await this.storage.resolveCurrentLog(this.id, options?.signal)
      if (currentPath !== undefined) {
        result = await this.readCurrent(currentPath, offset, length, options?.signal)
      } else if (this.storage.hasPendingSession(this.id)) {
        result = { eventState: 'detached', events: [] }
      } else {
        throw new SessionPersistenceNotFoundError(this.id)
      }
    }
    return result
  }

  /** Read one slice from the prepared historical prefix retained by this handle. */
  private readPrimed(source: SessionHandleReadResult, offset: number, length: number): SessionHandleReadResult {
    this.observedLength = Math.max(this.observedLength, source.events.length)
    return { eventState: source.eventState, events: source.events.slice(offset, offset + length) }
  }

  /** Read one current physical generation and enforce this handle's monotonic view. */
  private async readCurrent(
    path: string,
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<SessionHandleReadResult> {
    if (this.state.directoryIdentity !== undefined) {
      const identity = await stat(dirname(path), { bigint: true })
      if (`${identity.dev}:${identity.ino}` !== this.state.directoryIdentity) {
        throw new Error('Session read handle directory identity changed')
      }
    }
    const source = await this.storage.readStoredLog(path, this.id, signal)
    if (this.state.directoryIdentity !== undefined) {
      const identity = await stat(dirname(path), { bigint: true })
      if (`${identity.dev}:${identity.ino}` !== this.state.directoryIdentity) {
        throw new Error('Session read handle directory identity changed during read')
      }
    }
    if (source.events.length < this.observedLength) {
      throw new Error(`session "${this.id}": stored log shrank below a previously observed prefix (${source.events.length} < ${this.observedLength})`)
    }
    this.observedLength = source.events.length
    return {
      eventState: source.eventState,
      events: source.events.slice(offset, offset + length),
    }
  }

  /**
   * Durably append a contiguous batch; see the seam contract.
   * @param events - the contiguous batch in seq order.
   * @param options - optional cancellation observed before the write starts.
   */
  async append(events: readonly SessionEvent[], options?: SessionHandleAppendOptions): Promise<void> {
    this.assertOpen('append')
    // Validate and deep-snapshot the batch HERE, before queueing behind the
    // chain, so the checked value is exactly the value persisted.
    const batch = materializeAppendBatch(events)
    return this.run('append', async () => {
      options?.signal?.throwIfAborted()
      await this.persistContiguous(batch)
    })
  }

  /**
   * Durability barrier; materializes the artifact when nothing has been
   * appended yet, so an explicitly flushed empty session survives this process.
   * @param options - optional cancellation observed before the barrier starts.
   */
  flush(options?: SessionHandleFlushOptions): Promise<void> {
    return this.run('flush', async () => {
      options?.signal?.throwIfAborted()
      if (this.access !== 'write') throw new SessionReadOnlyError(this.id, 'flush')
      if (this.state.materialized) return // appends are durable on resolution
      await this.ensureLease()
      await this.storage.persistHeader(this.header, this.state.inheritedEventCount)
      this.state.materialized = true
    })
  }

  /**
   * Join accepted mutations and release the kernel lock and in-process write claim.
   * @returns idempotent, uncancellable settlement of the release.
   */
  close(): Promise<void> {
    return this.closing ??= (async () => {
      await this.chain
      try {
        await this.lease?.release()
      } finally {
        this.storage.releaseHandle(this, this.state.materialized)
      }
    })()
  }

  /** `await using` support: delegates to {@link close}. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  /** The shared durable-append body: contiguity, ownership, torn-tail repair, storage write, state advance. */
  private async persistContiguous(batch: readonly SessionEvent[]): Promise<void> {
    if (this.access !== 'write') throw new SessionReadOnlyError(this.id, 'append')
    if (batch.length === 0) return
    await this.ensureLease()
    assertContiguous(this.id, batch, this.state.cursor)
    // Commit any pending torn-tail repair first, clearing each step's state
    // only once it lands so a failed step retries on the next mutation:
    // truncate the torn bytes, then durably rewrite the complete events
    // recovered from them (already counted in the primed cursor).
    if (this.state.tornTruncateTo !== undefined) {
      await this.storage.truncateTornTail(this.header, this.state.tornTruncateTo)
      this.state.tornTruncateTo = undefined
    }
    if (this.state.recoveredTail !== undefined) {
      if (this.state.recoveredTail.length > 0) {
        await this.storage.persistBatch(this.header, this.state.recoveredTail, this.state.materialized, this.state.inheritedEventCount)
      }
      this.state.recoveredTail = undefined
    }
    await this.storage.persistBatch(this.header, batch, this.state.materialized, this.state.inheritedEventCount)
    this.state.materialized = true
    this.state.cursor += batch.length
    this.state.primed = undefined
    this.observedLength = this.state.cursor
  }

  /**
   * Hold the cross-process write lock before this session's first durable
   * write. An open write handle holds it from construction; a create handle
   * acquires it here — immediately before the first log bytes publish — and
   * keeps it through close even when materialization then fails, so a
   * materializing session stays exclusively owned across retries.
   */
  private async ensureLease(): Promise<void> {
    this.lease ??= await this.storage.acquireWriteLease(this.header)
  }

  /** Serialize one operation onto the chain without the closed-handle refusal (drain-from-close). */
  private enqueueChain(op: () => Promise<void>): Promise<void> {
    const next = this.chain.then(op)
    this.chain = next.catch(() => {})
    return next
  }

  /** Serialize one public mutating operation onto this handle's chain. */
  private async run(operation: string, op: () => Promise<void>): Promise<void> {
    this.assertOpen(operation)
    return this.enqueueChain(async () => {
      this.assertOpen(operation)
      return op()
    })
  }

  private assertOpen(operation: string): void {
    if (this.closing !== undefined) throw new SessionHandleClosedError(this.id, operation)
  }
}

/** One created-but-unmaterialized session tracked in this process only. */
export interface PendingSession {
  readonly header: SessionHeader
  readonly revision: SessionPersistenceRevision
  /** Exact fork-inherited prefix length supplied at create. */
  readonly inheritedEventCount: SessionLogOffset
}

/**
 * The JSONL backend's in-process bookkeeping: the single active writer per
 * session id (holding each write claim), the open-handle set the
 * teardown sweep closes, and the created-but-unmaterialized sessions this
 * process can already observe.
 */
export class JsonlBackendTracker {
  /** Every open handle; teardown closes what remains. */
  readonly openHandles = new Set<SessionHandle>()
  /** `null` marks a claim whose handle is still being constructed. */
  private readonly writers = new Map<SessionId, JsonlSessionHandle | null>()
  private readonly pending = new Map<SessionId, PendingSession>()
  private counter = 0
  private readonly mutations = new Set<SessionId>()
  private readonly openingReads = new Map<SessionId, number>()

  /** @param name - backend label used in in-memory revision tokens and teardown errors. */
  constructor(private readonly name: string) {}

  /** Reserve a read admission across its asynchronous construction.
   * @param id - exact requested Session.
   * @returns disposer releasing the construction reservation.
   */
  reserveRead(id: SessionId): () => void {
    this.assertNotMutating(id)
    this.openingReads.set(id, (this.openingReads.get(id) ?? 0) + 1)
    return () => {
      const count = (this.openingReads.get(id) ?? 1) - 1
      if (count === 0) this.openingReads.delete(id)
      else this.openingReads.set(id, count)
    }
  }
  /** Reserve physical mutation only with no accepted or constructing handles.
   * @param id - exact stored Session.
   * @returns disposer releasing mutation admission.
   */
  claimMutation(id: SessionId): () => void {
    this.assertNotMutating(id)
    if (this.writers.has(id) || this.openingReads.has(id) || [...this.openHandles].some(handle => handle.id === id)) {
      throw new SessionAlreadyOwnedError(id)
    }
    this.mutations.add(id)
    return () => { this.mutations.delete(id) }
  }
  private assertNotMutating(id: SessionId): void {
    if (this.mutations.has(id)) throw new SessionAlreadyOwnedError(id)
  }

  /**
   * Claim write ownership and record the created session as pending, making
   * it observable to this process before it materializes. Before
   * materialization this registration is the only guard — session ids do not
   * collide across processes, and no durable artifact exists for another
   * process to open; the handle takes the cross-process lock at its first
   * materializing write.
   * @param header - the validated detached header.
   * @param inheritedEventCount - the exact fork-inherited prefix length.
   * @throws {SessionAlreadyExistsError} when a concurrent create or an open
   *   write handle holds the id — for create, the duplicate is the fact.
   */
  registerCreated(header: SessionHeader, inheritedEventCount: SessionLogOffset): void {
    this.assertNotMutating(header.id)
    if (this.writers.has(header.id)) throw new SessionAlreadyExistsError(header.id)
    this.writers.set(header.id, null)
    this.pending.set(header.id, {
      header,
      revision: SessionPersistenceRevision(`memory:${this.name}:${++this.counter}`),
      inheritedEventCount,
    })
  }

  /**
   * Claim write ownership for an existing session.
   * @param id - the session to claim.
   * @throws {SessionAlreadyOwnedError} when an active write handle exists.
   */
  claimWrite(id: SessionId): void {
    this.assertNotMutating(id)
    if (this.writers.has(id)) throw new SessionAlreadyOwnedError(id)
    this.writers.set(id, null)
  }

  /**
   * Roll a failed write open back.
   * @param id - the session whose claim is dropped.
   */
  releaseClaim(id: SessionId): void {
    this.writers.delete(id)
  }

  /**
   * The pending entry for a created-but-unmaterialized session, if any.
   * @param id - the session to look up.
   * @returns the pending header and in-memory revision.
   */
  pendingOf(id: SessionId): PendingSession | undefined {
    return this.pending.get(id)
  }

  /**
   * Whether this process still tracks a created-but-unmaterialized session.
   * @param id - the session to test.
   * @returns true while the pending entry exists.
   */
  hasPending(id: SessionId): boolean {
    return this.pending.has(id)
  }

  /**
   * Iterate the pending sessions for listing.
   * @returns the pending entries, keyed by session id.
   */
  pendingEntries(): IterableIterator<[SessionId, PendingSession]> {
    return this.pending.entries()
  }

  /**
   * Drop a pending entry once the session materialized durably.
   * @param id - the session that reached durable storage.
   */
  materialized(id: SessionId): void {
    this.pending.delete(id)
  }

  /**
   * Track an open handle and its write claim for teardown.
   * @param handle - the just-constructed handle.
   * @returns the same handle, for construction-site chaining.
   */
  adopt(handle: JsonlSessionHandle): JsonlSessionHandle {
    this.openHandles.add(handle)
    if (handle.access === 'write') this.writers.set(handle.id, handle)
    return handle
  }

  /**
   * Release one handle's bookkeeping on close. A write handle drops its
   * ownership claim; a creator that never materialized leaves nothing behind —
   * the session never existed.
   * @param handle - the closing handle.
   * @param materialized - whether the session reached durable storage.
   */
  release(handle: JsonlSessionHandle, materialized: boolean): void {
    this.openHandles.delete(handle)
    if (handle.access !== 'write') return
    this.writers.delete(handle.id)
    if (!materialized) this.pending.delete(handle.id)
  }

  /**
   * Drain and flush every active write handle — the service-wide durability
   * barrier behind `SessionPersistence.flush`.
   * @throws {AggregateError} naming each session whose flush failed; the
   *   remaining handles still flush.
   */
  async flushAll(): Promise<void> {
    const errors: unknown[] = []
    for (const writer of [...this.writers.values()]) {
      if (writer === null) continue // a claim mid-construction routes nothing yet
      try {
        await writer.flush()
      } catch (error: unknown) {
        // A closed handle has already drained all accepted mutations.
        if (error instanceof SessionHandleClosedError) continue
        errors.push(error)
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, `${this.name} flush failed`)
  }

  /** Close every open handle and report all release failures after all handles settle. */
  async closeAll(): Promise<void> {
    const errors: unknown[] = []
    for (const handle of [...this.openHandles]) {
      try {
        await handle.close()
      } catch (error: unknown) {
        errors.push(error)
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, `${this.name} dispose failed`)
  }
}
