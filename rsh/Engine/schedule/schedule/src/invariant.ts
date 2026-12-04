/** Validate the owned Schedule suffix before attaching and appending. */
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import { SessionLogOffset, type SessionEvent } from '@redspark/rsh-session/native'
import { foldScheduleEvents, ScheduleLogError } from './domain.ts'

const PACKAGE_NAME = '@redspark/rsh-schedule'

function validate(events: readonly SessionEvent[], inherited: SessionLogOffset, fail: InvariantFailure): void {
  try {
    foldScheduleEvents(events, inherited)
  } catch (error: unknown) {
    if (!(error instanceof ScheduleLogError)) throw error
    fail(error.message)
  }
}

/**
 * Validate resident and prospective Schedule events using the Session's fork cut.
 * @param invariants - selected Native diagnostics registry.
 * @param sessions - registry owning the active Sessions.
 * @returns release of owner observers and append guards.
 */
export function registerInvariant(
  invariants: NativeInvariantRegistry,
  sessions: NativeActiveSessionOperations,
): Promise<() => Promise<void>> {
  return invariants.register(PACKAGE_NAME, (host, fail) => {
    const watched = new Map<NativeActiveSessionOwner, () => void>()
    const attach = (owner: NativeActiveSessionOwner): void => {
      if (watched.has(owner)) return
      const inherited = SessionLogOffset(owner.inheritedEventCount)
      // oxlint-disable-next-line typescript/no-deprecated -- Check the resident log before observing prospective appends.
      validate(owner.session.snapshotEvents(), inherited, fail)
      watched.set(owner, owner.session.onBeforeAppend((event, prior) => {
        if (event.type === 'schedule/change') validate([...prior, event], inherited, fail)
      }))
    }
    host.own(() => {
      for (const release of watched.values()) release()
      watched.clear()
    })
    host.own(sessions.onAttached((owner) => { attach(owner) }))
    host.own(sessions.onDetached((owner) => { watched.get(owner)?.(); watched.delete(owner) }))
    for (const owner of sessions.owners()) attach(owner)
  })
}
