/** Native managed shell environment Provider. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeToolExecution } from '@redspark/rsh-native-tools'
import { ShellEnvController } from './controller.ts'
import type {} from './definition.ts'

export { ShellEnvController } from './controller.ts'
export type { ShellEnvContributor, ShellEnvironment, ShellEnvVariable, ShellEnvVariableInfo } from './definition.ts'

/** Native shell environment installation settings. */
export interface Config {
  /** Harness home exposed as RSH_HOME. */
  readonly rshHome?: string
}

function resolveConfig(input: unknown): string | undefined {
  if (input === undefined) return undefined
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('shell-env: native configuration must be an object')
  }
  const fields = input as Record<string, unknown>
  for (const key of Object.keys(fields)) {
    if (key !== 'rshHome') throw new Error(`shell-env: unknown native configuration field ${key}`)
  }
  if (fields.rshHome !== undefined && typeof fields.rshHome !== 'string') {
    throw new Error('shell-env: rshHome must be a string')
  }
  return fields.rshHome
}

/** Provide one scoped registry whose contributors release with their native installation. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-shell-env', targets: ['host'],
  requires: [], optional: [], provides: ['shellEnv'],
  resolve(input) {
    const rshHome = resolveConfig(input)
    return (context) => {
      context.provide('shellEnv', new ShellEnvController<NativeToolExecution>(rshHome, call => call.session.header.id))
    }
  },
}
