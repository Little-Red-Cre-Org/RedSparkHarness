/** Real pi-ai host composition over isolated credential and settings files. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AttachmentOperations } from '@redspark/rsh-attachment/native'
import type { NativeAuthorization } from '@redspark/rsh-authorization/native'
import { plugin as authorizationPlugin } from '@redspark/rsh-authorization/native'
import type { NativeCredentials } from '@redspark/rsh-credentials/native'
import { plugin as credentialPlugin } from '@redspark/rsh-credentials-local/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import type { LaunchEnvironmentSnapshot } from '@redspark/rsh-launch-environment/native'
import type { NativeModel } from '@redspark/rsh-native-model-execution'
import type { NativeModelDirectory } from '@redspark/rsh-native-model-execution/model-directory'
import { NativeHost, NativeScope, resolveInstallation, type InstallationRequest, type NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeSettingsService } from '@redspark/rsh-settings-definition/native'
import { plugin as settingsPlugin } from '@redspark/rsh-settings-file/native'
import type { NativeModelSettings } from '../src/model-settings.ts'
import { plugin as piAiPlugin } from '../src/native.ts'

interface PiAiServices {
  credentials: NativeCredentials
  environment: LaunchEnvironmentSnapshot
  model: NativeModel
  directory: NativeModelDirectory
  modelSettings: NativeModelSettings
  authorization: NativeAuthorization | undefined
  settings: NativeSettingsService | undefined
}

/**
 * Start the actual Provider with a captured environment and file-backed credentials.
 * @param options - isolated resources and the profile to install.
 * @returns current services and their owned Host lifecycle.
 */
export async function startNativePiAi(options: {
  config?: unknown
  home?: string
  environment?: Record<string, string | undefined>
  authorization?: boolean
  settings?: boolean
  watchSettings?: boolean
  providers?: readonly { plugin: NativePlugin; config?: unknown }[]
} = {}) {
  const home = options.home ?? await mkdtemp(join(tmpdir(), 'rsh-native-pi-ai-'))
  const releaseHome = options.home === undefined ? () => rm(home, { recursive: true, force: true }) : async () => {}
  const scope = new NativeScope()
  let current: PiAiServices | undefined
  const snapshot = createLaunchEnvironmentSnapshot([{ source: 'process', values: {
    ...Object.fromEntries(Object.entries(options.environment ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    RSH_HOME: home,
  } }])
  const observer: NativePlugin = {
    apiVersion: 1, name: 'pi-ai-test-reader', targets: ['host'],
    requires: ['credentials', 'launchEnvironment', 'model', 'modelDirectory', 'modelSettings'],
    optional: ['authorization', 'settings'], provides: [],
    resolve: () => (context) => {
      const services = {
        credentials: context.require('credentials'), environment: context.require('launchEnvironment'),
        model: context.require('model'), directory: context.require('modelDirectory'),
        modelSettings: context.require('modelSettings'), authorization: context.optional('authorization'),
        settings: context.optional('settings'),
      }
      current = services
      context.own(() => { if (current === services) current = undefined })
    },
  }
  const dependencies: InstallationRequest[] = [
    { plugin: launchEnvironmentProvider(snapshot), scope, config: undefined },
    { plugin: credentialPlugin, scope, config: { path: join(home, '.credentials.yaml'), watch: false } },
    ...(options.providers ?? []).map(({ plugin, config }) => ({ plugin, scope, config })),
  ]
  if (options.authorization === true) dependencies.push({ plugin: authorizationPlugin, scope, config: undefined })
  if (options.settings === true) dependencies.push({
    plugin: settingsPlugin, scope, config: { path: join(home, 'settings.yaml'), watch: options.watchSettings ?? false },
  })
  const plan = (config: unknown) => resolveInstallation([
    ...dependencies, { plugin: piAiPlugin, scope, config }, { plugin: observer, scope, config: undefined },
  ], 'host')
  try {
    const host = new NativeHost(plan(options.config ?? {}))
    await host.start()
    return {
      get current(): PiAiServices {
        if (current === undefined) throw new Error('pi-ai test installation is unavailable')
        return current
      },
      replace: (config: unknown) => host.replace(plan(config)),
      close: async () => {
        try { await host.stop() } finally { await releaseHome() }
      },
    }
  } catch (error) {
    await releaseHome()
    throw error
  }
}

/** Apply provider edits through the revisioned settings service. */
export async function editPiAiSettings(
  settings: NativeSettingsService,
  ops: Parameters<NativeSettingsService['mutate']>[1],
): Promise<void> {
  const row = settings.describe().find(section => section.namespace === 'llm-pi-ai')
  if (row === undefined) throw new Error('expected a mounted pi-ai settings section')
  await settings.mutate('llm-pi-ai', ops, row.revision)
}

/** Write profile fields without replacing unrelated persisted provider settings. */
export async function editPiAiProviders(
  settings: NativeSettingsService,
  providers: Record<string, Record<string, unknown>>,
): Promise<void> {
  await editPiAiSettings(settings, Object.entries(providers).flatMap(([provider, profile]) => {
    const fields = Object.entries(profile)
    return fields.length === 0
      ? [{ op: 'set', path: ['providers', provider], value: profile }]
      : fields.map(([field, value]) => ({ op: 'set' as const, path: ['providers', provider, field], value }))
  }))
}

/** Complete an image reader with rejecting operations outside the test fixture's scope. */
export function imageAttachmentFixture(
  reader: Pick<AttachmentOperations, 'imageLimits' | 'readImage' | 'readImageRequest'>,
  imageHostPath: AttachmentOperations['imageHostPath'] = () => undefined,
): AttachmentOperations {
  const readOnly = () => { throw new Error('pi-ai image fixture accepts only image reads') }
  return {
    imageLimits: reader.imageLimits,
    readImage: reader.readImage.bind(reader),
    readImageRequest: reader.readImageRequest.bind(reader),
    imageHostPath,
    validateImage: readOnly, saveImages: readOnly, saveImage: readOnly,
    saveFile: readOnly, saveFileStream: readOnly, readFileStream: readOnly,
    fileHostPath: () => undefined, admitEncodedFile: readOnly, admitPromptContent: readOnly,
    isAttachmentError: () => false,
  }
}
