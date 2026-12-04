/** Native host Provider for the managed subprocess capability. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
export type {} from '@redspark/rsh-subprocess/native'
import { LocalSubprocessController } from './controller.ts'

/** Own local subprocesses and terminals for the lifetime of this installation. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-subprocess-local',
  targets: ['host'],
  requires: [],
  provides: ['subprocess', 'childConnection'],
  resolve(input) {
    if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input) || Object.keys(input).length > 0)) {
      throw new Error('subprocess-local: native Provider accepts no configuration')
    }
    return (context) => {
      const controller = new LocalSubprocessController((message) => { process.emitWarning(message) })
      context.own(() => controller.dispose())
      context.provide('subprocess', controller)
      context.provide('childConnection', controller)
    }
  },
}
