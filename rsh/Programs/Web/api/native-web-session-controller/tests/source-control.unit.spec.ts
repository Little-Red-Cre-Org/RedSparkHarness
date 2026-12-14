/** Source-control parsing and refusal branches without a live Git sandbox. */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { NativeSourceControlChange } from '@redspark/rsh-api-workspace-files/native-types'
import type { GitSandbox, GitSandboxResult } from '../src/git-sandbox.ts'

const openGitSandbox = vi.fn<(cwd: string, signal: AbortSignal) => Promise<GitSandbox | 'missing-client' | 'unsupported-workspace'>>()
vi.mock('../src/git-sandbox.ts', () => ({ openGitSandbox: (...args: [string, AbortSignal]) => openGitSandbox(...args) }))

const { gitWorkspaceDiff, gitWorkspaceStatus } = await import('../src/source-control.ts')

const signal = AbortSignal.timeout(1_000)

function result(output: Buffer | string, extra: Partial<GitSandboxResult> = {}): GitSandboxResult {
  return { code: 0, output: Buffer.from(output), truncated: false, sandboxFailed: false, ...extra }
}

function sandbox(script: (args: readonly string[]) => GitSandboxResult | Promise<GitSandboxResult>): GitSandbox {
  return { run: async args => script(args), close: async () => {} }
}

async function repo(name: string, prepare?: (git: string) => Promise<void>): Promise<string> {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), name)))
  const git = join(cwd, '.git')
  await mkdir(git)
  if (prepare !== undefined) await prepare(git)
  return cwd
}

const config = 'core.bare\u0000'
const status = '# branch.head trial\u0000# branch.oid abc\u00001 .M N... 100644 100644 100644 abc def notes.txt\u0000'

it('parses ordinary status and refuses an unavailable sandbox or metadata', async () => {
  const cwd = await repo('dsh-scm-unit-')
  try {
    openGitSandbox.mockResolvedValueOnce(sandbox(args => result(args.includes('status') ? status : config)))
    const parsed = await gitWorkspaceStatus(cwd, signal)
    expect(parsed).toMatchObject({ kind: 'git', branch: 'trial' })
    if (parsed.kind !== 'git') throw new Error('git')
    expect(parsed.changes).toEqual([{ path: 'notes.txt', group: 'working', status: 'M' }])
    openGitSandbox.mockResolvedValueOnce('missing-client')
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'missing-client' })
    openGitSandbox.mockResolvedValueOnce(sandbox(() => result('', { sandboxFailed: true })))
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'unsupported-workspace' })
    openGitSandbox.mockResolvedValueOnce(sandbox(() => result('', { code: 1 })))
    await expect(gitWorkspaceStatus(cwd, signal)).rejects.toThrow('configuration')
    openGitSandbox.mockResolvedValueOnce(sandbox(() => result('include.path\u0000', {})))
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'unsupported-workspace' })
    const filters = Array.from({ length: 33 }, (_, index) => `filter.f${index}.clean`).join('\u0000') + '\u0000'
    openGitSandbox.mockResolvedValueOnce(sandbox(() => result(filters)))
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'unsupported-workspace' })
    openGitSandbox.mockResolvedValueOnce(sandbox(() => result('filter.bad=name.clean\u0000')))
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'unsupported-workspace' })
    await symlink('elsewhere', join(cwd, '.git', 'HEAD'))
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'unsupported-workspace' })
    await rm(join(cwd, '.git', 'HEAD'))
    await symlink('elsewhere', join(cwd, '.git', 'commondir'))
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'unsupported-workspace' })
  } finally { await rm(cwd, { recursive: true, force: true }) }
})

