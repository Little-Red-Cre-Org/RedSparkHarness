/** Defensive Git sandbox branches that a live bubblewrap run does not reach. */
import { EventEmitter, PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
vi.mock('node:fs/promises', () => ({
  access: vi.fn(),
  realpath: vi.fn(),
  stat: vi.fn(),
  open: vi.fn(),
  readlink: vi.fn(),
}))

const { spawn } = await import('node:child_process')
const fs = await import('node:fs/promises')
const { openGitSandbox } = await import('../src/git-sandbox.ts')

const cwd = '/workspace'
const programs = ['/usr/bin/bwrap', '/usr/bin/git', '/usr/local/libexec/redspark-ci/bwrap']
const directories = ['/usr/lib', '/usr/lib64', '/lib', '/lib64']

function descriptor(name: 'platform' | 'arch', value: string): () => void {
  const previous = Object.getOwnPropertyDescriptor(process, name)
  Object.defineProperty(process, name, { configurable: true, value })
  return () => { if (previous !== undefined) Object.defineProperty(process, name, previous) }
}

async function onLinux<T>(body: () => Promise<T>, arch: string = process.arch === 'arm64' ? 'arm64' : 'x64'): Promise<T> {
  const restorePlatform = descriptor('platform', 'linux')
  const restoreArch = descriptor('arch', arch)
  try {
    return await body()
  } finally {
    restoreArch()
    restorePlatform()
  }
}

function allow(path: string, kind: 'file' | 'dir', options: { uid?: number; mode?: number } = {}): void {
  vi.mocked(fs.access).mockImplementation(async (candidate) => {
    if (!allowed.has(String(candidate))) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  })
  vi.mocked(fs.realpath).mockImplementation(async candidate => real.get(String(candidate)) ?? String(candidate))
  vi.mocked(fs.stat).mockImplementation(async (candidate) => {
    const spec = stats.get(String(candidate))
    if (spec === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return {
      uid: spec.uid, mode: spec.mode, isFile: () => spec.kind === 'file', isDirectory: () => spec.kind === 'dir',
    } as Awaited<ReturnType<typeof fs.stat>>
  })
  const ancestors = [path]
  for (let current = path; current !== '/';) {
    current = current.slice(0, current.lastIndexOf('/')) || '/'
    ancestors.push(current)
  }
  for (const ancestor of ancestors) {
    const leaf = ancestor === path
    stats.set(ancestor, { kind: leaf ? kind : 'dir', uid: options.uid ?? 0, mode: options.mode ?? 0o755 })
    allowed.add(ancestor)
    real.set(ancestor, ancestor)
  }
}

const allowed = new Set<string>()
const real = new Map<string, string>()
const stats = new Map<string, { kind: 'file' | 'dir'; uid: number; mode: number }>()

function installDefaults(): void {
  allowed.clear(); real.clear(); stats.clear()
  for (const path of programs) allow(path, 'file')
  for (const path of directories) allow(path, 'dir')
  vi.mocked(fs.open).mockResolvedValue({ fd: 8, close: vi.fn(async () => {}) } as never)
  vi.mocked(fs.readlink).mockResolvedValue(cwd)
}

interface Child {
  readonly child: EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; stdio: unknown[]; kill: ReturnType<typeof vi.fn> }
  readonly stdout: EventEmitter
  readonly stderr: EventEmitter
  readonly control: PassThrough
}

let current: Child | undefined
let controlMode: 'pipe' | 'missing' = 'pipe'

vi.mocked(spawn).mockImplementation(() => {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const control = new PassThrough()
  const child = new EventEmitter() as Child['child']
  child.stdout = stdout
  child.stderr = stderr
  child.stdio = [undefined, stdout, stderr, 4, controlMode === 'pipe' ? control : { end() {} }]
  child.kill = vi.fn()
  current = { child, stdout, stderr, control }
  return child as never
})

async function runner(env?: string) {
  installDefaults()
  if (env !== undefined) process.env.RSH_CI_GIT_BWRAP = env
  const sandbox = await openGitSandbox(cwd, AbortSignal.timeout(1_000))
  if (typeof sandbox === 'string') throw new Error(sandbox)
  return sandbox
}

it('refuses a non-Linux host before probing executables or opening the workspace', async () => {
  const restorePlatform = descriptor('platform', 'darwin')
  const restoreArch = descriptor('arch', 'arm64')
  installDefaults()
  vi.mocked(fs.access).mockClear()
  vi.mocked(fs.open).mockClear()
  try {
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
    expect(fs.access).not.toHaveBeenCalled()
    expect(fs.open).not.toHaveBeenCalled()
  } finally {
    restoreArch()
    restorePlatform()
  }
})

it('rejects a non-Linux ABI and a CI runner whose real path moved', async () => {
  await onLinux(async () => {
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
  }, 'ia32')
  await onLinux(async () => {
    installDefaults()
    real.set('/usr/local/libexec/redspark-ci/bwrap', '/elsewhere/bwrap')
    process.env.RSH_CI_GIT_BWRAP = '1'
    try {
      await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
    } finally { delete process.env.RSH_CI_GIT_BWRAP }
  })
})

it('reports a missing Git client and an untrusted or irregular system path', async () => {
  await onLinux(async () => {
    installDefaults()
    allowed.delete('/usr/bin/git')
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('missing-client')
    installDefaults()
    stats.set('/usr/bin/bwrap', { kind: 'file', uid: 1, mode: 0o755 })
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
    installDefaults()
    stats.set('/usr/bin/bwrap', { kind: 'file', uid: 0, mode: 0o777 })
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
    installDefaults()
    stats.set('/usr/bin/bwrap', { kind: 'dir', uid: 0, mode: 0o755 })
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
    installDefaults()
    stats.set('/usr', { kind: 'file', uid: 0, mode: 0o755 })
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('missing-client')
    for (const code of ['ENOENT', 'EACCES', 'ENOTDIR'] as const) {
      installDefaults()
      vi.mocked(fs.access).mockRejectedValueOnce(Object.assign(new Error(code), { code }))
      await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
    }
    installDefaults()
    vi.mocked(fs.access).mockRejectedValueOnce(Object.assign(new Error('io'), { code: 'EIO' }))
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).rejects.toMatchObject({ code: 'EIO' })
  })
})

