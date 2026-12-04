/** Mount the file-backed settings Provider used by Native Host profiles. */
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeSettingsSection, NativeSettingsScope, NativeSettingsService, SettingsNamespaceInput } from '@redspark/rsh-settings-definition/native'
import type z from '@redspark/schemastery'
import { plugin } from '../src/native.ts'

/**
 * Open the actual Provider under a Native Host.
 * @param config - isolated settings file configuration for the test.
 * @returns the selected settings service and its Host lifecycle controls.
 */
export async function startFileSettings(config: unknown) {
  const scope = new NativeScope()
  let settings: NativeSettingsService | undefined
  const observer: NativePlugin = {
    apiVersion: 1, name: 'settings-file-test-reader', targets: ['host'],
    requires: ['settings'], provides: [],
    resolve: () => (context) => { settings = context.require('settings') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin, scope, config }, { plugin: observer, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (settings === undefined) throw new Error('expected the mounted Native settings Provider')
  return {
    settings,
    close: () => host.stop(),
    onDocument: (listener: (namespace: string, revision: number) => void | Promise<void>) =>
      host.events.on(scope, 'settings/document-updated', listener),
  }
}

/**
 * Expose a test-owned namespace using the fixture's validation schema.
 * @param settings - selected Native service.
 * @param namespace - name of the section owned by the fixture.
 * @param schema - test validation and presentation.
 * @param base - composition values beneath the saved user section.
 * @returns the Native owner view used to read and modify the section.
 */
export function registerTestSection<const Namespace extends string, T>(
  settings: NativeSettingsService,
  namespace: Namespace & SettingsNamespaceInput<Namespace>,
  schema: ((value: T) => T) & Pick<z<T>, 'toJSON'>,
  base: NativeSettingsSection = {},
): NativeSettingsScope<T> {
  // Schemastery validates raw sections even though its call signature names the output type.
  return settings.register<Namespace, T>(namespace, base, value => schema(value as T), undefined, { schema })
}
