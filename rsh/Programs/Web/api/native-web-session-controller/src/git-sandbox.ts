/** Linux Git execution with a read-only workspace mount and no socket creation. */
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, open, readlink, realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Writable } from 'node:stream'

const guestWorkspace = '/workspace'
const gitTool = '/usr/bin/git'
const bubblewrap = '/usr/bin/bwrap'
const ciBubblewrap = '/usr/local/libexec/redspark-ci/bwrap'
const maxDiagnosticBytes = 2_048
const runtimeDirectories = ['/usr/lib', '/usr/lib64', '/lib', '/lib64'] as const

/** Output from one sandboxed Git command. */
export interface GitSandboxResult {
  readonly code: number | null
  readonly output: Buffer
  readonly truncated: boolean
  readonly sandboxFailed: boolean
}

/** One Git sandbox pinned to an open workspace directory. */
export interface GitSandbox {
  /**
   * Run system Git with the workspace mounted read-only.
   * @param args - Git arguments selected by the Host.
   * @param limit - maximum stdout bytes to keep.
   * @param signal - caller deadline and cancellation.
   * @returns bounded stdout and the exit result after the sandbox drains.
   */
  run(args: readonly string[], limit: number, signal: AbortSignal): Promise<GitSandboxResult>
  /**
   * Release the pinned directory after all commands finish.
   * @returns directory close completion.
   */
  close(): Promise<void>
}

async function trustedSystemPath(path: string, kind: 'program' | 'directory', exactPath = false): Promise<string | undefined> {
  try {
    await access(path, constants.X_OK)
    const executable = await realpath(path)
    if (exactPath && executable !== path) return undefined
    for (let current = executable; ; current = dirname(current)) {
      const info = await stat(current)
      if (info.uid !== 0 || (info.mode & 0o022) !== 0
        || (current === executable && kind === 'program' ? !info.isFile() : !info.isDirectory())) return undefined
      if (current === '/') return executable
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR') return undefined
    throw error
  }
}

type FilterInstruction = readonly [opcode: number, onTrue: number, onFalse: number, value: number]

function socketDenyFilter(): Buffer | undefined {
  // Linux seccomp_data starts with the syscall number and the audit architecture.
  // Reject alternate syscall ABIs and io_uring, which can create sockets without socket().
  if (process.platform !== 'linux' || (process.arch !== 'x64' && process.arch !== 'arm64')) return undefined
  const x64 = process.arch === 'x64'
  const architecture = x64 ? 0xc000003e : 0xc00000b7
  const loadWord = 0x20
  const equals = 0x15
  const bitSet = 0x45
  const ret = 0x06
  const killProcess = 0x80000000
  const permissionDenied = 0x00050001
  const allow = 0x7fff0000
  const socketCalls = x64 ? [41, 53, 425] : [198, 199, 425]
  const instructions: readonly FilterInstruction[] = [
    [loadWord, 0, 0, 4],
    [equals, 1, 0, architecture],
    [ret, 0, 0, killProcess],
    [loadWord, 0, 0, 0],
    [bitSet, 0, 1, 0x40000000],
    [ret, 0, 0, killProcess],
    ...socketCalls.flatMap<FilterInstruction>(number => [[equals, 0, 1, number], [ret, 0, 0, permissionDenied]]),
    [ret, 0, 0, allow],
  ]
  const bytes = Buffer.alloc(instructions.length * 8)
  for (const [index, [code, yes, no, value]] of instructions.entries()) {
    bytes.writeUInt16LE(code, index * 8)
    bytes.writeUInt8(yes, index * 8 + 2)
    bytes.writeUInt8(no, index * 8 + 3)
    bytes.writeUInt32LE(value, index * 8 + 4)
  }
  return bytes
}

function runGit(runner: string, mounts: readonly string[], workspaceFd: number, policy: Buffer,
  args: readonly string[], limit: number, signal: AbortSignal): Promise<GitSandboxResult> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(runner, [
      '--unshare-user', '--unshare-pid', '--unshare-net', '--unshare-ipc', '--unshare-uts',
      '--disable-userns', '--cap-drop', 'ALL', '--die-with-parent', '--new-session',
      '--ro-bind-fd', '3', guestWorkspace,
      ...mounts,
      '--dev', '/dev', '--chdir', guestWorkspace, '--seccomp', '4',
      '--', gitTool, '--no-pager', '--literal-pathspecs', ...args,
    ], {
      cwd: '/', shell: false, stdio: ['ignore', 'pipe', 'pipe', workspaceFd, 'pipe'],
      env: {
        LC_ALL: 'C',
        GIT_DIR: `${guestWorkspace}/.git`,
        GIT_WORK_TREE: guestWorkspace,
        GIT_COMMON_DIR: `${guestWorkspace}/.git`,
        GIT_EXEC_PATH: '/nonexistent',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_NO_LAZY_FETCH: '1',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: '',
      },
    })
    const chunks: Buffer[] = []
    let bytes = 0
    let truncated = false
    let failure: Error | undefined
    let diagnostic = ''
    const stop = () => { child.kill('SIGKILL') }
    const fail = (error: Error): void => {
      failure = error
      stop()
    }
    signal.addEventListener('abort', stop, { once: true })
    child.once('error', (error) => { failure = error })
    child.stdout?.once('error', fail)
    child.stderr?.once('error', fail)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (truncated || signal.aborted) return
      const kept = chunk.subarray(0, limit - bytes)
      chunks.push(kept)
      bytes += kept.length
      if (kept.length < chunk.length) {
        truncated = true
        stop()
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      diagnostic += chunk.subarray(0, maxDiagnosticBytes - diagnostic.length).toString('latin1')
    })
    const control = child.stdio[4]
    if (control instanceof Writable) {
      control.once('error', (error: NodeJS.ErrnoException) => {
        // Bubblewrap closes the pipe when setup fails before seccomp installation.
        if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') fail(error)
      })
      control.end(policy)
    } else {
      fail(new Error('Git sandbox process did not expose its policy descriptor'))
    }
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) {
        const reason: unknown = signal.reason
        reject(reason instanceof Error ? reason : new Error('Git inspection cancelled', { cause: reason }))
      } else if (failure !== undefined) reject(failure)
      else resolve({ code, output: Buffer.concat(chunks, bytes), truncated, sandboxFailed: diagnostic.startsWith('bwrap: ') })
    })
  })
}

