/** Native filesystem sandbox fixture using the real policy and Provider. */
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import type { FileSystemOperations } from '@redspark/rsh-fs/native'
import type { SandboxMode } from '@redspark/rsh-sandbox/native-types'
import { plugin as sandboxPolicy } from '@redspark/rsh-native-sandbox-policy/native'
import { plugin } from '../src/native.ts'

/**
 * Start a Host with one sandboxed filesystem Provider.
 * @param options - backend cwd, workspace root and standing sandbox mode.
 * @returns exact Host and captured filesystem operations.
 */
export async function mountSandboxedFs(options: { cwd: string; workspaceRoot: string; mode: SandboxMode }) {
  const scope = new NativeScope()
  let fs: FileSystemOperations | undefined
  const read: NativePlugin = {
    apiVersion: 1, name: 'sandboxed-filesystem-test', targets: ['host'], requires: ['fs'], provides: [],
    resolve: () => (context) => { fs = context.require('fs') },
  }
  const provider = { plugin, scope, config: { cwd: options.cwd } }
  const host = new NativeHost(resolveInstallation([
    { plugin: sandboxPolicy, scope, config: { mode: options.mode, workspaceRoot: options.workspaceRoot } },
    provider, { plugin: read, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (fs === undefined) {
    await host.stop()
    throw new Error('Native sandboxed filesystem is unavailable')
  }
  return { host, fs, provider }
}
