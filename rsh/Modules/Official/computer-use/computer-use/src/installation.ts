/** Dependency declaration shared by Desktop profile planning and activation. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
export type {} from '@redspark/rsh-approval-definition'
export type {} from '@redspark/rsh-attachment/native'
export type {} from '@redspark/rsh-native-model-execution/native'
export type {} from '@redspark/rsh-native-session-execution/active-session-protocol'
export type {} from '@redspark/rsh-native-tools'

/** Reserved Host installation metadata for the built-in Computer Use module. */
export const computerUseInstallation = {
  apiVersion: 1,
  name: '@redspark/rsh-computer-use',
  targets: ['host'],
  requires: [],
  optional: ['tools', 'activeSessions', 'approval', 'attachments', 'model'],
  provides: [],
} as const satisfies Omit<NativePlugin, 'resolve'>
