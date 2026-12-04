/** Native installer for the hook protocol's Session invariant checks. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-invariants/native'
import type {} from '@redspark/rsh-native-agent/native'
import { registerInvariant } from './invariant.ts'

export * from './index.ts'

/** Register hook pairing checks for Sessions announced by the selected Program. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-hook-protocol', targets: ['host'],
  requires: ['invariants', 'agents'], provides: [],
  resolve(input) {
    if (input !== undefined) throw new Error('hook-protocol: configuration is unsupported')
    return async (context) => {
      context.effect(await registerInvariant(context.require('invariants'), context.require('agents')))
    }
  },
}
