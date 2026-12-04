/** Native official RedSpark Harness brand occupants for the sidebar brand slots. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-client-ui-renderer/native'
import type {} from '@redspark/rsh-client-ui-sidebar/native'
import { OfficialBrandMark, OfficialBrandName } from './client/Brand.tsx'

/** Native brand plugin: fills `sidebar.brand.mark` and `sidebar.brand.name` with the official artwork. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-client-ui-brand-official',
  targets: ['client'],
  requires: ['clientSlots'],
  provides: [],
  resolve: () => (context) => {
    // Other build profiles use the sidebar's built-in animated brand.
    if (process.env.RSH_CLIENT_BUILD_PROFILE !== 'official') return
    const slots = context.require('clientSlots')
    context.effect(slots.inject('sidebar.brand.mark', () => slots.register({
      name: 'sidebar.brand.mark',
    }, OfficialBrandMark)))
    context.effect(slots.inject('sidebar.brand.name', () => slots.register({
      name: 'sidebar.brand.name',
    }, OfficialBrandName)))
  },
}
