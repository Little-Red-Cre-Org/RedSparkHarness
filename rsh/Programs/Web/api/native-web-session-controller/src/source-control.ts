/** Bounded, read-only Git inspection for a Host-mapped Session workspace. */
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'
import type {
  NativeSourceControlChange, NativeSourceControlDiff, NativeSourceControlStatus,
} from '@redspark/rsh-api-workspace-files/native-types'
import { z } from 'zod'
import { openGitSandbox, type GitSandbox, type GitSandboxResult } from './git-sandbox.ts'

/** Maximum lifetime of an admitted Git inspection, including sandbox setup and cleanup initiation. */
export const sourceControlDeadlineMs = 5_000

const maxStatusBytes = 192 * 1024
const maxDiffBytes = 256 * 1024
const maxReplyBytes = 512 * 1024
const maxChanges = 2_000
const maxPathChars = 4_096
const maxConfigBytes = 64 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function pathAllowed(path: string): boolean {
  return path.length > 0 && path.length <= maxPathChars && !path.includes('\0')
    && !/^[a-z]:/iu.test(path) && (process.platform !== 'win32' || !/[:\\]/u.test(path))
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
}

const pathInput = z.string().max(maxPathChars).refine(pathAllowed)
const sessionInput = z.string().min(1).max(256)

/** Session coordinates accepted by the source control status RPC. */
export const sourceControlStatusRequest = z.strictObject({ sessionId: sessionInput })
/** Session coordinates and selected status row accepted by the diff RPC. */
export const sourceControlDiffRequest = z.strictObject({
  sessionId: sessionInput,
  change: z.strictObject({
    path: pathInput, originalPath: pathInput.optional(),
    group: z.enum(['staged', 'working', 'untracked', 'conflict']),
    status: z.string().min(1).max(2),
  }),
})

function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

async function probe(path: string) {
  try { return await lstat(path) } catch (error) {
    if (!absent(error)) throw error
    return undefined
  }
}

function nulRecords(output: Buffer): Buffer[] {
  const records: Buffer[] = []
  let start = 0
  for (;;) {
    const end = output.indexOf(0, start)
    if (end < 0) return records
    records.push(output.subarray(start, end))
    start = end + 1
  }
}

function decodePath(bytes: Buffer): string | undefined {
  try { return utf8.decode(bytes) } catch (error) {
    // A non-UTF-8 filename cannot round-trip through the string-valued RPC.
    if (!(error instanceof TypeError)) throw error
    return undefined
  }
}

function parseStatus(result: GitSandboxResult): Extract<NativeSourceControlStatus, { kind: 'git' }> {
  const records = nulRecords(result.output)
  let branch: string | undefined
  let truncated = result.truncated
  let replyBytes = Buffer.byteLength(JSON.stringify({ kind: 'git', changes: [], truncated: false }))
  const changes: NativeSourceControlChange[] = []
  for (let index = 0; ; index += 1) {
    const bytes = records[index]
    if (bytes === undefined) break
    const renamed = bytes[0] === 50 // Porcelain v2 type 2 has a second NUL-delimited path.
    const originalBytes = renamed ? records[++index] : undefined
    if (renamed && originalBytes === undefined) break
    const record = decodePath(bytes)
    const originalPath = originalBytes === undefined ? undefined : decodePath(originalBytes)
    if (record === undefined || (renamed && originalPath === undefined)) {
      truncated = true
      continue
    }
    if (record.startsWith('# branch.head ')) {
      const name = record.slice('# branch.head '.length)
      if (name !== '(detached)') {
        branch = name
        replyBytes += ',"branch":'.length + Buffer.byteLength(JSON.stringify(name))
      }
      continue
    }
    if (record.startsWith('# ')) continue
    const untracked = record.startsWith('? ')
    const conflict = record.startsWith('u ')
    const prefix = /^(?:1 |2 |u )([^ ]{2})(?: [^ ]+) /u.exec(record)
    const fields = conflict ? 10 : renamed ? 9 : 8
    let path = record.slice(2)
    if (!untracked) {
      if (prefix === null) throw new Error('Unexpected Git status record')
      let end = -1
      for (let field = 0; field < fields; field += 1) end = record.indexOf(' ', end + 1)
      path = record.slice(end + 1)
    }
    if (!pathAllowed(path) || (originalPath !== undefined && !pathAllowed(originalPath))) {
      truncated = true
      continue
    }
    const xy = prefix?.[1] ?? '??'
    const row: NativeSourceControlChange[] = []
    if (untracked) row.push({ path, group: 'untracked', status: '?' })
    else if (conflict) row.push({ path, group: 'conflict', status: xy })
    else {
      const staged = xy.charAt(0)
      const working = xy.charAt(1)
      if (staged !== '.') row.push({ path, group: 'staged', status: staged,
        ...(originalPath !== undefined && /[RC]/u.test(staged) ? { originalPath } : {}) })
      if (working !== '.') row.push({ path, group: 'working', status: working,
        ...(originalPath !== undefined && /[RC]/u.test(working) ? { originalPath } : {}) })
    }
    const additions = row.reduce((total, change) => total + Buffer.byteLength(JSON.stringify(change)) + 1, 0)
    if (changes.length + row.length > maxChanges || replyBytes + additions > maxReplyBytes) {
      truncated = true
      break
    }
    replyBytes += additions
    changes.push(...row)
  }
  return { kind: 'git', ...(branch === undefined ? {} : { branch }), changes, truncated }
}

