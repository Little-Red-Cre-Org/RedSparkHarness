/** Verify that committed domain events match the facility's authoritative memory. */
import type { NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { DomainFacilityCore } from './facility.ts'

const PACKAGE_NAME = '@redspark/rsh-storage-domain'

/**
 * Check committed global writes, record writes, and deletion tombstones.
 * @param invariants - Native invariant registry selected by the Host.
 * @param facility - domain facility emitting committed changes in this scope.
 * @returns the disposer for the check and its registration.
 */
export const registerInvariant = (invariants: NativeInvariantRegistry, facility: DomainFacilityCore): Promise<() => Promise<void>> =>
  invariants.register(PACKAGE_NAME, (host, fail) => {
    host.on('domain/changed', (change) => {
      const domain = facility.get(change.domain)
      if (domain === undefined) {
        return fail(`domain/changed for '${change.domain}' emitted while that domain is not open`)
      }
      if (change.table === '') {
        // Global write: the event snapshot must be the current global value.
        if (domain.global.get() !== change.value) {
          return fail(`domain/changed global value for '${change.domain}' differs from the in-memory global`)
        }
        return
      }
      const current = domain.table(change.table).get(change.key)
      switch (change.operation) {
        case 'deleted':
          if (current !== undefined) {
            return fail(
              `domain/changed deletion of '${change.domain}'.'${change.table}'['${change.key}'] `
              + 'emitted while the record is still in memory',
            )
          }
          return
        case 'put':
          if (current !== change.value) {
            return fail(
              `domain/changed value for '${change.domain}'.'${change.table}'['${change.key}'] `
              + 'differs from the in-memory record',
            )
          }
          return
        default:
          change satisfies never
      }
    })
  })
