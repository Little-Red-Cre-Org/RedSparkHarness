/** Package-owned invariants for DeepSeek session-log acceptance watermarks. */

import { SessionSeq } from '@redspark/rsh-session/native'
import type { Session, SessionEvent } from '@redspark/rsh-session/native'
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import type {} from './types.ts'

const PACKAGE_NAME = '@redspark/rsh-session-log-deepseek'

/** Validate one acceptance watermark against its containing event and session. */
function validateDeliveryAccepted(session: Session, event: SessionEvent<'session-log-deepseek/delivery-accepted'>, fail: InvariantFailure): void {
  const { sessionId, throughSeq } = event.data
  const acceptedFormatVersion = event.data.sessionFormatVersion ?? 0
  if (!Number.isSafeInteger(acceptedFormatVersion)
    || acceptedFormatVersion < 0
    || Object.is(acceptedFormatVersion, -0)) {
    fail(
      'session-log-deepseek/delivery-accepted sessionFormatVersion must be a non-negative safe integer'
      + `, got ${String(acceptedFormatVersion)}`,
    )
  }
  if (acceptedFormatVersion !== session.header.version) return
  const inherited = session.header.parentSession !== undefined
    && !session.isOwnSeq(event.seq)
  if (sessionId !== session.id && !inherited) {
    fail('a non-inherited session-log-deepseek/delivery-accepted event must name its containing session')
  }
  let acceptedSeq: ReturnType<typeof SessionSeq>
  try {
    acceptedSeq = SessionSeq(throughSeq)
  } catch {
    fail(`session-log-deepseek/delivery-accepted throughSeq must identify an earlier event, got ${throughSeq} at seq ${event.seq}`)
  }
  if (acceptedSeq >= event.seq) {
    fail(`session-log-deepseek/delivery-accepted throughSeq must identify an earlier event, got ${throughSeq} at seq ${event.seq}`)
  }
}

/**
 * Check current-format watermarks on existing and newly attached active Sessions.
 * @param invariants - selected diagnostic registry.
 * @param activeSessions - exact active Session owners.
 * @returns removal and drain of the owned append guards.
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
      const validate = (event: SessionEvent): void => {
        if (event.type === 'session-log-deepseek/delivery-accepted') validateDeliveryAccepted(session, event, fail)
      }
      // oxlint-disable-next-line typescript/no-deprecated -- Validate the resident history before guarding appends.
      for (const event of session.snapshotEvents()) validate(event)
      watched.set(owner, session.onBeforeAppend(validate))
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