it('skips undecodable and disallowed status rows and bounds a surrogate diff', async () => {
  const cwd = await repo('dsh-scm-parse-')
  try {
    const broken = Buffer.concat([
      Buffer.from('# branch.head (detached)\u0000# other\u0000'),
      Buffer.from([0xff, 0xfe]), Buffer.from('\u0000'),
      Buffer.from('2 R. N... 100644 100644 100644 abc def R100 new.txt\u0000'),
      Buffer.from('1 XY N... 100644 100644 100644 abc def weird.txt\u0000'),
      Buffer.from('? ../outside\u0000? .git/config\u0000'),
      Buffer.from('u UU N... 100644 100644 100644 100644 abc def ghi conflict.txt\u0000'),
    ])
    openGitSandbox.mockResolvedValueOnce(sandbox(args => result(args.includes('status') ? broken : config)))
    const parsed = await gitWorkspaceStatus(cwd, signal)
    expect(parsed).toMatchObject({ kind: 'git', truncated: true })
    if (parsed.kind !== 'git') throw new Error('expected git')
    expect(parsed.branch).toBeUndefined()
    expect(parsed.changes.some(change => change.path === 'conflict.txt' && change.group === 'conflict')).toBe(true)

    const change: NativeSourceControlChange = { path: 'notes.txt', group: 'working', status: 'M' }
    const huge = `${'a'.repeat(600_000)}\uD800`
    openGitSandbox.mockImplementation(async () => sandbox((args) => {
      if (args.includes('status')) return result('# branch.head trial\u00001 .M N... 100644 100644 100644 abc def notes.txt\u0000')
      if (args.includes('diff')) return result(huge)
      return result(config)
    }))
    const patch = await gitWorkspaceDiff(cwd, change, async () => { throw new Error('unused') }, signal)
    expect(patch.truncated).toBe(true)
    expect(patch.text.endsWith('\uD800')).toBe(false)

    const untracked: NativeSourceControlChange = { path: 'empty.sh', group: 'untracked', status: '?' }
    openGitSandbox.mockImplementation(async () => sandbox(args => args.includes('status')
      ? result('# branch.head trial\u0000? empty.sh\u0000? plain.txt\u0000? a b.txt\u0000') : result(config)))
    const empty = await gitWorkspaceDiff(cwd, untracked, async () => ({ bytes: Buffer.alloc(0), executable: true }), signal)
    expect(empty.text).toContain('new file mode 100755')
    const plain = await gitWorkspaceDiff(cwd, { ...untracked, path: 'plain.txt' }, async () => ({ bytes: Buffer.from('hello'), executable: false }), signal)
    expect(plain.text).toContain('\\ No newline at end of file')
    const quoted = await gitWorkspaceDiff(cwd, { ...untracked, path: 'a b.txt' }, async () => ({ bytes: Buffer.from('x\n'), executable: false }), signal)
    expect(quoted.text).toContain('"a/a b.txt"')
    openGitSandbox.mockResolvedValueOnce('unsupported-workspace')
    await expect(gitWorkspaceDiff(cwd, change, async () => ({ bytes: Buffer.alloc(0), executable: false }), signal)).rejects.toThrow('unavailable')
    const brokenStatus = '# branch.head trial\u00002 .C N... 100644 100644 100644 abc def R100 copied.txt\u0000original.txt\u0000bogus\u00002 R. N... 100644 100644 100644 abc def R100 only-one\u0000'
    openGitSandbox.mockImplementation(async () => sandbox(args => args.includes('status') ? result(brokenStatus) : result(config)))
    await expect(gitWorkspaceStatus(cwd, signal)).rejects.toThrow('Unexpected Git status record')
    const renameStatus = '# branch.head trial\u00002 .C N... 100644 100644 100644 abc def R100 copied.txt\u0000original.txt\u0000'
    openGitSandbox.mockImplementation(async () => sandbox(args => args.includes('status') ? result(renameStatus) : result(config)))
    const copied = await gitWorkspaceStatus(cwd, signal)
    expect(copied).toMatchObject({ kind: 'git', changes: [{ path: 'copied.txt', originalPath: 'original.txt', group: 'working', status: 'C' }] })
    openGitSandbox.mockImplementation(async () => sandbox(args => args.includes('status')
      ? result('# branch.head trial\u0000? empty.sh\u0000') : result(config)))
    const decodeDescriptor = Object.getOwnPropertyDescriptor(TextDecoder.prototype, 'decode')
    TextDecoder.prototype.decode = function (input?: AllowSharedBufferSource) {
      const bytes = input instanceof Uint8Array ? input : new Uint8Array()
      if (bytes.byteLength === 1) throw new Error('decoder')
      return Buffer.from(bytes).toString('utf8')
    }
    try {
      await expect(gitWorkspaceDiff(cwd, untracked, async () => ({ bytes: Buffer.from('x'), executable: false }), signal)).rejects.toThrow('decoder')
    } finally {
      if (decodeDescriptor !== undefined) Object.defineProperty(TextDecoder.prototype, 'decode', decodeDescriptor)
    }
    openGitSandbox.mockImplementation(async () => sandbox(() => result('# branch.head trial\u00002 R. N... 100644 100644 100644 abc def R100 only-one\u0000')))
    const incomplete = await gitWorkspaceStatus(cwd, signal)
    expect(incomplete).toMatchObject({ kind: 'git', changes: [] })
    const statusDescriptor = Object.getOwnPropertyDescriptor(TextDecoder.prototype, 'decode')
    TextDecoder.prototype.decode = function () {
      throw new Error('status-decoder')
    }
    try {
      openGitSandbox.mockImplementation(async () => sandbox(() => result(config)))
      await expect(gitWorkspaceStatus(cwd, signal)).rejects.toThrow('status-decoder')
    } finally {
      if (statusDescriptor !== undefined) Object.defineProperty(TextDecoder.prototype, 'decode', statusDescriptor)
    }
    openGitSandbox.mockImplementation(async () => sandbox(args => args.includes('status')
      ? result('# branch.head trial\u0000? empty.sh\u0000') : result(config)))
    const binary = await gitWorkspaceDiff(cwd, untracked, async () => ({ bytes: Buffer.from([0xff, 0xfe]), executable: false }), signal)
    expect(binary.text).toContain('Binary files')
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      openGitSandbox.mockImplementation(async () => sandbox(() => result('# branch.head trial\u0000? notes.txt\u0000')))
      const windows = await gitWorkspaceStatus(cwd, signal)
      expect(windows).toMatchObject({ kind: 'git', changes: [{ path: 'notes.txt' }] })
    } finally {
      if (platform !== undefined) Object.defineProperty(process, 'platform', platform)
    }
    const file = join(cwd, 'not-a-directory')
    await writeFile(file, 'x')
    await expect(gitWorkspaceStatus(join(file, 'nested'), signal)).rejects.toThrow()
  } finally { await rm(cwd, { recursive: true, force: true }) }
})

