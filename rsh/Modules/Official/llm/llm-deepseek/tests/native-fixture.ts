/** Official DeepSeek Provider and file-backed credentials under a Native Host. */

import { plugin as credentialsPlugin } from '@redspark/rsh-credentials-local/native'
import type { NativeCredentials } from '@redspark/rsh-credentials/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import type { NativeModel } from '@redspark/rsh-native-model-execution'
import type { NativeModelDirectory } from '@redspark/rsh-native-model-execution/model-directory'
import { NativeHost, NativeScope, resolveInstallation, type InstallationRequest, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as deepseekPlugin } from '../src/native.ts'

interface SelectedProvider {
  model: NativeModel
  directory: NativeModelDirectory
  credentials: NativeCredentials
}

/** Activate the selected Provider with a per-test environment and credential store.
 * @param options - sandboxed test home, initial config, environment and optional Native providers.
 * @returns current selected services and their installation owner.
 */
export async function nativeDeepSeekFixture(options: {
  home: string
  config?: unknown
  environment?: Record<string, string | undefined>
  watchCredentials?: boolean
  providers?: readonly { plugin: NativePlugin; config?: unknown }[]
}) {
  const scope = new NativeScope()
  let selected: SelectedProvider | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'deepseek-test-provider-reader', targets: ['host'],
    requires: ['model', 'modelDirectory', 'credentials'], provides: [],
    resolve: () => (context) => {
      selected = {
        model: context.require('model'),
        directory: context.require('modelDirectory'),
        credentials: context.require('credentials'),
      }
      context.own(() => { selected = undefined })
    },
  }
  const entries = Object.entries(options.environment ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined)
  const values = Object.fromEntries(entries)
  const environment = launchEnvironmentProvider(createLaunchEnvironmentSnapshot([{
    source: 'process', values: { ...values, RSH_HOME: options.home },
  }]))
  const credentialRequest: InstallationRequest = {
    plugin: credentialsPlugin, scope, config: { rshHome: options.home, watch: options.watchCredentials ?? false },
  }
  const captureRequest: InstallationRequest = { plugin: capture, scope, config: undefined }
  const environmentRequest: InstallationRequest = { plugin: environment, scope, config: undefined }
  const additional = (options.providers ?? []).map(entry => ({ plugin: entry.plugin, scope, config: entry.config }))
  const plan = (config: unknown) => resolveInstallation([
    environmentRequest, credentialRequest, ...additional, { plugin: deepseekPlugin, scope, config }, captureRequest,
  ], 'host')
  const host = new NativeHost(plan(options.config))
  await host.start()
  return {
    get current(): SelectedProvider {
      if (selected === undefined) throw new Error('DeepSeek test Provider is unavailable')
      return selected
    },
    replace: (config: unknown) => host.replace(plan(config)),
    close: () => host.stop(),
  }
}
