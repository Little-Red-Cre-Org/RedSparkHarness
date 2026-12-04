/** Local spill writes and startup cleanup through their Native Host installation. */
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { ToolCallId } from '@redspark/rsh-llm/brand'
import { SessionId } from '@redspark/rsh-session/native'
import type { SaveTextSpill, SpillOperations } from '@redspark/rsh-spill'
import { plugin, type LocalSpillConfig, privateRoot, sessionDir } from '../src/index.ts'
import * as cleanup from '../src/cleanup.ts'

const gather = cleanup.gatherSweepRoots
const day = 86_400_000
const live = new AbortController().signal
let base: string
let root: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'rsh-local-spill-test-'))
  root = join(base, 'configured')
  await mkdir(root)
  vi.spyOn(cleanup, 'gatherSweepRoots').mockImplementation((activeRoot, warn) => gather(activeRoot, warn, base))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(base, { recursive: true, force: true })
})

const request: SaveTextSpill = {
  owner: { sessionId: SessionId('sess-1') },
  source: { kind: 'tool', toolName: 'grep', callId: ToolCallId('call-1'), label: 'result' },
  suggestedName: 'grep.txt',
  content: 'résultat complet',
}

async function install(config: LocalSpillConfig) {
  let store: SpillOperations | undefined
  const scope = new NativeScope()
  const capture: NativePlugin = {
    apiVersion: 1, name: 'capture-spill', targets: ['host'], requires: ['spillStore'], provides: [],
    resolve: () => (context) => { store = context.require('spillStore') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin, scope, config }, { plugin: capture, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (store === undefined) {
    await host.stop()
    throw new Error('missing Native spill store')
  }
  return { host, store }
}

async function aged(name: string, days: number): Promise<string> {
  const owner = sessionDir(root, name)
  await mkdir(owner)
  const path = join(owner, 'content.txt')
  await writeFile(path, name)
  const mtime = (Date.now() - days * day) / 1000
  await utimes(path, mtime, mtime)
  return path
}

it('writes exact UTF-8 bytes under the Session directory for a relative configured root', async () => {
  const { host, store } = await install({ root: relative(process.cwd(), root), cleanupPeriodDays: 0 })
  try {
    const ref = await store.saveText(request, live)
    expect(dirname(ref.locator)).toBe(sessionDir(root, request.owner.sessionId))
    expect(await readFile(ref.locator, 'utf8')).toBe(request.content)
    expect(ref.bytes).toBe(Buffer.byteLength(request.content, 'utf8'))
    expect(ref.retrievalHint).toBe('Use read with offset/limit, or grep this path to search within it.')
    const cancelled = AbortSignal.abort(new Error('cancelled before save'))
    expect(() => store.saveText(request, cancelled)).toThrow('cancelled before save')
  } finally {
    await host.stop()
  }
  expect(() => store.saveText(request, live)).toThrow('Provider is closed')
})

it('uses the private process root when a path is omitted', async () => {
  const { host, store } = await install({ cleanupPeriodDays: 0 })
  try {
    const ref = await store.saveText(request, live)
    try {
      expect(dirname(ref.locator)).toBe(sessionDir(privateRoot(), request.owner.sessionId))
    } finally {
      await rm(ref.locator, { force: true })
    }
  } finally {
    await host.stop()
  }
})

it('reports a real storage failure', async () => {
  const file = join(base, 'file-instead-of-root')
  await writeFile(file, 'file')
  const { host, store } = await install({ root: file, cleanupPeriodDays: 0 })
  try {
    await expect(store.saveText(request, live)).rejects.toThrow()
  } finally {
    await host.stop()
  }
})

it.each([-1, 1.5])('rejects invalid cleanup age %s before activation', async (cleanupPeriodDays) => {
  await expect(install({ root, cleanupPeriodDays })).rejects.toThrow()
})

it('expires files older than the default 30 days and retains fresh files after Host stop', async () => {
  const old = await aged('old', 40)
  const fresh = await aged('fresh', 1)
  const { host } = await install({ root })
  await host.stop()
  expect(existsSync(old)).toBe(false)
  expect(existsSync(dirname(old))).toBe(false)
  expect(existsSync(fresh)).toBe(true)
  expect(existsSync(root)).toBe(true)
})

it('never starts the cleanup sweep when configured with zero', async () => {
  const old = await aged('old', 400)
  const { host } = await install({ root, cleanupPeriodDays: 0 })
  await host.stop()
  expect(cleanup.gatherSweepRoots).not.toHaveBeenCalled()
  expect(existsSync(old)).toBe(true)
})

it('makes the Provider available while its startup sweep runs and drains it on Host stop', async () => {
  const old = await aged('old', 40)
  const barrier = Promise.withResolvers<undefined>()
  vi.mocked(cleanup.gatherSweepRoots).mockImplementation(async () => {
    await barrier.promise
    return [{ path: root, pruneWhenEmpty: false }]
  })
  const { host, store } = await install({ root })
  let stopped = false
  try {
    const ref = await store.saveText(request, live)
    expect(await readFile(ref.locator, 'utf8')).toBe(request.content)
    const stop = host.stop().then(() => { stopped = true })
    await Promise.race([stop, new Promise<void>(resolve => setImmediate(resolve))])
    expect(stopped).toBe(false)
    expect(existsSync(old)).toBe(true)
    barrier.resolve(undefined)
    await stop
    expect(existsSync(old)).toBe(false)
  } finally {
    barrier.resolve(undefined)
    await host.stop()
  }
})
