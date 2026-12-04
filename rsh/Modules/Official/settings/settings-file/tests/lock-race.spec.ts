// A temp-file write failure cannot be timed from outside. The `fs/promises` API
// injects it once so the test can prove that the writer lock still releases.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation } from '@redspark/rsh-native-runtime'
import z from '@redspark/schemastery'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plugin } from '../src/native.ts'
import { registerTestSection, startFileSettings } from './native-fixture.ts'

const state = vi.hoisted(() => ({
  failTempWrite: false,
  failDocumentCreate: false,
  holdDocumentCreate: false,
  documentCreateStarted: undefined as (() => void) | undefined,
  continueDocumentCreate: undefined as Promise<void> | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    writeFile: (async (path: unknown, ...rest: never[]) => {
      if (state.holdDocumentCreate && String(path).endsWith('settings.yaml')) {
        state.holdDocumentCreate = false
        state.documentCreateStarted!()
        await state.continueDocumentCreate!
      }
      if (state.failDocumentCreate && String(path).endsWith('settings.yaml')) {
        state.failDocumentCreate = false
        throw Object.assign(new Error('ENOSPC: injected document create failure'), { code: 'ENOSPC' })
      }
      if (state.failTempWrite && String(path).endsWith('.tmp')) {
        state.failTempWrite = false
        throw Object.assign(new Error('ENOSPC: injected writeFile failure'), { code: 'ENOSPC' })
      }
      return (actual.writeFile as (path: unknown, ...args: never[]) => Promise<void>)(path, ...rest)
    }) as typeof actual.writeFile,
  }
})

const AlphaSchema: z<{ value: number }> = z.object({ value: z.number().default(0) })

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  state.failTempWrite = false
  state.failDocumentCreate = false
  state.holdDocumentCreate = false
  state.documentCreateStarted = undefined
  state.continueDocumentCreate = undefined
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-settings-lockrace-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function boot(config: unknown) {
  const installed = await startFileSettings(config)
  cleanups.push(installed.close)
  return installed
}

describe('writer-lock failure cleanup', () => {
  it('drains an in-flight exclusive document create during Host shutdown', async () => {
    const dir = await tempDir()
    const path = join(dir, 'settings.yaml')
    const scope = new NativeScope()
    const host = new NativeHost(resolveInstallation([{ plugin, scope, config: { path, watch: false } }], 'host'))
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    state.documentCreateStarted = () => { started.resolve(undefined) }
    state.continueDocumentCreate = release.promise
    state.holdDocumentCreate = true
    const published: number[] = []
    host.events.on(scope, 'settings/document-updated', (_ns, revision) => { published.push(revision) })

    const mounting = host.start()
    void mounting.catch(() => undefined)
    try {
      await started.promise
      let stopped = false
      const stopping = host.stop().then(() => { stopped = true }, (error: unknown) => {
        stopped = true
        return error
      })
      await Promise.resolve()
      expect(stopped).toBe(false)
      release.resolve(undefined)
      await expect(mounting).rejects.toMatchObject({ name: 'AbortError' })
      await expect(stopping).resolves.toMatchObject({ name: 'AbortError' })
      expect(stopped).toBe(true)
      expect(await readFile(path, 'utf8')).toBe('')
      expect(published).toEqual([])
    } finally {
      release.resolve(undefined)
      await host.stop().catch((error: unknown) => {
        if (!(error instanceof Error) || error.name !== 'AbortError') throw error
      })
    }
  })

  it('surfaces an exclusive document-create failure and releases the lock', async () => {
    const dir = await tempDir()
    const path = join(dir, 'settings.yaml')
    state.failDocumentCreate = true
    await expect(boot({ path, watch: false })).rejects.toThrow(/ENOSPC/)
    await expect(access(`${path}.lock`)).rejects.toThrow()
  })

  it('cleans up the temp file and releases the lock when the write fails mid-cycle', async () => {
    const dir = await tempDir()
    const path = join(dir, 'settings.yaml')
    await writeFile(path, 'alpha:\n  value: 1\n')
    const ctx = await boot({ path, watch: false })
    const scope = registerTestSection(ctx.settings, 'alpha', AlphaSchema)
    state.failTempWrite = true
    await expect(scope.update({ value: 9 })).rejects.toThrow(/ENOSPC/)
    // The document is untouched and the writer lock was released on the way out.
    expect(await readFile(path, 'utf8')).toContain('value: 1')
    await expect(access(`${path}.lock`)).rejects.toThrow()
  })
})
