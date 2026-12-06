/** Native Session source control reads exercise real repositories through the Host RPC handler. */
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ConnectionRpcResult } from '@redspark/rsh-client-connection/native-host'
import type { NativeSourceControlDiff, NativeSourceControlStatus } from '@redspark/rsh-api-workspace-files/native-types'
import { LocalFileSystemBackend, resolveLocalFilesystemConfig } from '@redspark/rsh-fs-local/backend'
import { gitSandboxAvailable } from './git-sandbox-fixture.ts'
import type { NativeHeadlessApplication } from '@redspark/rsh-native-headless/native'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution'
import { SESSION_FORMAT_VERSION, SessionId } from '@redspark/rsh-session/native'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import { NativeWebSessionService, resolveNativeWebSessionConfig } from '../src/native.ts'

const sandboxAvailable = await gitSandboxAvailable()

const id = SessionId('scm-fixture')
const unavailable = (reason: string) => ({ kind: 'unavailable', reason })
const failed = { ok: false, error: { code: 'native/session-scm', message: 'Session source control request failed.', details: {} } }

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', `core.hooksPath=${devNull}`, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args], {
    cwd,
    env: {
      PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR,
      LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_ATTR_NOSYSTEM: '1',
    },
    encoding: 'utf-8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function fixture(cleanup: (fn: () => Promise<void>) => void, options: {
  root?: string
  headerCwd?: string
  remote?: boolean
  parent?: boolean
  origin?: 'subagent'
} = {}) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'dsh-scm-'))
  cleanup(() => rm(dir, { recursive: true, force: true }))
  const cwd = options.root ?? dir
  const fs = new LocalFileSystemBackend(resolveLocalFilesystemConfig({ cwd }))
  cleanup(() => fs.close())
  if (options.remote) vi.spyOn(fs, 'hostPathFor').mockReturnValue(undefined)
  const header = { id, version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false, cwd: options.headerCwd ?? cwd,
    ...(options.parent || options.origin !== undefined ? { parentSession: SessionId('parent') } : {}),
    ...(options.origin === undefined ? {} : { origin: options.origin }) }
  const persistence = {
    stat: async (key: typeof id) => key === id ? { header } : undefined,
  } as unknown as NativeSessionPersistenceOperations
  const active = {
    owners: () => [], onAttached: () => async () => {}, onDetached: () => async () => {},
  } as unknown as NativeActiveSessionOperations
  const host = new NativeWebSessionService(
    { dispose: async () => undefined } as unknown as NativeHeadlessApplication, persistence, active,
    resolveNativeWebSessionConfig({ cwd, provider: 'fixture', model: 'fixture', systemPrompt: 'Answer.',
      maxSteps: 1, builtinTools: false, maxPendingRequests: 8, maxHistoryEvents: 10, maxPromptChars: 100,
      maxFollowBufferBytes: 1024, maxFollowers: 2, maxPendingHumanRequests: 1 }),
    new AbortController().signal, {}, undefined, fs,
  )
  cleanup(() => host.close())
  const call = (endpoint: 'status' | 'diff', payload: object = { sessionId: id }, signal?: AbortSignal) =>
    host.handle(`session/scm/${endpoint}`, payload, signal ?? new AbortController().signal)
  return { cwd, fs, call }
}

async function accepted<T>(result: Promise<ConnectionRpcResult<unknown>>): Promise<T> {
  const reply = await result
  if (!reply.ok) throw new Error(reply.error.message)
  return reply.value as T
}

function snapshot(call: Awaited<ReturnType<typeof fixture>>['call']) {
  return accepted<NativeSourceControlStatus>(call('status'))
}

