/** Packaged ripgrep discovery and error classification through the Native tool registry. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import type { NativeToolRegistry } from '@redspark/rsh-native-tools'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { plugin as subprocessPlugin } from '@redspark/rsh-subprocess-local/native'
import { plugin } from '../src/native.ts'

let dir: string
let host: NativeHost
let tools: NativeToolRegistry
let releaseAgent: () => Promise<void>
let callCounter = 0
let agent: { id: ReturnType<typeof NativeAgentId>; scope: NativeScope }

function call(name: string, args: unknown, cwd = dir, signal = new AbortController().signal) {
  const id = SessionId(`it-search-${++callCounter}`)
  const session = Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd })
  return tools.execute({
    agent, session, signal, callId: ToolCallId(`it-${callCounter}`), name, arguments: args,
    appendEvent: async (type, data, ...opts) => session.append(type, data, ...opts),
  })
}

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(b => b.type === 'text').map(b => b.text).join('')
}

describe('search tools over the real subprocess service + the packaged rg', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dsh-search-int-'))
    await mkdir(join(dir, 'src'), { recursive: true })
    await mkdir(join(dir, '.git'), { recursive: true })
    await mkdir(join(dir, 'spaced dir'), { recursive: true })
    await writeFile(join(dir, 'src', 'alpha.ts'), 'export const alpha = 1\n// TODO: refit alpha\n')
    await writeFile(join(dir, 'src', 'beta.ts'), 'export const beta = 2\n')
    await writeFile(join(dir, 'notes.md'), 'alpha appears here too\n')
    await writeFile(join(dir, '.hidden.ts'), 'export const hidden = 3\n')
    await writeFile(join(dir, '.git', 'config.ts'), 'never listed\n')
    await writeFile(join(dir, 'spaced dir', "wei'rd name.ts"), 'const inside = true\n')
    // Deterministic --sort=modified order: alpha oldest, beta newest.
    await utimes(join(dir, 'src', 'alpha.ts'), new Date(2000, 0, 1), new Date(2000, 0, 1))
    await utimes(join(dir, 'src', 'beta.ts'), new Date(2020, 0, 1), new Date(2020, 0, 1))

    const scope = new NativeScope()
    let agents!: NativeAgentRegistry
    const observer: NativePlugin = {
      apiVersion: 1, name: 'search-integration-observer', targets: ['host'], requires: ['agents', 'tools'], provides: [],
      resolve: () => (context) => {
        agents = context.require('agents')
        tools = context.require('tools')
      },
    }
    host = new NativeHost(resolveInstallation([
      { plugin: agentsPlugin, scope, config: undefined },
      { plugin: toolsPlugin, scope, config: undefined },
      { plugin: subprocessPlugin, scope, config: undefined },
      { plugin, scope, config: { sampleOverCapGlobResults: true } },
      { plugin: observer, scope, config: undefined },
    ], 'host'))
    await host.start()
    agent = { id: NativeAgentId('search-integration-agent'), scope }
    releaseAgent = agents.register(agent)
  })

  afterEach(async () => {
    await releaseAgent?.()
    await host?.stop()
    await rm(dir, { recursive: true, force: true })
  })

  describe('glob', () => {
    it('discovers files by pattern, sorted by modification time, hidden included, .git excluded', async () => {
      const result = await call('glob', { pattern: '**/*.ts' })
      expect(result.isError).toBe(false)
      const paths = text(result).split('\n')
      expect(paths.indexOf(join('src', 'alpha.ts'))).toBeLessThan(paths.indexOf(join('src', 'beta.ts')))
      expect(paths).toContain('.hidden.ts')
      expect(paths).toContain(join('spaced dir', "wei'rd name.ts"))
      expect(paths).not.toContain(join('.git', 'config.ts'))
      expect(paths).not.toContain('notes.md')
    })

    it('scopes to a directory search root (path arg)', async () => {
      const result = await call('glob', { pattern: '*.ts', path: 'src' })
      expect(text(result).split('\n').sort()).toEqual([join('src', 'alpha.ts'), join('src', 'beta.ts')])
    })

    it('reports zero discoveries as No files found', async () => {
      expect(text(await call('glob', { pattern: '*.nomatch' }))).toBe('No files found')
    })

    it('excludes VCS internals even when the search root IS the VCS directory', async () => {
      // The prune glob alone never matches root-prefixed paths when rg is
      // rooted at .git; the paired contents glob keeps the exclusion airtight.
      expect(text(await call('glob', { pattern: '*', path: '.git' }))).toBe('No files found')
    })

    it('classifies an invalid glob as SEARCH_INVALID_PATTERN', async () => {
      await expect(call('glob', { pattern: '[' }))
        .rejects.toMatchObject({ name: 'SearchError', code: 'SEARCH_INVALID_PATTERN' })
    })
  })

  describe('grep', () => {
    it('greps a directory tree with grouped, line-numbered output', async () => {
      const result = await call('grep', { pattern: 'alpha' })
      expect(result.isError).toBe(false)
      const output = text(result)
      expect(output).toContain('Found 3 matches')
      expect(output).toContain(`${join('src', 'alpha.ts')}\nLine 1: export const alpha = 1\nLine 2: // TODO: refit alpha`)
      expect(output).toContain('notes.md\nLine 1: alpha appears here too')
    })

    it('greps a single FILE target', async () => {
      const result = await call('grep', { pattern: 'alpha', path: 'notes.md' })
      expect(text(result)).toBe('Found 1 match\n\nnotes.md\nLine 1: alpha appears here too')
    })

    it('greps a directory target with an include filter', async () => {
      const result = await call('grep', { pattern: 'alpha', path: '.', include: '*.ts' })
      const output = text(result)
      expect(output).toContain('alpha.ts')
      expect(output).not.toContain('notes.md')
    })

    it('a hostile pattern stays inert (a plain argv element, the world untouched)', async () => {
      // There is no shell layer between the argv vector and rg, so the pattern
      // is a literal regex — but the world-untouched guarantee is the shipped
      // contract, and a future shell-wrapping change must not reintroduce it.
      // The canary name carries no path so the regex stays valid on every
      // platform (a Windows path's backslashes would be regex escapes).
      const canary = join(dir, 'pwned')
      const result = await call('grep', { pattern: '$(touch pwned)' })
      expect(result.isError).toBe(false) // exit 1: found nothing, executed nothing
      expect(text(result)).toBe('No matches found')
      expect(existsSync(canary)).toBe(false)
    })

    it('a leading-dash pattern is a pattern, not a flag', async () => {
      await writeFile(join(dir, 'dashes.txt'), 'value --flag value\n')
      const result = await call('grep', { pattern: '--flag', path: 'dashes.txt' })
      expect(text(result)).toBe('Found 1 match\n\ndashes.txt\nLine 1: value --flag value')
    })

    it('classifies a real rg regex error as SEARCH_INVALID_PATTERN', async () => {
      await expect(call('grep', { pattern: '(unclosed' }))
        .rejects.toMatchObject({ name: 'SearchError', code: 'SEARCH_INVALID_PATTERN' })
    })

    it('classifies a missing target as SEARCH_FAILED', async () => {
      await expect(call('grep', { pattern: 'x', path: 'no-such-dir' }))
        .rejects.toMatchObject({ name: 'SearchError', code: 'SEARCH_FAILED' })
    })
  })

  describe('per-session cwd', () => {
    it('resolves the search in the SESSION workspace, not the process cwd', async () => {
      const sessionDir = await mkdtemp(join(tmpdir(), 'dsh-search-session-'))
      try {
        await writeFile(join(sessionDir, 'only-here.ts'), 'const sessionFile = true\n')
        const globbed = await call('glob', { pattern: '*.ts' }, sessionDir)
        expect(text(globbed)).toBe('only-here.ts')
        const grepped = await call('grep', { pattern: 'sessionFile' }, sessionDir)
        expect(text(grepped)).toContain('only-here.ts\nLine 1: const sessionFile = true')
      } finally {
        await rm(sessionDir, { recursive: true, force: true })
      }
    })
  })

  describe('pre-dispatch cancellation and spawn failures', () => {
    it('rejects a pre-aborted registry call with the caller cancellation', async () => {
      const controller = new AbortController()
      const cancelled = new Error('search cancelled')
      controller.abort(cancelled)
      await expect(call('grep', { pattern: 'x' }, dir, controller.signal)).rejects.toBe(cancelled)
    })

    it('reports the process failure when the session cwd is missing', async () => {
      const gone = join(dir, 'deleted-session-dir')
      await expect(call('glob', { pattern: '*' }, gone)).rejects.toMatchObject({
        name: 'SearchError', code: 'SEARCH_FAILED',
        message: expect.stringContaining('subprocess failed before reporting an outcome') as unknown,
      })
    })
  })
})
