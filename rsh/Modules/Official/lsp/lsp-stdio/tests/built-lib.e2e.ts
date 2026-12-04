import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * Keyless built-artifact smoke: plain Node imports `@redspark/rsh-lsp/native` and
 * `@redspark/rsh-lsp-stdio/native` by name through their exports maps, spawns the fixture server, runs
 * one query (exercising real `Content-Length` framing through the published Native entries), and disposes (exercising
 * subprocess cleanup). Unit tests use `src/`; this pins the downstream `lib/` path. Skips when `lib/`
 * is absent; CI runs it after the build.
 */

const pkgDir = fileURLToPath(new URL('..', import.meta.url))
const built = existsSync(join(pkgDir, 'lib/index.js'))

const fixtureServer = fileURLToPath(new URL('./fixture-server.ts', import.meta.url))

let root: string
let ws: string

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lsp-built-')))
  ws = join(root, 'ws')
  await mkdir(ws)
  await writeFile(join(ws, 'a.ts'), 'const x = 1\n')
})

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

describe.skipIf(!built)('built lib real load path (plain node)', () => {
  it('runs a query through the installed Native exports and disposes cleanly, framing over the base protocol', async () => {
    const location = JSON.stringify({ uri: pathToFileURL(join(ws, 'a.ts')).href, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } })
    const script = `
      const { NativeHost, NativeScope, resolveInstallation } = await import('@redspark/rsh-native-runtime')
      const { plugin: lspPlugin } = await import('@redspark/rsh-lsp/native')
      const { plugin: stdio } = await import('@redspark/rsh-lsp-stdio/native')
      const { plugin: fs } = await import('@redspark/rsh-fs-local/native')
      const { plugin: subprocess } = await import('@redspark/rsh-subprocess-local/native')
      const scope = new NativeScope()
      let lsp
      const consumer = {
        apiVersion: 1, name: 'lsp-build-test', targets: ['host'], requires: ['lsp'], provides: [],
        resolve: () => context => { lsp = context.require('lsp') },
      }
      const host = new NativeHost(resolveInstallation([
        { plugin: lspPlugin, scope, config: undefined },
        { plugin: fs, scope, config: { cwd: process.cwd() } },
        { plugin: subprocess, scope, config: undefined },
        { plugin: consumer, scope, config: undefined },
        { plugin: stdio, scope, config: {
          servers: {
            fake: {
              command: ${JSON.stringify(process.execPath)},
              args: [${JSON.stringify(fixtureServer)}],
              env: { LSP_FAKE_DEF: ${JSON.stringify(location)} },
              extensionToLanguage: { '.ts': 'typescript' },
            },
          },
        } },
      ], 'host'))
      await host.start()
      try {
        const result = await lsp.query({ operation: 'goToDefinition', filePath: 'a.ts', position: { line: 0, character: 6 }, workspaceRoot: ${JSON.stringify(ws)} })
        console.log(JSON.stringify(result))
      } finally {
        await host.stop()
      }
    `
    const { exitCode, stdout, stderr } = await execa(process.execPath, ['--input-type=module', '-e', script], {
      cwd: pkgDir,
      stdin: 'ignore',
      timeout: 55_000,
      killSignal: 'SIGKILL',
      reject: false,
    })

    expect(exitCode, `stderr:\n${stderr}`).toBe(0)
    const lastLine = stdout.trim().split('\n').at(-1) ?? ''
    const result = JSON.parse(lastLine) as { kind: string; locations: unknown[] }
    expect(result.kind).toBe('locations')
    expect(result.locations).toHaveLength(1)
  }, 60_000)
})