it.skipIf(!sandboxAvailable)('reads distinct staged and working patches and leaves the index unchanged', async ({ onTestFinished }) => {
  const { cwd, call } = await fixture(onTestFinished)
  const name = '--中文 空格.txt'
  git(cwd, 'init', '-b', 'trial')
  await writeFile(join(cwd, name), 'base\n')
  git(cwd, 'add', '--', name)
  git(cwd, 'commit', '-m', 'base')
  await writeFile(join(cwd, 'staged.bin'), Buffer.from([0, 42, 255]))
  git(cwd, 'add', 'staged.bin')
  await writeFile(join(cwd, name), 'staged\n')
  git(cwd, 'add', '--', name)
  await writeFile(join(cwd, name), 'working\n')
  await writeFile(join(cwd, '新 文件.txt'), 'hello 世界\n')
  await writeFile(join(cwd, 'data.bin'), Buffer.from([0, 42, 255]))
  const indexBefore = await readFile(join(cwd, '.git', 'index'))

  const status = await snapshot(call)
  expect(status).toEqual({ kind: 'git', branch: 'trial', truncated: false, changes: [
    { path: name, group: 'staged', status: 'M' }, { path: name, group: 'working', status: 'M' },
    { path: 'staged.bin', group: 'staged', status: 'A' }, { path: 'data.bin', group: 'untracked', status: '?' }, { path: '新 文件.txt', group: 'untracked', status: '?' },
  ] })
  if (status.kind !== 'git') throw new Error('Expected Git status')
  const patches = await Promise.all(status.changes.map(change => accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change }))))
  expect(patches.map(patch => patch.truncated)).toEqual([false, false, false, false, false])
  expect(patches[0]?.text).toContain(`+++ b/${name}`)
  expect(patches[1]?.text).toContain(`+++ b/${name}`)
  expect(patches[0]?.text).toContain('-base\n+staged\n')
  expect(patches[1]?.text).toContain('-staged\n+working\n')
  expect(patches[2]?.text).toContain('Binary files /dev/null')
  expect(patches[3]?.text).toContain('Binary files /dev/null')
  expect(patches[4]?.text).toContain('+hello 世界\n')
  expect(await readFile(join(cwd, '.git', 'index'))).toEqual(indexBefore)
})

it.skipIf(!sandboxAvailable)('keeps a staged rename paired while the working patch uses its destination', async ({ onTestFinished }) => {
  const { cwd, call } = await fixture(onTestFinished)
  git(cwd, 'init', '-b', 'trial')
  await writeFile(join(cwd, 'original.txt'), 'base\n')
  git(cwd, 'add', 'original.txt')
  git(cwd, 'commit', '-m', 'base')
  git(cwd, 'mv', 'original.txt', 'renamed.txt')
  await writeFile(join(cwd, 'renamed.txt'), 'work\n')
  const staged = { path: 'renamed.txt', originalPath: 'original.txt', group: 'staged', status: 'R' }
  const working = { path: 'renamed.txt', group: 'working', status: 'M' }
  await expect(snapshot(call)).resolves.toMatchObject({ changes: [staged, working] })
  const stagedPatch = await accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change: staged }))
  expect(stagedPatch.text).toContain('rename from original.txt\nrename to renamed.txt')
  const workingPatch = await accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change: working }))
  expect(workingPatch.text).toContain('-base\n+work\n')
  await expect(call('diff', { sessionId: id, change: { ...staged, originalPath: 'unrelated.txt' } })).resolves.toEqual(failed)
})

it.skipIf(!sandboxAvailable)('reads an unborn branch and reports a detached HEAD without a branch name', async ({ onTestFinished }) => {
  const { cwd, call } = await fixture(onTestFinished)
  git(cwd, 'init', '-b', 'trial')
  await writeFile(join(cwd, 'added.txt'), 'new\n')
  git(cwd, 'add', 'added.txt')
  const change = { path: 'added.txt', group: 'staged', status: 'A' }
  await expect(snapshot(call)).resolves.toEqual({ kind: 'git', branch: 'trial', changes: [change], truncated: false })
  const patch = await accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change }))
  expect(patch.text).toContain('+new\n')
  git(cwd, 'commit', '-m', 'base')
  git(cwd, 'checkout', '--detach')
  await expect(snapshot(call)).resolves.toEqual({ kind: 'git', changes: [], truncated: false })
})

