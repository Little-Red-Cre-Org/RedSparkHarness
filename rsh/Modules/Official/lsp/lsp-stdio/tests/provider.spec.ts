import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { lspHarness } from './harness.ts'
import { type LspQueryRequest } from '@redspark/rsh-lsp'
import type { Config, LspLocalServerConfig } from '@redspark/rsh-lsp-stdio'
import { MAX_TIMER_DELAY_MS } from '@redspark/rsh-timeout'

let root: string
let ws: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lsp-prov-')))
  ws = join(root, 'ws')
  await mkdir(ws)
  await writeFile(join(ws, 'a.ts'), 'const x = 1\n')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function query(): LspQueryRequest {
  return { operation: 'goToDefinition', filePath: 'a.ts', position: { line: 0, character: 0 }, workspaceRoot: ws }
}

/** Wrap one server entry in the plugin's named server table. */
function config(providerId: string, server: LspLocalServerConfig): Config {
  return { servers: { [providerId]: server } }
}

describe('lsp-stdio provider resolution', () => {
  it('resolves a bare command on the child PATH and registers the provider', async () => {
    // A tiny executable script placed on a custom PATH dir: the load-time resolver must find it.
    const bin = join(root, 'bin')
    await mkdir(bin)
    const exe = join(bin, process.platform === 'win32' ? 'fake-lsp.cmd' : 'fake-lsp')
    await writeFile(exe, process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n')
    if (process.platform !== 'win32') await chmod(exe, 0o755)

    const mounted = lspHarness()
    await expect(mounted.start(config('onpath', {
      command: 'fake-lsp',
      args: [],
      env: { PATH: bin, ...process.platform === 'win32' ? { PATHEXT: '.CMD' } : {} },
      extensionToLanguage: { '.ts': 'typescript' },
    }))).resolves.toBeDefined()
    await mounted.stop()
  })

  it('skips empty PATH segments and fails when the command is absent', async () => {
    const mounted = lspHarness()
    await expect(mounted.start(config('nope', {
      command: 'fake-lsp',
      args: [],
      env: { PATH: `${delimiter}${delimiter}${join(root, 'empty')}` },
      extensionToLanguage: { '.ts': 'typescript' },
    }))).rejects.toThrow(/was not found on PATH/)
    await mounted.stop()
  })

  it('rejects a query after the provider is disposed', async () => {
    // Use a server that never emits results and dispose the plugin, then confirm queries are refused.
    const mounted = lspHarness()
    // Grab the provider instance by registering, then dispose the whole plugin fiber.
    const lsp = mounted.lsp
    const fiber = await mounted.start(config('disp', {
      command: process.execPath,
      args: ['-e', 'setInterval(()=>{},1000)'],
      extensionToLanguage: { '.ts': 'typescript' },
    }))
    await fiber.removeProvider()
    // After disposal the provider unregistered from the seam, so selection fails as unavailable.
    await expect(lsp.query(query())).rejects.toThrow(expect.objectContaining({ code: 'LSP_UNAVAILABLE' }))
    await mounted.stop()
  })

  it('rejects a nonpositive teardown budget at load', async () => {
    const mounted = lspHarness()
    await expect(mounted.start(config('bad-budget', {
      command: process.execPath,
      args: ['-e', ''],
      extensionToLanguage: { '.ts': 'typescript' },
      killGraceMs: 0,
    }))).rejects.toThrow(/servers\.bad-budget\.killGraceMs must be a positive integer/)
    await mounted.stop()
  })

  it('rejects a nonpositive byte cap at load', async () => {
    const mounted = lspHarness()
    await expect(mounted.start(config('bad-cap', {
      command: process.execPath,
      args: ['-e', ''],
      extensionToLanguage: { '.ts': 'typescript' },
      maxDocumentBytes: 0,
    }))).rejects.toThrow(/servers\.bad-cap\.maxDocumentBytes must be a positive integer/)
    await mounted.stop()
  })

  it.each(['shutdownTimeoutMs', 'killGraceMs'] as const)('rejects %s above Node timer range at load', async (name) => {
    const mounted = lspHarness()
    await expect(mounted.start(config('bad-timer', {
      command: process.execPath,
      args: ['-e', ''],
      extensionToLanguage: { '.ts': 'typescript' },
      [name]: MAX_TIMER_DELAY_MS + 1,
    }))).rejects.toThrow(new RegExp(`servers\\.bad-timer\\.${name}`))
    await mounted.stop()
  })

  // Node's X_OK probe is an existence check on Windows, which has no executable mode bit.
  it.skipIf(process.platform === 'win32')('rejects an absolute command that is not executable at load', async () => {
    const notExe = join(root, 'not-exe.txt')
    await writeFile(notExe, 'plain text, not executable')
    const mounted = lspHarness()
    await expect(mounted.start(config('abs-bad', {
      command: notExe,
      args: [],
      extensionToLanguage: { '.ts': 'typescript' },
    }))).rejects.toThrow(/is not an executable file/)
    await mounted.stop()
  })

  it('rejects an executable directory as a command at load', async () => {
    const mounted = lspHarness()
    await expect(mounted.start(config('abs-directory', {
      command: ws,
      args: [],
      extensionToLanguage: { '.ts': 'typescript' },
    }))).rejects.toThrow(/is not an executable file/)
    await mounted.stop()
  })

  it('rejects an empty server table at load', async () => {
    const mounted = lspHarness()
    await expect(mounted.start({ servers: {} })).rejects.toThrow(/servers must contain at least one server/)
    await mounted.stop()
  })

  it('rejects an empty server id at load', async () => {
    const mounted = lspHarness()
    await expect(mounted.start(config('', {
      command: process.execPath,
      extensionToLanguage: { '.ts': 'typescript' },
    }))).rejects.toThrow(/server ids must be non-empty strings/)
    await mounted.stop()
  })

  it('resolves every executable before publishing any provider', async () => {
    const mounted = lspHarness()
    await expect(mounted.start({
      servers: {
        valid: { command: process.execPath, extensionToLanguage: { '.ts': 'typescript' } },
        missing: { command: 'definitely-not-a-real-lsp-binary-xyz', extensionToLanguage: { '.py': 'python' } },
      },
    })).rejects.toThrow(/was not found on PATH/)
    await expect(mounted.lsp.query(query())).rejects.toThrow(expect.objectContaining({ code: 'LSP_UNAVAILABLE' }))
    await mounted.stop()
  })

  it('waits for aborted sibling executable lookups before setup rejects', async () => {
    const mounted = lspHarness()
    const slowStarted = Promise.withResolvers<undefined>()
    const slowAborted = Promise.withResolvers<undefined>()
    const releaseCleanup = Promise.withResolvers<undefined>()
    vi.spyOn(mounted.subprocess, 'resolveExecutable').mockImplementation(async (command, _env, signal) => {
      if (signal === undefined) throw new Error('missing setup signal')
      if (command === 'slow-lsp') {
        return await new Promise<string>((_resolve, reject) => {
          const onAbort = (): void => {
            slowAborted.resolve(undefined)
            void releaseCleanup.promise.then(() => {
              reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
            })
          }
          signal.addEventListener('abort', onAbort, { once: true })
          slowStarted.resolve(undefined)
          if (signal.aborted) onAbort()
        })
      }
      await slowStarted.promise
      throw new Error('lookup failed')
    })

    const loading = mounted.start({
      servers: {
        slow: { command: 'slow-lsp', extensionToLanguage: { '.ts': 'typescript' } },
        failing: { command: 'failing-lsp', extensionToLanguage: { '.js': 'javascript' } },
      },
    })
    await slowAborted.promise
    let settled = false
    void loading.then(() => { settled = true }, () => { settled = true })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(settled).toBe(false)

    releaseCleanup.resolve(undefined)
    await expect(loading).rejects.toThrow('lookup failed')
    await mounted.stop()
  })

  it('aborts executable resolution when disposed during setup', async () => {
    const mounted = lspHarness()
    const subprocess = mounted.subprocess
    const lookupStarted = Promise.withResolvers<AbortSignal>()
    vi.spyOn(subprocess, 'resolveExecutable').mockImplementation(async (_command, _env, signal) => {
      if (signal === undefined) throw new Error('missing setup signal')
      lookupStarted.resolve(signal)
      return await new Promise<string>((_resolve, reject) => {
        const onAbort = (): void => {
          reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      })
    })

    const loading = mounted.start(config('pending', {
      command: 'pending-lsp',
      extensionToLanguage: { '.ts': 'typescript' },
    }))
    const signal = await lookupStarted.promise
    expect(signal.aborted).toBe(false)
    const disposing = mounted.stop()
    await expect(loading).rejects.toThrow()
    await expect(disposing).resolves.toBeUndefined()
    expect(signal.aborted).toBe(true)
    await mounted.stop()
  })

  it('rolls back earlier registrations when a later server conflicts', async () => {
    const mounted = lspHarness()
    await expect(mounted.start({
      servers: {
        first: { command: process.execPath, extensionToLanguage: { '.ts': 'typescript' } },
        second: { command: process.execPath, extensionToLanguage: { '.ts': 'typescript' } },
      },
    })).rejects.toThrow(expect.objectContaining({ code: 'LSP_CONFLICT' }))
    await expect(mounted.lsp.query(query())).rejects.toThrow(expect.objectContaining({ code: 'LSP_UNAVAILABLE' }))
    await mounted.stop()
  })
})
