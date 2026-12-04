/** Verify that authorization settlement releases the completed attempt's key. */
import type { NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeAuthorization } from './native.ts'

/**
 * Check each settlement against the live authorization registry.
 * @param invariants - selected Native invariant registry.
 * @param authorization - live authorization Provider.
 * @returns disposal of the settlement listener and its registry reservation.
 */
export function registerInvariant(
  invariants: NativeInvariantRegistry, authorization: NativeAuthorization,
): Promise<() => Promise<void>> {
  return invariants.register('@redspark/rsh-authorization', (host, fail) => {
    host.on('authorization/settled', (key, _settlement, attemptId) => {
      if (authorization.current(key)?.id === attemptId) {
        fail(`settled authorization attempt ${attemptId} still holds credential key "${key}"`)
      }
    })
  })
}
