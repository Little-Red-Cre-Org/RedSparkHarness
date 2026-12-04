/** In-memory Native owners with an optional replaceable persistence test double. */
import { SESSION_FORMAT_VERSION, Session, SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader, type SessionId } from '@redspark/rsh-session/native'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution/active-session-protocol'
import { NativeSessionProjectionRegistry } from '@redspark/rsh-session-projection/native'
import { createNativeSessionQueryRuntime, createNativeSessionQuerySource, type NativeSessionQueryRuntimeOptions, type NativeSessionQuerySource } from '../src/native.ts'

interface SessionFixtureOptions {
  readonly meta?: Partial<SessionHeader>
  readonly seed?: readonly SessionEvent[]
  readonly inheritedEventCount?: SessionLogOffset
}

/** Own the runtime, captured event journals, and selected persistence binding for one test. */
export function createQueryFixture(options: NativeSessionQueryRuntimeOptions = {}) {
  const journals = new Map<Session, SessionEvent[]>()
  const releases = new Map<Session, () => void>()
  const active = { owners: () => [] } as unknown as NativeActiveSessionOperations
  let binding: ReturnType<NativeSessionQuerySource['persistenceBinding']> = { identity: {} }
  const sessionProjections = new NativeSessionProjectionRegistry()
  const source: NativeSessionQuerySource = {
    persistenceBinding: () => binding,
    liveOwners: () => [...journals].map(([session, events]) => ({
      sessionId: session.id,
      session,
      header: session.header,
      inheritedEventCount: session.inheritedEventCount,
      capturedEventCount: SessionLogOffset(events.length),
      ownerToken: session,
      async readEvents(count, signal) {
        signal?.throwIfAborted()
        return events.slice(0, count)
      },
    })),
  }
  const sessions = {
    create(id: SessionId, config: SessionFixtureOptions = {}): Session {
      const session = Session.create(id, config.seed, {
        version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false, ...config.meta,
      }, config.inheritedEventCount)
      const journal: SessionEvent[] = []
      for (let sequence = 0; sequence < session.seq; sequence += 1) {
        const event = session.eventAt(SessionSeq(sequence))
        if (event === undefined) throw new Error('missing Native fixture event')
        journal.push(event)
      }
      journals.set(session, journal)
      sessionProjections.created(session)
      releases.set(session, session.onAppend((event) => {
        journal.push(event)
        sessionProjections.driveEvent(session, event)
      }))
      return session
    },
  }
  const runtime = createNativeSessionQueryRuntime(source, { projections: sessionProjections, ...options })
  return {
    sessions,
    source,
    sessionQuery: runtime.operations,
    sessionProjections,
    usePersistence(persistence: NativeSessionPersistenceOperations): () => void {
      const selected = createNativeSessionQuerySource(active, persistence).persistenceBinding()
      binding = selected
      return () => { if (binding === selected) binding = { identity: {} } }
    },
    async close(): Promise<void> {
      try { await runtime.close() } finally {
        for (const release of releases.values()) release()
        releases.clear()
        journals.clear()
        sessionProjections.dispose()
      }
    },
  }
}