function boundedDiff(text: string, truncated: boolean): NativeSourceControlDiff {
  // Include JSON quoting and the reply fields in the transport limit.
  const fits = (prefix: string) => Buffer.byteLength(JSON.stringify({ text: prefix, truncated: false })) <= maxReplyBytes
  if (fits(text)) return { text, truncated }
  let lower = 0
  let upper = text.length
  while (lower + 1 < upper) {
    const middle = Math.floor((lower + upper) / 2)
    if (fits(text.slice(0, middle))) lower = middle
    else upper = middle
  }
  return { text: text.slice(0, lower).replace(/[\uD800-\uDBFF]$/u, ''), truncated: true }
}

function untrackedPatch(path: string, { bytes, executable }: UntrackedFile): NativeSourceControlDiff {
  const clipped = bytes.length > maxDiffBytes
  const prefix = bytes.subarray(0, maxDiffBytes)
  const left = quotePatchPath(`a/${path}`)
  const right = quotePatchPath(`b/${path}`)
  const header = `diff --git ${left} ${right}\nnew file mode ${executable ? '100755' : '100644'}\n`
  let content: string | undefined
  if (!prefix.includes(0)) {
    try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(prefix, { stream: clipped }) } catch (error) {
      // A non-UTF-8 untracked file gets the binary notice.
      if (!(error instanceof TypeError)) throw error
    }
  }
  if (content === undefined) return boundedDiff(`${header}Binary files /dev/null and ${right} differ\n`, false)
  if (content.length === 0) return boundedDiff(header, clipped)
  const endsWithNewline = content.endsWith('\n')
  const lines = (endsWithNewline ? content.slice(0, -1) : content).split('\n')
  const noNewline = endsWithNewline || clipped ? '' : '\\ No newline at end of file\n'
  return boundedDiff(`${header}--- /dev/null\n+++ ${right}\n@@ -0,0 +1,${lines.length} @@\n+${lines.join('\n+')}\n${noNewline}`, clipped)
}

