/** Native Host fixture for the exact local process-sandbox Provider. */
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { LocalSandboxBackend, type Config, type SandboxInternals } from '../src/backend.ts'
import { plugin } from '../src/native.ts'

/**
 * Install the local runner through its public Native plugin.
 * @param config - selected runner and probe options.
 * @param internals - deterministic runner probes or platform selections for this test.
 * @returns the Host and exact published runner backend.
 */
export async function mountLocalSandbox(config: Config = {}, internals?: SandboxInternals) {
  const scope = new NativeScope()
  let sandbox: LocalSandboxBackend | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'local-sandbox-test', targets: ['host'], requires: ['sandbox'], provides: [],
    resolve: () => (context) => {
      const backend = context.require('sandbox')
      if (!(backend instanceof LocalSandboxBackend)) throw new Error('Unexpected local sandbox backend')
      sandbox = backend
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin, scope, config }, { plugin: capture, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (sandbox === undefined) {
    await host.stop()
    throw new Error('Local sandbox backend was not published')
  }
  if (internals !== undefined) sandbox.internals = internals
  return { host, sandbox }
}
