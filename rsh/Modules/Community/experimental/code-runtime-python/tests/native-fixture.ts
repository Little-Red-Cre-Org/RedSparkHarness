/** Install the experimental Python Provider and capture its Native service. */
import type { CodeRuntimeDefinition } from '@redspark/rsh-code-runtime-definition'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin } from '../src/native.ts'

/**
 * Exercise the runtime under its real Host activation and teardown.
 * @param config - isolated installation configuration.
 * @returns the selected runtime and its cleanup.
 */
export async function installPythonRuntime(config: unknown = {}) {
  const scope = new NativeScope()
  let runtime: CodeRuntimeDefinition | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'python-runtime-test-consumer', targets: ['host'], requires: ['codeRuntime'], provides: [],
    resolve: () => (context) => { runtime = context.require('codeRuntime') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin, scope, config }, { plugin: capture, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (runtime === undefined) throw new Error('expected the selected Native code runtime')
  return { runtime, host, close: () => host.stop() }
}
