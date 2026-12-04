import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { plugin as skills } from '@redspark/rsh-skill/native'
import { plugin as shellEnv } from '@redspark/rsh-shell-env/native'
import { plugin as requestContexts } from '@redspark/rsh-request-context/native'
import { plugin as archify } from '../src/native.ts'

/** Install the Native Archify Provider with the real skill, environment and request-context services. */
export async function mountArchify(config?: unknown) {
  const scope = new NativeScope()
  let selected: Pick<NativeServices, 'skills' | 'shellEnv' | 'requestContexts'> | undefined
  const consumer: NativePlugin = {
    apiVersion: 1, name: 'archify-test-consumer', targets: ['host'],
    requires: ['skills', 'shellEnv', 'requestContexts'], provides: [],
    resolve: () => (context) => {
      selected = {
        skills: context.require('skills'), shellEnv: context.require('shellEnv'),
        requestContexts: context.require('requestContexts'),
      }
    },
  }
  const entry = { plugin: archify, scope, config }
  const host = new NativeHost(resolveInstallation([
    { plugin: consumer, scope, config: undefined },
    { plugin: skills, scope, config: undefined },
    { plugin: shellEnv, scope, config: undefined },
    { plugin: requestContexts, scope, config: undefined },
    entry,
  ], 'host'))
  await host.start()
  if (selected === undefined) {
    await host.stop()
    throw new Error('Native Archify services are unavailable')
  }
  return { host, scope, ...selected, remove: () => host.remove(entry) }
}
