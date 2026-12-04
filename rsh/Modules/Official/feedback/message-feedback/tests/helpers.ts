import { NativeScope, type NativeContext } from '@redspark/rsh-native-runtime'
import { NativeAgentId } from '@redspark/rsh-native-agent'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import { createAssistantMessage, createUserMessage } from '@redspark/rsh-llm/native'
import type { MessageId } from '@redspark/rsh-llm/brand'
import { SessionLogOffset, SESSION_FORMAT_VERSION, Session, SessionId,
  type SessionEvent, type SessionHeader } from '@redspark/rsh-session/native'
import { SessionAlreadyExistsError, SessionHandleClosedError, SessionPersistenceNotFoundError,
  SessionPersistenceRevision, SessionReadOnlyError, type NativeSessionPersistenceOperations,
  type SessionAccess, type SessionHandle, type SessionPersistenceSnapshot } from '@redspark/rsh-session-persistence/native'
import type { NativeFeedbackCommit } from '@redspark/rsh-command-feedback/native-definition'
import type { NativeMessageFeedbackOperations } from '../src/native-definition.ts'
import { plugin } from '../src/native.ts'

export interface MessageFixture {
  readonly session: Session
  readonly userMessageId: MessageId
  readonly assistantMessageIds: readonly [MessageId, MessageId]
  readonly emptyAssistantMessageId: MessageId
}

/** Append one deterministic transcript used by target-validation tests. */
export function appendMessageFixture(session: Session): Omit<MessageFixture, 'session'> {
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const user = createUserMessage({
    content: [{ type: 'text', text: 'Question' }],
    source: { kind: 'user' },
  })
  session.append('user/message', user, { surfaceOp: 'append' })

  const first = createAssistantMessage({
    content: [{ type: 'text', text: 'First answer' }],
    source: { provider: 'test', model: 'test' },
  })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: first,
  }, { surfaceOp: 'append' })
  const second = createAssistantMessage({
    content: [{ type: 'text', text: 'Second answer' }],
    source: { provider: 'test', model: 'test' },
  })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: second,
  }, { surfaceOp: 'append' })
  const empty = createAssistantMessage({
    content: [],
    source: { provider: 'test', model: 'test' },
  })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: empty,
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  return {
    userMessageId: user.id,
    assistantMessageIds: [first.id, second.id],
    emptyAssistantMessageId: empty.id,
  }
}

/** Construct one cold persistence fixture without publishing a live Session. */
export function messageFixture(
  rawId: string,
  options: { readonly createdAt?: number; readonly cwd?: string } = {},
): MessageFixture {
  const id = SessionId(rawId)
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: options.createdAt ?? 1_700_000_000_000,
    isSeeded: false,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
  }
  const session = Session.create(id, [], header)
  return { session, ...appendMessageFixture(session) }
}

/** One stored session in the in-memory test backend. */
interface StoredSession {
  readonly meta: SessionHeader
  events: readonly SessionEvent[]
}

/** Minimal controllable persistence provider for service-level tests. */
class TestPersistence implements NativeSessionPersistenceOperations {
  readonly durable = new Map<SessionId, StoredSession>()
  readFailure: Error | undefined
  appendFailure: Error | undefined
  flushFailure: Error | undefined
  openCalls: SessionAccess[] = []
  closeCalls = 0
  appendCalls = 0
  statCalls = 0
  readCalls = 0
  onRead: (() => void | Promise<void>) | undefined
  onStat: (() => void | Promise<void>) | undefined

  async create(header: SessionHeader): Promise<SessionHandle> {
    if (this.durable.has(header.id)) throw new SessionAlreadyExistsError(header.id)
    const stored: StoredSession = { meta: header, events: [] }
    this.durable.set(header.id, stored)
    return this.handle(stored, 'write')
  }

  // Appends are durable on resolution here; nothing buffers, so the service-wide flush is a no-op.
  async flush(): Promise<void> {}

  async open(id: SessionId, access: SessionAccess): Promise<SessionHandle> {
    this.openCalls.push(access)
    const stored = this.durable.get(id)
    if (stored === undefined) throw new SessionPersistenceNotFoundError(id)
    return this.handle(stored, access)
  }

  async stat(id: SessionId): Promise<SessionPersistenceSnapshot | undefined> {
    this.statCalls += 1
    await this.onStat?.()
    const stored = this.durable.get(id)
    if (stored === undefined) return undefined
    return { header: stored.meta, revision: SessionPersistenceRevision(`test:${id}:${stored.events.length}`) }
  }

  async list(): Promise<SessionPersistenceSnapshot[]> {
    return [...this.durable.entries()].map(([id, stored]) => ({
      header: stored.meta,
      revision: SessionPersistenceRevision(`test:${id}:${stored.events.length}`),
    }))
  }

