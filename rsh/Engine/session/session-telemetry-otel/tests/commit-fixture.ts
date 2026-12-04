/** Native feedback-commit producer for collector transport tests. */
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { SessionLogOffset, type Session } from '@redspark/rsh-session/native'
import type { NativeSessionTelemetryOperations } from '@redspark/rsh-session-telemetry/native-definition'
import { plugin, type Config } from '../src/native.ts'

export async function openTelemetry(config: Config, extraPlugins: readonly NativePlugin[] = []) {
  const scope = new NativeScope()
  let submit: ((session: Session) => Promise<void>) | undefined
  let telemetry: NativeSessionTelemetryOperations | undefined
  const publisher: NativePlugin = {
    apiVersion: 1, name: 'telemetry-commit-fixture', targets: ['host'], requires: ['sessionTelemetry'], provides: [],
    resolve: () => (context) => {
      telemetry = context.require('sessionTelemetry')
      submit = session => context.events.parallel(scope, 'feedback/committed', {
        scope,
        inspection: { meta: session.header, inheritedEventCount: SessionLogOffset(session.inheritedEventCount),
          events: session.snapshotEvents() },
      })
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: launchEnvironmentProvider(createLaunchEnvironmentSnapshot([])), scope, config: undefined },
    { plugin, scope, config },
    { plugin: publisher, scope, config: undefined },
    ...extraPlugins.map(plugin => ({ plugin, scope, config: undefined })),
  ], 'host'))
  try {
    await host.start()
    if (submit === undefined || telemetry === undefined) throw new Error('telemetry fixture did not activate')
    return { submit, telemetry, close: () => host.stop() }
  } catch (error: unknown) {
    try { await host.stop() } catch (cleanup: unknown) {
      if (cleanup !== error) throw new AggregateError([error, cleanup], 'telemetry fixture initialization failed')
    }
    throw error
  }
}
