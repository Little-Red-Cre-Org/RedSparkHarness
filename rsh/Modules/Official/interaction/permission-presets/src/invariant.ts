/** Diagnostic checks for durable and newly selected permission presets. */
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import type { SessionEvent } from '@redspark/rsh-session/native'
import type { NativePermissionPresetOperations } from './native-definition.ts'
import { CUSTOM_PRESET } from './presets.ts'

const PACKAGE_NAME = '@redspark/rsh-permission-presets'

function validatePreset(event: SessionEvent, fail: InvariantFailure): void {
  if (event.type !== 'permission/preset') return
  if (typeof event.data.preset !== 'string' || event.data.preset.length === 0 || event.data.preset === CUSTOM_PRESET) {
    fail(`permission/preset requires a selectable preset id, got ${JSON.stringify(event.data.preset)}`)
  }
}

/** Verify preset provenance and reject writes for ids outside the selected table.
 * @param invariants - selected diagnostic registry.
 * @param activeSessions - exact writable Session owners.
 * @param permissions - selected preset Provider.
 * @returns removal of guards and lifecycle observers.
 */
export const registerInvariant = (invariants: NativeInvariantRegistry,
  activeSessions: NativeActiveSessionOperations, permissions: NativePermissionPresetOperations): Promise<() => Promise<void>> =>
  invariants.register(PACKAGE_NAME, (host, fail) => {
    const tracked = new Map<NativeActiveSessionOwner, () => void>()
    const watch = (owner: NativeActiveSessionOwner): void => {
      if (tracked.has(owner)) return
      const { session } = owner
      // An older installation could record a preset absent from the current deployment's table.
      // oxlint-disable-next-line typescript/no-deprecated -- Replay existing facts once before admitting new writes.
      for (const event of session.snapshotEvents()) validatePreset(event, fail)
      tracked.set(owner, session.onBeforeAppend((event) => {
        validatePreset(event, fail)
        if (event.type === 'permission/preset') {
          try { permissions.resolve(event.data.preset) }
          catch {
            // The Provider rejects unknown ids after its installation table has been validated.
            fail(`permission/preset names unknown preset ${JSON.stringify(event.data.preset)}`)
          }
        }
      }))
    }
    host.own(() => {
      for (const release of tracked.values()) release()
      tracked.clear()
    })
    host.own(activeSessions.onDetached((owner) => {
      tracked.get(owner)?.()
      tracked.delete(owner)
    }))
    host.own(activeSessions.onAttached((owner) => { watch(owner) }))
    for (const owner of activeSessions.owners()) watch(owner)
  })
