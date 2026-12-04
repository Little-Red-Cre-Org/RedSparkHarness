/** Validates todo snapshots against their committed Session turn. */
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { SessionSeq, type Session, type SessionEvent } from '@redspark/rsh-session/native'
import { validateTodos } from './todo-core.ts'
import type {} from './todo-types.ts'

const PACKAGE_NAME = '@redspark/rsh-tool-todo'

function checkWrite(event: SessionEvent, open: boolean, fail: InvariantFailure): void {
  if (event.type !== 'todo/write') return
  if (!open) fail('todo/write appended outside any open turn')
  validateTodos(event.data.todos, fail)
}

/** Validate existing and newly attached Session owners, and guard their todo writes.
 * @param invariants - selected invariant registry.
 * @param activeSessions - exact Program Session owners.
 * @returns awaited removal of the observers and their append guards.
 */
export const registerInvariant = (invariants: NativeInvariantRegistry,
  activeSessions: NativeActiveSessionOperations): Promise<() => Promise<void>> =>
  invariants.register(PACKAGE_NAME, (host, fail) => {
    const tracked = new Map<NativeActiveSessionOwner, () => void>()
    const watch = (owner: NativeActiveSessionOwner): void => {
      if (tracked.has(owner)) return
      const { session } = owner
      let open = false
      let seen = 0
      const advance = (log: Session): void => {
        for (; seen < log.seq; seen += 1) {
          // oxlint-disable-next-line typescript/no-deprecated -- Read only the committed suffix without copying the log.
          const event = log.eventAt(SessionSeq(seen))
          if (event === undefined) return fail('accepted Session event is missing')
          if (event.type === 'turn/start') open = true
          if (event.type === 'turn/end') open = false
          checkWrite(event, open, fail)
        }
      }
      advance(session)
      tracked.set(owner, session.onBeforeAppend((event) => {
        if (event.type !== 'todo/write') return
        advance(session)
        checkWrite(event, open, fail)
      }))
    }
    host.own(() => { for (const release of tracked.values()) release(); tracked.clear() })
    host.own(activeSessions.onDetached((owner) => {
      tracked.get(owner)?.()
      tracked.delete(owner)
    }))
    host.own(activeSessions.onAttached((owner) => { watch(owner) }))
    for (const owner of activeSessions.owners()) watch(owner)
  })
