/** File-backed credentials installed through the Native Host. */
import type { CredentialRef, NativeCredentials } from '@redspark/rsh-credentials/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import type { LaunchEnvironmentLayerInput } from '@redspark/rsh-launch-environment/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import type { Config } from '../src/document.ts'
import { plugin } from '../src/native.ts'

/**
 * Mount the file Provider with the same immutable environment used by a profile.
 * @param config - isolated credential file settings for this test.
 * @param layers - explicit launcher layers. Omission snapshots the test process environment.
 * @returns the mounted credentials, update observer, and Host disposer.
 */
export async function startCredentials(
  config: Config, layers?: readonly LaunchEnvironmentLayerInput[],
) {
  const environment = launchEnvironmentProvider(createLaunchEnvironmentSnapshot(layers ?? [{
    source: 'process', values: Object.fromEntries(Object.entries(process.env)
      .filter((entry): entry is [string, string] => entry[1] !== undefined)),
  }]))
  const scope = new NativeScope()
  let credentials: NativeCredentials | undefined
  const observer: NativePlugin = {
    apiVersion: 1, name: 'credential-provider-test-reader', targets: ['host'],
    requires: ['credentials'], provides: [],
    resolve: () => (context) => { credentials = context.require('credentials') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: environment, scope, config: undefined },
    { plugin, scope, config },
    { plugin: observer, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (credentials === undefined) throw new Error('expected the installed Native credentials Provider')
  return {
    credentials,
    close: () => host.stop(),
    onReference: (listener: (ref: CredentialRef) => void | Promise<void>) =>
      host.events.on(scope, 'credentials/reference-updated', listener),
  }
}