/**
 * Pin the authorized workspace and resolve system executables for its Git sandbox.
 * @param cwd - canonical workspace directory already admitted by the Session Host.
 * @param signal - request cancellation and deadline.
 * @returns a Git runner or the reason inspection is unavailable.
 */
export async function openGitSandbox(cwd: string, signal: AbortSignal): Promise<GitSandbox | 'missing-client' | 'unsupported-workspace'> {
  const policy = socketDenyFilter()
  if (policy === undefined) return 'unsupported-workspace'
  const ciRunner = process.env.RSH_CI_GIT_BWRAP === '1'
  const [runner, git, directories] = await Promise.all([
    trustedSystemPath(ciRunner ? ciBubblewrap : bubblewrap, 'program', ciRunner), trustedSystemPath(gitTool, 'program'),
    Promise.all(runtimeDirectories.map(async (path) => {
      const source = await trustedSystemPath(path, 'directory')
      return source === undefined ? [] : ['--ro-bind', source, path]
    })),
  ])
  signal.throwIfAborted()
  if (git === undefined) return 'missing-client'
  if (runner === undefined) return 'unsupported-workspace'
  const mounts = ['--ro-bind', git, gitTool, ...directories.flat()]
  const workspace = await open(cwd, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    if (await readlink(`/proc/self/fd/${workspace.fd}`) === cwd) {
      signal.throwIfAborted()
      return {
        run: (args, limit, accepted) => runGit(runner, mounts, workspace.fd, policy, args, limit, accepted),
        close: () => workspace.close(),
      }
    }
  } catch (error) {
    await workspace.close()
    throw error
  }
  await workspace.close()
  return 'unsupported-workspace'
}
