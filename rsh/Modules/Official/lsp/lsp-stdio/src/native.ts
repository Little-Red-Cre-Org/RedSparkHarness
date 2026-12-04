/**
 * Native Provider for the generic stdio language-server backend.
 *
 * Resolves every server before publishing routes. The installation owns each provider and
 * releases its managed server processes on removal.
 * @module @redspark/rsh-lsp-stdio/native
 */

import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-fs/native'
import type {} from '@redspark/rsh-subprocess/native'
import type { LspService } from '@redspark/rsh-lsp/native'
import { Config, bindStdioProviders, loadStdioProviders, type Config as LspStdioConfig } from './providers.ts'

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { lsp: LspService }
}

/** Native stdio LSP Provider with explicitly configured servers. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-lsp-stdio',
  targets: ['host'],
  requires: ['fs', 'lsp', 'subprocess'],
  optional: [],
  provides: [],
  resolve(input) {
    if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) {
      throw new TypeError('lsp-stdio: native configuration must be an object')
    }
    const config = Config((input ?? {}) as LspStdioConfig)
    return async (context) => {
      const setup = new AbortController()
      const onAbort = (): void => { setup.abort(context.signal.reason) }
      if (context.signal.aborted) onAbort()
      else context.signal.addEventListener('abort', onAbort, { once: true })
      try {
        const subprocess = context.require('subprocess')
        const providers = await loadStdioProviders({
          fs: context.require('fs'),
          resolveExecutable: (command, env, signal) => subprocess.resolveExecutable(command, env, signal),
          spawn: spec => subprocess.spawn(spec),
        }, config, setup)
        context.effect(bindStdioProviders(context.require('lsp'), providers))
      } finally {
        context.signal.removeEventListener('abort', onAbort)
      }
    }
  },
}