it.skipIf(!sandboxAvailable)('reports conflict rows and reads their combined patch', async ({ onTestFinished }) => {
  const { cwd, call } = await fixture(onTestFinished)
  git(cwd, 'init', '-b', 'trial')
  const path = join(cwd, 'conflict.txt')
  await writeFile(path, 'base\n')
  git(cwd, 'add', 'conflict.txt')
  git(cwd, 'commit', '-m', 'base')
  git(cwd, 'checkout', '-b', 'other')
  await writeFile(path, 'other\n')
  git(cwd, 'commit', '-am', 'other')
  git(cwd, 'checkout', 'trial')
  await writeFile(path, 'trial\n')
  git(cwd, 'commit', '-am', 'trial')
  expect(() => git(cwd, 'merge', 'other')).toThrow()
  const change = { path: 'conflict.txt', group: 'conflict', status: 'UU' }
  await expect(snapshot(call)).resolves.toMatchObject({ changes: [change] })
  const patch = await accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change }))
  expect(patch.text).toContain('diff --cc conflict.txt')
})

it.skipIf(!sandboxAvailable)('keeps Git metadata, pathspecs and working file reads inside the admitted scope', async ({ onTestFinished }) => {
  const outer = await fixture(onTestFinished)
  git(outer.cwd, 'init', '-b', 'trial')
  const child = join(outer.cwd, 'child')
  await mkdir(child)
  const nested = await fixture(onTestFinished, { root: child })
  await expect(snapshot(nested.call)).resolves.toEqual(unavailable('not-repository'))
  await expect(outer.call('status', { sessionId: 'unknown' })).resolves.toEqual(failed)
  for (const path of ['../secret', '/absolute', 'C:/absolute', 'child/../secret', '.git/config', 'absent']) {
    await expect(outer.call('diff', { sessionId: id, change: { path, group: 'untracked', status: '?' } })).resolves.toEqual(failed)
  }
  await writeFile(join(child, '.git'), `gitdir: ${join(outer.cwd, '.git')}\n`)
  await expect(snapshot(nested.call)).resolves.toEqual(unavailable('unsupported-workspace'))
  const unmapped = await fixture(onTestFinished, { root: outer.cwd, remote: true })
  const resolve = vi.spyOn(unmapped.fs, 'resolve')
  await expect(snapshot(unmapped.call)).resolves.toEqual(unavailable('unsupported-workspace'))
  expect(resolve).not.toHaveBeenCalled()
  const unrelated = await fixture(onTestFinished, { headerCwd: outer.cwd })
  await expect(snapshot(unrelated.call)).resolves.toEqual(unavailable('unsupported-workspace'))
  const fork = await fixture(onTestFinished, { root: outer.cwd, parent: true })
  await expect(snapshot(fork.call)).resolves.toMatchObject({ kind: 'git', branch: 'trial' })
  const delegated = await fixture(onTestFinished, { root: outer.cwd, origin: 'subagent' })
  await expect(snapshot(delegated.call)).resolves.toEqual(unavailable('unsupported-workspace'))
})

it.skipIf(!sandboxAvailable)('does not follow an untracked link or interpret literal pathspec characters', async ({ onTestFinished }) => {
  const outer = await fixture(onTestFinished)
  const { cwd, call } = await fixture(onTestFinished)
  git(cwd, 'init', '-b', 'trial')
  const secret = join(outer.cwd, 'secret')
  await writeFile(secret, 'outside content')
  await symlink(secret, join(cwd, 'link'))
  await writeFile(join(cwd, 'literal[ab].txt'), 'base\n')
  await writeFile(join(cwd, 'literala.txt'), 'base\n')
  git(cwd, 'add', '.')
  git(cwd, 'reset', '--', 'link')
  git(cwd, 'commit', '-m', 'base')
  await writeFile(join(cwd, 'literal[ab].txt'), 'inside\n')
  await writeFile(join(cwd, 'literala.txt'), 'other\n')
  const change = { path: 'literal[ab].txt', group: 'working', status: 'M' }
  const patch = await accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change }))
  expect(patch.text).toContain('+inside')
  expect(patch.text).not.toContain('+other')
  await expect(call('diff', { sessionId: id, change: { path: 'link', group: 'untracked', status: '?' } })).resolves.toEqual(failed)
})

