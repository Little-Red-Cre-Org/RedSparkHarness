/** Native registration for the bundled `dsh-badge` skill. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-skill/native'
import { badgeProvider } from './index.ts'

/** Native `dsh-badge` skill provider. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-skill-badge',
  targets: ['host'],
  requires: ['skills'],
  provides: [],
  resolve: () => (context) => {
    const skills = context.require('skills')
    context.effect(skills.registerProvider(context.scope, () => badgeProvider))
  },
}