  private handle(stored: StoredSession, access: SessionAccess): SessionHandle {
    let closed = false
    const handle: SessionHandle = {
      id: stored.meta.id,
      header: stored.meta,
      inheritedEventCount: SessionLogOffset(0),
      access,
      read: async (offset = 0, length?: number) => {
        if (closed) throw new SessionHandleClosedError(stored.meta.id, 'read')
        this.readCalls += 1
        if (this.readFailure !== undefined) throw this.readFailure
        await this.onRead?.()
        const events = stored.events.filter(event => event.seq >= offset)
        return {
          eventState: 'detached',
          events: structuredClone(length === undefined ? events : events.slice(0, length)),
        }
      },
      append: async (events) => {
        if (closed) throw new SessionHandleClosedError(stored.meta.id, 'append')
        if (access !== 'write') throw new SessionReadOnlyError(stored.meta.id, 'append')
        if (this.appendFailure !== undefined) throw this.appendFailure
        this.appendCalls += 1
        stored.events = [...stored.events, ...events]
      },
      flush: async () => {
        if (closed) throw new SessionHandleClosedError(stored.meta.id, 'flush')
        if (access !== 'write') throw new SessionReadOnlyError(stored.meta.id, 'flush')
        if (this.flushFailure !== undefined) throw this.flushFailure
      },
      close: async () => { closed = true; this.closeCalls += 1 },
      [Symbol.asyncDispose]() { return handle.close() },
    }
    return handle
  }

  persist(session: Session): void {
    this.durable.set(session.id, { meta: session.header, events: [...session.snapshotEvents()] })
  }

  setDurable(stored: StoredSession): void {
    this.durable.set(stored.meta.id, stored)
  }
}

interface FeedbackHarnessContext {
  readonly messageFeedback: NativeMessageFeedbackOperations
  readonly sessions: {
    create(id: SessionId, options?: { meta?: Partial<SessionHeader> }): Session
    get(id: SessionId): Session | undefined
  }
  readonly commits: readonly NativeFeedbackCommit[]
  readonly activeSessions: NativeActiveSessionOperations
  onFlush(flush: (session: Session) => void | Promise<void>): void
}

export interface TestHarness<Persistence extends NativeSessionPersistenceOperations = TestPersistence> {
  readonly ctx: FeedbackHarnessContext
  readonly persistence: Persistence
  disposeFeedback(): Promise<void>
  dispose(): Promise<void>
}

/** Capture the Native feedback installation over a test-selected persistence provider. */
export function setupHarness(maxNoteBytes?: number): Promise<TestHarness>
export function setupHarness<Persistence extends NativeSessionPersistenceOperations>(
  maxNoteBytes: number, persistence: Persistence,
): Promise<TestHarness<Persistence>>
export async function setupHarness(
  maxNoteBytes = 64, persistence: NativeSessionPersistenceOperations = new TestPersistence(),
): Promise<TestHarness<NativeSessionPersistenceOperations>> {
  const scope = new NativeScope()
  const signal = new AbortController().signal
  const owners = new Map<SessionId, NativeActiveSessionOwner>()
  const active = {
    owners: () => [...owners.values()],
    owner: (agent: NativeActiveSessionOwner['agent'], session: Session) => {
      const owner = owners.get(session.id)
      return owner?.agent === agent && owner.session === session ? owner : undefined
    },
    onDetached: () => async () => {},
  } as unknown as NativeActiveSessionOperations
  let flush: ((session: Session) => void | Promise<void>) | undefined
  const commits: NativeFeedbackCommit[] = []
  let messageFeedback: NativeMessageFeedbackOperations | undefined
  let disposeFeedback: (() => Promise<void>) | undefined
  const activate = plugin.resolve({ maxNoteBytes })
  await activate({
    scope,
    signal,
    require: (key: string) => key === 'activeSessions' ? active : persistence,
    provide: (_key: string, service: NativeMessageFeedbackOperations) => { messageFeedback = service },
    own: (close: () => Promise<void>) => { disposeFeedback = close },
    events: {
      parallel: async (_scope: NativeScope, _event: string, commit: NativeFeedbackCommit) => {
        commits.push(commit)
      },
    },
  } as unknown as NativeContext)
  if (messageFeedback === undefined || disposeFeedback === undefined) throw new Error('feedback fixture did not activate')
  const release = disposeFeedback
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => closing ??= release()
  return {
    persistence, disposeFeedback: close, dispose: close,
    ctx: {
      messageFeedback,
      commits,
      activeSessions: active,
      onFlush(callback) { flush = callback },
      sessions: {
        create(id, options) {
          const session = Session.create(id, undefined, {
            version: SESSION_FORMAT_VERSION, id, createdAt: 1_700_000_000_000, isSeeded: false, ...options?.meta,
          })
          const owner = {
            agent: { id: NativeAgentId(id), scope },
            session,
            inheritedEventCount: session.inheritedEventCount,
            writerAvailable: true,
            invocation: 'root',
            append: session.append.bind(session),
            async readEvents(options?: { signal?: AbortSignal }) {
              options?.signal?.throwIfAborted()
              // oxlint-disable-next-line typescript/no-deprecated -- Test owner with an in-memory journal.
              return session.snapshotEvents()
            },
            async flush() {
              if (flush === undefined) throw new Error('test owner has no durability callback')
              await flush(session)
            },
            async readCommittedEvents(count: number) {
              const handle = await persistence.open(id, 'read')
              try {
                if (handle.header.createdAt !== session.header.createdAt) return []
                return (await handle.read(0, count)).events
              } finally {
                await handle.close()
              }
            },
          } as unknown as NativeActiveSessionOwner
          owners.set(id, owner)
          return session
        },
        get(id) { return owners.get(id)?.session },
      },
    },
  }
}