it.skipIf(!sandboxAvailable)('ignores configured external diff, text conversion, fsmonitor and clean filters', async ({ onTestFinished }) => {
  const { cwd, call } = await fixture(onTestFinished)
  git(cwd, 'init', '-b', 'trial')
  await writeFile(join(cwd, '.gitattributes'), '*.txt diff=probe filter=probe\n')
  await writeFile(join(cwd, 'notes.txt'), 'base\n')
  git(cwd, 'add', '.')
  git(cwd, 'commit', '-m', 'base')
  git(cwd, 'config', 'core.fsmonitor', './record')
  git(cwd, 'config', 'diff.external', './record')
  git(cwd, 'config', 'diff.probe.command', './record')
  git(cwd, 'config', 'diff.probe.textconv', './record')
  git(cwd, 'config', 'filter.probe.clean', './record')
  git(cwd, 'config', 'filter.probe.process', './record')
  git(cwd, 'config', 'filter.probe.required', 'true')
  await writeFile(join(cwd, 'record'), '#!/bin/sh\nprintf ran >> invoked\ncat\n')
  if (process.platform !== 'win32') await chmod(join(cwd, 'record'), 0o700)
  await writeFile(join(cwd, 'notes.txt'), 'working\n')
  const change = { path: 'notes.txt', group: 'working', status: 'M' }
  const status = await snapshot(call)
  if (status.kind !== 'git') throw new Error('Expected Git status')
  expect(status.changes).toContainEqual(change)
  const patch = await accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change }))
  expect(patch.text).toContain('+working\n')
  await expect(readFile(join(cwd, 'invoked'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it.skipIf(!sandboxAvailable)('bounds complete status records and multibyte patches', async ({ onTestFinished }) => {
  const { cwd, call } = await fixture(onTestFinished)
  git(cwd, 'init', '-b', 'trial')
  const path = 'big.txt'
  await writeFile(join(cwd, path), '界'.repeat(100_000))
  const patch = await accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change: { path, group: 'untracked', status: '?' } }))
  expect(patch.truncated).toBe(true)
  expect(patch.text).toContain('+界')
  expect(patch.text).not.toContain('\uFFFD')
  expect(Buffer.byteLength(JSON.stringify(patch))).toBeLessThanOrEqual(512 * 1024)
  for (let first = 0; first < 2_010; first += 100) {
    await Promise.all(Array.from({ length: Math.min(100, 2_010 - first) }, (_, index) =>
      writeFile(join(cwd, `文件-${first + index}`), '')))
  }
  const status = await snapshot(call)
  expect(status.kind).toBe('git')
  if (status.kind !== 'git') throw new Error('Expected Git status')
  expect(status.truncated).toBe(true)
  expect(status.changes).toHaveLength(2_000)
  expect(status.changes.every(change => change.path === path || /^文件-\d+$/u.test(change.path))).toBe(true)
  expect(Buffer.byteLength(JSON.stringify(status))).toBeLessThanOrEqual(512 * 1024)
})

it.skipIf(!sandboxAvailable)('uses system Git with a workspace executable on PATH', async ({ onTestFinished }) => {
  const { cwd, call } = await fixture(onTestFinished)
  git(cwd, 'init', '-b', 'trial')
  const fake = join(cwd, 'git')
  await writeFile(fake, '#!/bin/sh\nexit 42\n')
  await chmod(fake, 0o700)
  vi.stubEnv('PATH', cwd)
  try {
    await expect(snapshot(call)).resolves.toMatchObject({ kind: 'git', branch: 'trial' })
  } finally {
    vi.unstubAllEnvs()
  }
})

it.skipIf(!sandboxAvailable)('rejects included config, non-regular git metadata and an oversized untracked file', async ({ onTestFinished }) => {
  const { cwd, call } = await fixture(onTestFinished)
  git(cwd, 'init', '-b', 'trial')
  await writeFile(join(cwd, 'tracked.txt'), 'base\n')
  git(cwd, 'add', 'tracked.txt')
  git(cwd, 'commit', '-m', 'base')
  git(cwd, 'config', '--local', 'include.path', '../outside')
  await expect(snapshot(call)).resolves.toEqual(unavailable('unsupported-workspace'))
  git(cwd, 'config', '--local', '--unset', 'include.path')
  await writeFile(join(cwd, 'big.txt'), 'x'.repeat(300_000))
  const status = await snapshot(call)
  if (status.kind !== 'git') throw new Error('expected git')
  const big = status.changes.find(change => change.path === 'big.txt')
  if (big === undefined) throw new Error('missing untracked file')
  const patch = await accepted<NativeSourceControlDiff>(call('diff', { sessionId: id, change: big }))
  expect(patch.truncated).toBe(true)
})