it('closes a workspace whose descriptor does not stay on the admitted path', async () => {
  await onLinux(async () => {
    installDefaults()
    const handle = { fd: 8, close: vi.fn(async () => {}) }
    vi.mocked(fs.open).mockResolvedValue(handle as never)
    vi.mocked(fs.readlink).mockResolvedValue('/other')
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).resolves.toBe('unsupported-workspace')
    expect(handle.close).toHaveBeenCalledOnce()
    vi.mocked(fs.readlink).mockRejectedValue(new Error('descriptor'))
    await expect(openGitSandbox(cwd, AbortSignal.timeout(1_000))).rejects.toThrow('descriptor')
    const aborted = AbortSignal.abort(new Error('before run'))
    await expect(openGitSandbox(cwd, aborted)).rejects.toThrow('before run')
  })
})

it('bounds output, reaps failures, and accepts an arm64 filter', async () => {
  await onLinux(async () => {
    const sandbox = await runner()
    try {
      const truncated = sandbox.run(['status'], 4, AbortSignal.timeout(1_000))
      current?.stdout.emit('data', Buffer.from('abcdef'))
      current?.stdout.emit('data', Buffer.from('more'))
      current?.stderr.emit('data', Buffer.from(`bwrap: ${'x'.repeat(3_000)}`))
      current?.child.emit('close', 1)
      await expect(truncated).resolves.toMatchObject({ truncated: true, sandboxFailed: true, code: 1 })

      const cancelled = new AbortController()
      const stopping = sandbox.run(['status'], 100, cancelled.signal)
      current?.stdout.emit('data', Buffer.from('ab'))
      cancelled.abort('stop')
      current?.stdout.emit('data', Buffer.from('cd'))
      current?.child.emit('close', null)
      await expect(stopping).rejects.toThrow('Git inspection cancelled')

      const reason = new AbortController()
      const named = sandbox.run(['status'], 100, reason.signal)
      reason.abort(new Error('named'))
      current?.child.emit('close', null)
      await expect(named).rejects.toThrow('named')

      const failed = sandbox.run(['status'], 100, AbortSignal.timeout(1_000))
      current?.stdout.emit('error', new Error('stdout'))
      current?.child.emit('close', null)
      await expect(failed).rejects.toThrow('stdout')

      const spawned = sandbox.run(['status'], 100, AbortSignal.timeout(1_000))
      current?.child.emit('error', new Error('spawn'))
      current?.child.emit('close', null)
      await expect(spawned).rejects.toThrow('spawn')

      const stderr = sandbox.run(['status'], 100, AbortSignal.timeout(1_000))
      current?.stderr.emit('error', new Error('stderr'))
      current?.child.emit('close', null)
      await expect(stderr).rejects.toThrow('stderr')

      for (const code of ['EPIPE', 'ECONNRESET', 'EIO']) {
        const work = sandbox.run(['status'], 100, AbortSignal.timeout(1_000))
        current?.control.emit('error', Object.assign(new Error(code), { code }))
        current?.child.emit('close', 0)
        if (code === 'EIO') await expect(work).rejects.toThrow(code)
        else await expect(work).resolves.toMatchObject({ code: 0, sandboxFailed: false })
      }

      controlMode = 'missing'
      const exposed = sandbox.run(['status'], 100, AbortSignal.timeout(1_000))
      current?.child.emit('close', null)
      await expect(exposed).rejects.toThrow('policy descriptor')
      controlMode = 'pipe'
      expect(() => { void sandbox.run(['status'], 1, AbortSignal.abort(new Error('early'))) }).toThrow('early')
    } finally {
      await sandbox.close()
    }
  }, 'arm64')
})
