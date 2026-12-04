/** Durable title-citation checks for the exact Session owner. */
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import type { SessionEvent, SessionSeq } from '@redspark/rsh-session/native'
import type { SessionTitleEvent } from './facts.ts'

function validate(event: SessionTitleEvent, events: readonly SessionEvent[], fail: InvariantFailure): void {
  const { source, messageSeqs } = event.data
  if ((messageSeqs.length === 0) !== (source.kind === 'user')) {
    fail(`session/title event ${event.seq} with source "${source.kind}" must ${source.kind === 'user'
      ? 'cite no message seqs' : 'cite at least one message seq'}; got ${messageSeqs.length}`)
  }
  const seen = new Set<SessionSeq>()
  for (const seq of messageSeqs) {
    if (!Number.isSafeInteger(seq) || seq < 0) fail(`session/title event ${event.seq} has an invalid message seq ${seq}`)
    if (seen.has(seq)) fail(`session/title event ${event.seq} repeats message seq ${seq}`)
    seen.add(seq)
    const cited = seq < event.seq ? events[seq] : undefined
    if (cited?.type !== 'user/message' || cited.data.source.kind !== 'user') {
      fail(`session/title event ${event.seq} message seq ${seq} must name an earlier human user/message`)
    }
  }
}

/**
 * Check persisted and newly admitted titles against their cited human messages.
 * @param invariants - selected Native diagnostics registry.
 * @param activeSessions - exact Session owners whose events are checked.
 * @returns removal of registry observers and append guards.
 */
export function registerInvariant(
  invariants: NativeInvariantRegistry,
  activeSessions: NativeActiveSessionOperations,
): Promise<() => Promise<void>> {
  return invariants.register('@redspark/rsh-session-title', (host, fail) => {
    const watched = new Map<NativeActiveSessionOwner, () => void>()
    const attach = (owner: NativeActiveSessionOwner): void => {
      if (watched.has(owner)) return
      const session = owner.session
      // oxlint-disable-next-line typescript/no-deprecated -- Check the resident prefix before installing its append guard.
      const history = session.snapshotEvents()
      for (const event of history) if (event.type === 'session/title') validate(event, history, fail)
      watched.set(owner, session.onBeforeAppend((event, prior) => {
        if (event.type === 'session/title') validate(event, prior, fail)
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
