/** Package-owned durable goal-stream invariants. @module @redspark/rsh-goal/invariant */

import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import type { SessionEvent } from '@redspark/rsh-session/native'
import { applyGoalEvent, emptyGoalFoldState } from './fold.ts'
import type { GoalFoldState } from './fold.ts'

const PACKAGE_NAME = '@redspark/rsh-goal'

/** Apply one event through the strict goal decoder and attribute failures. */
function applyChecked(state: GoalFoldState, event: SessionEvent, fail: InvariantFailure): void {
  try {
    applyGoalEvent(state, event)
  } catch (error) {
    /* v8 ignore next -- the strict goal decoder throws Error instances */
    const message = error instanceof Error ? error.message : String(error)
    fail(`session event ${event.seq} violates the durable goal stream: ${message}`)
  }
}

/**
 * Validate the sequence of durable Goal transitions and admitted Goal rounds.
 * @param invariants - selected Native diagnostics registry.
 * @param activeSessions - exact owner registry for the participating Sessions.
 * @returns removal of owner observers and append guards.
 */
export function registerInvariant(
  invariants: NativeInvariantRegistry,
  activeSessions: NativeActiveSessionOperations,
): Promise<() => Promise<void>> {
  return invariants.register(PACKAGE_NAME, (host, fail) => {
    const watched = new Map<NativeActiveSessionOwner, () => void>()
    const attach = (owner: NativeActiveSessionOwner): void => {
      if (watched.has(owner)) return
      const session = owner.session
      const initial = emptyGoalFoldState()
      // oxlint-disable-next-line typescript/no-deprecated -- Read the resident prefix before installing its append guard.
      for (const event of session.snapshotEvents()) applyChecked(initial, event, fail)
      watched.set(owner, session.onBeforeAppend((event, prior) => {
        if (event.type !== 'goal/change' && (event.type !== 'user/message' || event.data.source.kind !== 'goal')) return
        const candidate = emptyGoalFoldState()
        for (const previous of prior) applyChecked(candidate, previous, fail)
        applyChecked(candidate, event, fail)
      }))
    }
    host.own(() => {
      for (const release of watched.values()) release()
      watched.clear()
    })
    host.own(activeSessions.onAttached((owner) => { attach(owner) }))
    host.own(activeSessions.onDetached((owner) => {
      watched.get(owner)?.()
      watched.delete(owner)
    }))
    for (const owner of activeSessions.owners()) attach(owner)
  })
}
