/** Cordis-free native composition over Electron's existing private Fetch carrier. */
import { realpathSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import {
  expandNativeProfilePresets, loadNativeProfile, readNativeProfile, profileDirectoryReloadMode,
} from '@redspark/rsh/native-profile'
import { createNativeHostConnectionRegistry, type ConnectionFetchHandler } from '@redspark/rsh-client-connection/native-host'
import { createNativeDesktopAssetHandler, prepareNativeClientBundle } from '@redspark/rsh-native-web-assets'
import type {} from '@redspark/rsh-native-web-session-controller'
import { plugin as computerUse } from '@redspark/rsh-computer-use'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { DesktopHostRuntime } from './runtime.ts'

/**
 * Activate an explicitly native profile without a public HTTP listener or another Agent loop.
 * @param runtimeDir - immutable installed npm runtime root.
 * @param projectDir - installed or staged Desktop profile.
 * @param allowLinkedPackages - development-only allowance for workspace packages outside installed roots.
 * @returns private native RPC and Client asset dispatch plus Host drain.
 */
export async function createNativeDesktopRuntime(
  runtimeDir: string,
  projectDir: string,
  allowLinkedPackages: boolean,
): Promise<DesktopHostRuntime> {
  if (profileDirectoryReloadMode(projectDir) !== 'startup') throw new Error('dsh desktop: native profiles require configReload startup')
  const anchors = [createRequire(join(runtimeDir, 'package.json')), createRequire(join(projectDir, 'package.json'))]
  const profile = await expandNativeProfilePresets(
    readNativeProfile({ profile: 'desktop', profileDir: projectDir, patchFiles: [] }), anchors,
  )
  for (const row of profile.installations) {
    if (row.disabled === true) continue
    for (const anchor of anchors) {
      let manifestPath: string
      try {
        manifestPath = anchor.resolve(`${row.plugin}/package.json`)
      } catch {
        continue
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        dsh?: { native?: { provides?: readonly string[] } }
      }
      if (manifest.dsh?.native?.provides?.some(service => service === 'application' || service === 'hostConnection')) {
        throw new Error('dsh desktop: native profile cannot select another application or Connection carrier')
      }
      break
    }
  }
  const root = profile.scopes.find(scope => scope.parent === undefined)
  if (root === undefined) throw new Error('dsh desktop: native profile has no root scope')
  const bundleRuntimeDir = allowLinkedPackages
    ? realpathSync(join(runtimeDir, 'node_modules', '@redspark', 'rsh'))
    : runtimeDir
  const bundle = await prepareNativeClientBundle(projectDir, bundleRuntimeDir, !allowLinkedPackages)
  if (bundle === undefined) throw new Error('dsh desktop: native Host requires rsh.client.json')
  const assets = createNativeDesktopAssetHandler(runtimeDir, bundle, 'globalThis.__RSH_TRANSPORT__={ownsHost:true}')
  const channels = new Map<string, ConnectionFetchHandler>()
  let api: ConnectionFetchHandler | undefined
  const carrier: NativePlugin = {
    apiVersion: 1, name: 'desktop-private-carrier', targets: ['host'],
    requires: ['credentials'], provides: ['hostConnection', 'application'],
    resolve: () => async (context) => {
      const registry = await createNativeHostConnectionRegistry({}, context.require('credentials'))
      const connection = registry.forOwner({
        effect: setup => context.effect(setup()),
        mount: (channel, handler) => {
          if (channels.has(channel)) throw new Error('dsh desktop: duplicate private RPC channel')
          channels.set(channel, handler)
          return () => { channels.delete(channel) }
        },
      })
      api = connection.createSharedFetchHandler('/api')
      context.provide('hostConnection', connection)
      // Electron's IPC owner runs the application; profile entries cannot start another carrier.
      context.provide('application', { run: () => Promise.reject(new Error('dsh desktop: private carrier is owned by Electron')) })
    },
  }
  const loaded = await loadNativeProfile({
    profile: 'desktop', profileDir: projectDir, patchFiles: [], target: 'host',
    installAnchor: join(runtimeDir, 'package.json'),
    ...(allowLinkedPackages ? {} : { containedRoots: [projectDir, runtimeDir] }),
    carrier: { plugin: carrier, scope: root.id },
    builtins: [{ key: computerUse.name, plugin: computerUse, scope: root.id }],
  })
  const controllers = [...loaded.requests.values()].filter(request => request.plugin.provides.includes('nativeWebSession'))
  if (controllers.length !== 1) throw new Error('dsh desktop: native profile must select exactly one native Session controller')
  await loaded.host.start()
  if (api === undefined) {
    await loaded.host.stop()
    throw new Error('dsh desktop: native carrier did not activate')
  }
  const handler = api
  return {
    fetch(request) {
      const url = new URL(request.url)
      if (url.protocol !== 'dsh-app:' || url.host !== 'app' || url.username !== '' || url.password !== '') {
        return Promise.resolve(new Response(null, { status: 403 }))
      }
      const channel = channels.get(url.pathname.split('/').slice(0, 2).join('/'))
      return url.pathname.startsWith('/api/') ? handler.fetch(request) : channel !== undefined ? channel.fetch(request) : assets.fetch(request)
    },
    dispose: () => loaded.host.stop(),
  }
}