it('rejects a non-missing probe and a failed status or diff command', async () => {
  const cwd = await repo('dsh-scm-fail-')
  try {
    await rm(join(cwd, '.git'), { recursive: true, force: true })
    await writeFile(join(cwd, '.git'), 'not a directory')
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'unsupported-workspace' })
  } finally { await rm(cwd, { recursive: true, force: true }) }
  const root = await repo('dsh-scm-command-')
  try {
    const change: NativeSourceControlChange = { path: 'notes.txt', group: 'staged', status: 'M' }
    openGitSandbox.mockResolvedValueOnce(sandbox(args => args.includes('status')
      ? result('', { code: 2 }) : result(config)))
    await expect(gitWorkspaceStatus(root, signal)).rejects.toThrow('status')
    openGitSandbox.mockImplementation(async () => sandbox((args) => {
      if (args.includes('--cached')) return result('', { code: 2 })
      if (args.includes('status')) return result('# branch.head trial\u00001 M. N... 100644 100644 100644 abc def notes.txt\u0000')
      return result(config)
    }))
    await expect(gitWorkspaceDiff(root, change, async () => ({ bytes: Buffer.alloc(0), executable: false }), signal)).rejects.toThrow('diff')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects a non-canonical workspace and accepts its real path', async () => {
  const cwd = await repo('dsh-scm-canonical-')
  const link = join(dirname(cwd), `${basename(cwd)}-link`)
  await symlink(cwd, link, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    openGitSandbox.mockClear()
    await expect(gitWorkspaceStatus(link, signal)).resolves.toEqual({ kind: 'unavailable', reason: 'unsupported-workspace' })
    expect(openGitSandbox).not.toHaveBeenCalled()
    openGitSandbox.mockResolvedValueOnce(sandbox(args => result(args.includes('status') ? status : config)))
    await expect(gitWorkspaceStatus(cwd, signal)).resolves.toMatchObject({ kind: 'git', branch: 'trial' })
  } finally {
    await rm(link, { force: true })
    await rm(cwd, { recursive: true, force: true })
  }
})
