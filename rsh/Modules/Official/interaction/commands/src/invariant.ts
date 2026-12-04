/** Validate command pairing and provenance in participating Session logs. */
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import type { SessionEvent } from '@redspark/rsh-session/native'

const PACKAGE_NAME = '@redspark/rsh-commands'

function validate(event: SessionEvent, prior: readonly SessionEvent[], fail: InvariantFailure): void {
  if (event.type === 'command/run') {
    if (prior.some(candidate => candidate.type === 'command/run' && candidate.data.commandId === event.data.commandId)) {
      fail(`command/run repeats commandId ${JSON.stringify(event.data.commandId)}`)
    }
    return
  }
  if (event.type !== 'command/done') return
  const id = event.data.commandId
  if (!prior.some(candidate => candidate.type === 'command/run' && candidate.data.commandId === id)
    || prior.some(candidate => candidate.type === 'command/done' && candidate.data.commandId === id)) {
    fail(`command/done ${JSON.stringify(id)} pairs no pending command/run in this log`)
  }
  const source = event.data.sourceEventSeq
  if (source === undefined) return
  const sourceEvent = prior[source]
  if (event.data.kind !== 'success' || !Number.isSafeInteger(source) || source < 0 || source >= event.seq
    || sourceEvent?.seq !== source || sourceEvent.type === 'command/run' || sourceEvent.type === 'command/done') {
    fail(`command/done ${JSON.stringify(id)} has invalid sourceEventSeq ${String(source)}`)
  }
}

/**
 * Check resident and prospective lifecycle records for exact pairing and provenance.
 * @param invariants - selected Native diagnostics registry.
 * @param sessions - registry of exact active Session owners.
 * @returns removal of owner observers and every installed append guard.
 */
export function registerInvariant(
  invariants: NativeInvariantRegistry,
  sessions: NativeActiveSessionOperations,
): Promise<() => Promise<void>> {
  return invariants.register(PACKAGE_NAME, (host, fail) => {
    const watched = new Map<NativeActiveSessionOwner, () => void>()
    const attach = (owner: NativeActiveSessionOwner): void => {
      if (watched.has(owner)) return
      // oxlint-disable-next-line typescript/no-deprecated -- Validate the resident prefix before guarding appends.
      const events = owner.session.snapshotEvents()
      for (const [index, event] of events.entries()) {
        if (event.type === 'command/run' || event.type === 'command/done') validate(event, events.slice(0, index), fail)
      }
      watched.set(owner, owner.session.onBeforeAppend((event, prior) => { validate(event, prior, fail) }))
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
