import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { LocalSubprocessController } from '../../../../../Core/subprocess/subprocess-local/src/controller.ts'
import { LocalFileSystemBackend, resolveLocalFilesystemConfig } from '../../../fs/fs-local/src/backend.ts'
import { LspRegistry } from '@redspark/rsh-lsp/native'
import type { Config } from '../src/providers.ts'
import { plugin } from '../src/native.ts'

/** Native setup with concrete dependencies that tests can inspect before activation. */
export function lspHarness() {
  const scope = new NativeScope()
  const lsp = new LspRegistry()
  const subprocess = new LocalSubprocessController((message) => { process.emitWarning(message) })
  const fs = new LocalFileSystemBackend(resolveLocalFilesystemConfig({ cwd: process.cwd() }))
  const services: NativePlugin = {
    apiVersion: 1, name: 'lsp-test-dependencies', targets: ['host'], requires: [],
    provides: ['fs', 'subprocess', 'lsp'],
    resolve: () => (context) => {
      context.own(() => fs.close())
      context.own(() => subprocess.dispose())
      context.provide('fs', fs)
      context.provide('lsp', lsp)
      context.provide('subprocess', subprocess)
    },
  }

  let host: NativeHost | undefined
  let startup: Promise<void> | undefined
  async function start(config: Config) {
    const provider = { plugin, scope, config }
    const installation = new NativeHost(resolveInstallation([
      { plugin: services, scope, config: undefined }, provider,
    ], 'host'))
    host = installation
    startup = installation.start()
    await startup
    return { removeProvider: () => installation.remove(provider) }
  }
  async function stop() {
    if (host === undefined) return
    try {
      await host.stop()
    } catch (error: unknown) {
      // The caller receives the startup rejection from start(); stop returns the same rejection after rollback.
      const failure = await startup?.then(() => undefined, (cause: unknown) => ({ cause }))
      if (failure === undefined || failure.cause !== error) throw error
    }
  }
  return { lsp, subprocess, fs, start, stop }
}