function quotePatchPath(path: string): string {
  return /[\x00-\x20"\\]/u.test(path) ? JSON.stringify(path) : path
}

type Unavailable = Extract<NativeSourceControlStatus, { kind: 'unavailable' }>

interface UntrackedFile {
  readonly bytes: Buffer
  readonly executable: boolean
}

interface GitWorkspace {
  readonly sandbox: GitSandbox
  readonly overrides: readonly string[]
}

async function inspectGitWorkspace<T>(cwd: string, signal: AbortSignal,
  inspect: (workspace: GitWorkspace) => Promise<T>,
): Promise<T | Unavailable> {
  const gitDir = join(cwd, '.git')
  const marker = await probe(gitDir)
  if (marker === undefined) return { kind: 'unavailable', reason: 'not-repository' }
  if (!marker.isDirectory() || await realpath(gitDir) !== gitDir) {
    return { kind: 'unavailable', reason: 'unsupported-workspace' }
  }
  // Gitfile worktrees and shared object stores can refer to paths beyond the admitted workspace.
  for (const path of ['commondir', 'objects/info/alternates']) {
    if (await probe(join(gitDir, path)) !== undefined) return { kind: 'unavailable', reason: 'unsupported-workspace' }
  }
  for (const path of ['config', 'HEAD', 'index', 'objects', 'objects/info', 'objects/pack', 'refs', 'logs', 'info',
    'info/attributes', 'info/exclude', 'packed-refs', 'shallow', 'reftable']) {
    const entry = await probe(join(gitDir, path))
    if (entry !== undefined && !entry.isFile() && !entry.isDirectory()) {
      return { kind: 'unavailable', reason: 'unsupported-workspace' }
    }
  }
  const sandbox = await openGitSandbox(cwd, signal)
  if (typeof sandbox === 'string') return { kind: 'unavailable', reason: sandbox }
  try {
    const config = await sandbox.run(['config', '--local', '--no-includes', '--null', '--name-only', '--list'], maxConfigBytes, signal)
    if (config.sandboxFailed) return { kind: 'unavailable', reason: 'unsupported-workspace' }
    if (config.code !== 0 || config.truncated) throw new Error('Could not read Git repository configuration')
    const overrides = [
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false',
      '-c', 'core.attributesFile=/dev/null', '-c', 'core.excludesFile=/dev/null',
      '-c', 'core.untrackedCache=false', '-c', 'diff.submodule=short', '-c', 'status.submoduleSummary=false',
    ]
    const filterNames = new Set<string>()
    for (const bytes of nulRecords(config.output)) {
      const key = decodePath(bytes)
      if (key === undefined || /^(?:include(?:if)?\.|extensions\.worktreeconfig$)/iu.test(key)) {
        return { kind: 'unavailable', reason: 'unsupported-workspace' }
      }
      const filter = /^filter\.(.+)\.(?:clean|process|required)$/u.exec(key)?.[1]
      if (filter !== undefined) filterNames.add(filter)
    }
    if (filterNames.size > 32) return { kind: 'unavailable', reason: 'unsupported-workspace' }
    for (const name of filterNames) {
      if (name.length > 128 || name.includes('=')) return { kind: 'unavailable', reason: 'unsupported-workspace' }
      overrides.push('-c', `filter.${name}.clean=`, '-c', `filter.${name}.process=`, '-c', `filter.${name}.required=false`)
    }
    return await inspect({ sandbox, overrides })
  } finally {
    await sandbox.close()
  }
}

async function readStatus(workspace: GitWorkspace, signal: AbortSignal): Promise<Extract<NativeSourceControlStatus, { kind: 'git' }>> {
  const result = await workspace.sandbox.run([...workspace.overrides, 'status', '--porcelain=v2', '-z', '--branch',
    '--no-ahead-behind', '--untracked-files=all', '--ignore-submodules=all', '--find-renames=50%', '--'], maxStatusBytes, signal)
  if (result.code !== 0 && !result.truncated) throw new Error('Could not read Git status')
  return parseStatus(result)
}

/**
 * Inspect the Git worktree at the admitted workspace root.
 * @param cwd - canonical mapped Host workspace.
 * @param signal - request cancellation and deadline.
 * @returns current status or why Git cannot be inspected.
 */
export async function gitWorkspaceStatus(cwd: string, signal: AbortSignal): Promise<NativeSourceControlStatus> {
  return inspectGitWorkspace(cwd, signal, workspace => readStatus(workspace, signal))
}

/**
 * Read a bounded patch for a current status row.
 * @param cwd - canonical mapped Host workspace.
 * @param change - strictly decoded selection from the status result.
 * @param readUntracked - workspace-contained read of at most the requested prefix.
 * @param signal - request cancellation and deadline.
 * @returns patch text for the selected group.
 */
export async function gitWorkspaceDiff(cwd: string, change: NativeSourceControlChange,
  readUntracked: (path: string, limit: number) => Promise<UntrackedFile>, signal: AbortSignal): Promise<NativeSourceControlDiff> {
  const patch = await inspectGitWorkspace(cwd, signal, async (workspace) => {
    const status = await readStatus(workspace, signal)
    if (!status.changes.some(row => row.path === change.path && row.group === change.group
      && row.originalPath === change.originalPath && row.status === change.status)) throw new Error('Git change is stale')
    if (change.group === 'untracked') return untrackedPatch(change.path, await readUntracked(change.path, maxDiffBytes + 1))

    const paths = change.originalPath === undefined ? [change.path] : [change.originalPath, change.path]
    const comparison = change.group === 'staged' ? ['--cached'] : change.group === 'conflict' ? ['--cc'] : []
    const result = await workspace.sandbox.run([...workspace.overrides, 'diff', ...comparison, '--patch',
      '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--ignore-submodules=all',
      '--src-prefix=a/', '--dst-prefix=b/', '-O/dev/null', '--find-renames=50%', '-l1000', '--', ...paths], maxDiffBytes, signal)
    if (result.code !== 0 && !result.truncated) throw new Error('Could not read Git diff')
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
    return boundedDiff(decoder.decode(result.output, { stream: result.truncated }), result.truncated)
  })
  if ('kind' in patch) throw new Error('Git workspace is unavailable')
  return patch
}
