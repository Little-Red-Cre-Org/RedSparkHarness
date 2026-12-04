/** Boot a shell through the Native subprocess, confinement runner and policy services. */
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as subprocessPlugin } from '@redspark/rsh-subprocess-local/native'
import { plugin as sandboxPlugin } from '@redspark/rsh-sandbox-local/native'
import { LocalSandboxBackend, resolveConfig } from '@redspark/rsh-sandbox-local/src/backend.ts'
import { plugin as sandboxPolicyPlugin } from '@redspark/rsh-native-sandbox-policy/native'
import type { SandboxMode } from '@redspark/rsh-sandbox/native'
import type { ShellOperations } from '@redspark/rsh-shell/native'

interface ShellFixtureOptions {
  readonly shell: NativePlugin
  readonly mode: SandboxMode
  readonly workspace: string
  readonly shellConfig?: unknown
  readonly sandboxConfig?: unknown
  readonly internals?: LocalSandboxBackend['internals']
}

/** Start the selected shell Provider.
 * @param options - shell and runner selection, including any injected runner probe.
 * @returns running Host and selected shell operations.
 */
export async function startShellFixture(options: ShellFixtureOptions): Promise<{ host: NativeHost; shell: ShellOperations }> {
  const scope = new NativeScope()
  const internals = options.internals
  const runner: NativePlugin = internals === undefined ? sandboxPlugin : {
    apiVersion: 1, name: 'fixture-sandbox-runner', targets: ['host'], requires: [], provides: ['sandbox'],
    resolve: (input) => {
      const config = resolveConfig(input)
      return (context) => {
        const backend = new LocalSandboxBackend(config, (failures) => {
          throw new AggregateError(failures, 'sandbox fixture cleanup failed')
        })
        backend.internals = internals
        context.provide('sandbox', backend)
        context.own(() => { backend.dispose() })
      }
    },
  }
  let shell: ShellOperations | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'fixture-select-shell', targets: ['host'], requires: ['shell'], provides: [],
    resolve: () => (context) => { shell = context.require('shell') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: subprocessPlugin, scope, config: undefined },
    { plugin: runner, scope, config: options.sandboxConfig },
    { plugin: sandboxPolicyPlugin, scope, config: { mode: options.mode, workspaceRoot: options.workspace } },
    { plugin: options.shell, scope, config: options.shellConfig },
    { plugin: capture, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (shell === undefined) {
    await host.stop()
    throw new Error('sandbox fixture requires the selected Native shell')
  }
  return { host, shell }
}
