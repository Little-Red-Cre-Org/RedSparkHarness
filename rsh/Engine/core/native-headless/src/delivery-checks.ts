/** Trusted one-shot artifact checks and bounded checker results. */
import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { platform } from 'node:os'
import type { ShellOperations } from '@redspark/rsh-shell/native'
import type { SandboxExecutionPolicy } from '@redspark/rsh-sandbox/native'
import type { FileSystemOperations, FsTarget } from '@redspark/rsh-fs/native'

const MAX_ARTIFACT_BYTES = 1024 * 1024
const CHECKER_OUTPUT_BYTES = 4096

function directoryIdentity(path: string): string | undefined {
  try {
    const info = lstatSync(path, { bigint: true })
    if (!info.isDirectory() || realpathSync.native(path) !== path) throw new Error('native-headless: delivery root is not a canonical directory')
    return `${info.dev}:${info.ino}`
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

function missingDirectories(path: string): readonly string[] {
  const missing: string[] = []
  for (let current = path; dirname(current) !== current; current = dirname(current)) {
    try { lstatSync(current); break }
    catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      missing.push(current)
    }
  }
  return missing
}

/**
 * Capture the exact local directories used by a checked invocation.
 * @param fs - filesystem selected for the Session.
 * @param cwd - configured Session workspace path.
 * @param root - initially resolved workspace.
 * @param writeRoot - optional narrower configured file write root.
 * @param signal - initial invocation cancellation.
 * @returns a guard for checker and repair admission against path rebinding or directory replacement.
 */
export async function pinDeliveryDirectories(fs: FileSystemOperations, cwd: string, root: FsTarget, writeRoot: string | undefined,
  signal: AbortSignal): Promise<(signal: AbortSignal, resolvedWorkspace?: FsTarget) => Promise<void>> {
  const capture = (path: string, target: FsTarget, label: 'workspace' | 'workspaceWriteRoot') => {
    const hostPath = fs.hostPathFor(fs.processPath(target))
    if (hostPath === undefined || hostPath !== target.targetKey) {
      throw new Error(`native-headless: delivery checks require a local canonical ${label}`)
    }
    let identity = directoryIdentity(hostPath)
    if (label === 'workspace' && identity === undefined) throw new Error('native-headless: delivery workspace is missing')
    const missing = identity === undefined && target.targetKey !== root.targetKey && fs.contains(root, target)
      ? missingDirectories(path) : []
    return async (signal: AbortSignal): Promise<void> => {
      const current = await fs.resolve(path, { signal })
      signal.throwIfAborted()
      const changed = (): never => { throw new Error(`native-headless: delivery ${label} changed during the invocation`) }
      if (current.targetKey !== target.targetKey) changed()
      const observed = directoryIdentity(hostPath)
      if (identity === undefined && observed !== undefined && missing.length > 0) {
        for (const directory of missing) {
          if (!lstatSync(directory).isDirectory()) changed()
        }
        identity = observed
      } else if (observed !== identity) {
        changed()
      }
    }
  }
  const verifyWorkspace = capture(cwd, root, 'workspace')
  const verifyWriteRoot = writeRoot === undefined ? undefined
    : capture(writeRoot, await fs.resolve(writeRoot, { signal }), 'workspaceWriteRoot')
  return async (signal, resolvedWorkspace) => {
    if (resolvedWorkspace !== undefined && resolvedWorkspace.targetKey !== root.targetKey) {
      throw new Error('native-headless: delivery workspace changed during the invocation')
    }
    await verifyWorkspace(signal)
    await verifyWriteRoot?.(signal)
  }
}

/** One Host-selected check in execution order. */
export type DeliveryCheck =
  | { id: string; kind: 'command'; command: string; timeoutMs: number }
  | { id: string; kind: 'json'; path: string; requiredKeys: readonly string[] }
  | { id: string; kind: 'csv'; path: string; requiredColumns: readonly string[] }

/** A bounded declarative check shared by final delivery and checkpoint admission. */
export type ArtifactCheck = Exclude<DeliveryCheck, { kind: 'command' }>

/** Outcome of one bounded check, without checker output or exception text. */
export interface DeliveryCheckResult {
  readonly id: string
  readonly status: 'passed' | 'failed' | 'error'
  readonly reason?: 'missing' | 'invalid-artifact' | 'constraint' | 'checker-exit' | 'timeout' | 'checker-unavailable' | 'artifact-io'
  readonly exitCode?: number
  readonly elapsedMs: number
}

function string(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function fields(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key))
}

function names(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.every(string) && new Set(value).size === value.length
}

/**
 * Validate the optional trusted check list.
 * @param value - the app installation's deliveryChecks field.
 * @returns validated checks in configuration order.
 */
export function resolveDeliveryChecks(value: unknown): readonly DeliveryCheck[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length === 0) throw new Error('native-headless: deliveryChecks must be a nonempty array')
  const ids = new Set<string>()
  return (value as readonly unknown[]).map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('native-headless: invalid delivery check')
    const entry = item as Record<string, unknown>
    const { id, kind, command, timeoutMs, path, requiredKeys, requiredColumns } = entry
    if (!string(id) || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(id) || ids.has(id)) {
      throw new Error('native-headless: deliveryChecks requires unique ASCII identifiers')
    }
    ids.add(id)
    if (kind === 'command' && fields(entry, ['id', 'kind', 'command', 'timeoutMs']) && string(command)
      && typeof timeoutMs === 'number' && Number.isSafeInteger(timeoutMs) && timeoutMs > 0) return { id, kind, command, timeoutMs }
    if (string(path) && !/[\\:\0]/.test(path) && path.split('/').every(part => string(part)
      && part !== '.' && part !== '..' && !/[. ]$/.test(part))) {
      if (kind === 'json' && fields(entry, ['id', 'kind', 'path', 'requiredKeys']) && names(requiredKeys)) {
        return { id, kind, path, requiredKeys }
      }
      if (kind === 'csv' && fields(entry, ['id', 'kind', 'path', 'requiredColumns']) && names(requiredColumns)) {
        return { id, kind, path, requiredColumns }
      }
    }
    throw new Error(`native-headless: invalid delivery check "${id}"`)
  })
}

type CheckOutcome = Omit<DeliveryCheckResult, 'id' | 'elapsedMs'>
interface ObservedCheck {
  result: DeliveryCheckResult
  feedback?: string
  truncated?: true
}

function csvUsable(text: string, columns: readonly string[]): boolean {
  const field = /"((?:[^"]|"")*)"|([^",\r\n]*)/y
  const rows: string[][] = []
  let cursor = 0
  let row: string[] = []
  while (cursor < text.length) {
    field.lastIndex = cursor
    const match = field.exec(text)
    if (match === null) return false
    row.push(match[1]?.replaceAll('""', '"') ?? match[2] ?? '')
    cursor = field.lastIndex
    const separator = text[cursor]
    if (separator === ',') {
      cursor++
      if (cursor === text.length) row.push('')
      continue
    }
    if (separator === '\r' && text[cursor + 1] === '\n') cursor += 2
    else if (separator === '\n') cursor++
    else if (separator !== undefined) return false
    rows.push(row)
    row = []
  }
  if (row.length > 0) rows.push(row)
  const [header, ...records] = rows
  return header !== undefined && records.length > 0 && header.every(string) && new Set(header).size === header.length
    && columns.every(column => header.includes(column)) && records.every(record => record.length === header.length)
}

function artifactContents(path: string): { content: string; sha256: string; bytes: number } | CheckOutcome {
  try {
    const named = lstatSync(path, { bigint: true })
    if (named.isSymbolicLink() || !named.isFile() || named.nlink !== 1n || realpathSync.native(path) !== path) {
      return { status: 'failed', reason: 'invalid-artifact' }
    }
    const flags = platform() === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    const fd = openSync(path, flags)
    try {
      const opened = fstatSync(fd, { bigint: true })
      if (!opened.isFile() || opened.dev !== named.dev || opened.ino !== named.ino || realpathSync.native(path) !== path
        || (platform() === 'linux' && readlinkSync(`/proc/self/fd/${fd}`) !== path)) {
        return { status: 'failed', reason: 'invalid-artifact' }
      }
      const bytes = Buffer.alloc(MAX_ARTIFACT_BYTES + 1)
      let size = 0
      while (size < bytes.length) {
        const count = readSync(fd, bytes, size, bytes.length - size, null)
        if (count === 0) break
        size += count
      }
      const current = lstatSync(path, { bigint: true })
      const afterRead = fstatSync(fd, { bigint: true })
      if (afterRead.ctimeNs !== opened.ctimeNs || current.ctimeNs !== opened.ctimeNs
        || current.ino !== opened.ino || current.dev !== opened.dev
        || realpathSync.native(path) !== path || size > MAX_ARTIFACT_BYTES) return { status: 'failed', reason: 'invalid-artifact' }
      const value = bytes.subarray(0, size)
      try {
        return { content: new TextDecoder('utf-8', { fatal: true }).decode(value),
          sha256: createHash('sha256').update(value).digest('hex'), bytes: size }
      }
      catch (error: unknown) {
        if (!(error instanceof TypeError)) throw error
        return { status: 'failed', reason: 'invalid-artifact' }
      }
    } finally { closeSync(fd) }
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'failed', reason: 'missing' }
    if (code === 'ELOOP') return { status: 'failed', reason: 'invalid-artifact' }
    return { status: 'error', reason: 'artifact-io' }
  }
}

/** Classified observation of the bytes read for one declarative check. */
export type ArtifactObservation = CheckOutcome & { readonly sha256?: string; readonly bytes?: number }

/**
 * Validate and hash the same bounded bytes under the canonical workspace.
 * @param check - trusted declarative artifact rule.
 * @param workspace - canonical workspace path.
 * @returns classification, byte count and SHA-256 when the bytes were available.
 */
export function observeArtifact(check: ArtifactCheck, workspace: string): ArtifactObservation {
  const file = artifactContents(resolve(workspace, check.path))
  if ('status' in file) return file
  const { content, sha256, bytes } = file
  let passed: boolean
  if (check.kind === 'csv') passed = csvUsable(content, check.requiredColumns)
  else {
    let value: unknown
    try { value = JSON.parse(content) as unknown }
    catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error
      return { status: 'failed', reason: 'invalid-artifact', sha256, bytes }
    }
    passed = typeof value === 'object' && value !== null && !Array.isArray(value)
      && check.requiredKeys.every(key => Object.hasOwn(value, key))
  }
  return passed ? { status: 'passed', sha256, bytes } : { status: 'failed', reason: 'constraint', sha256, bytes }
}

/**
 * Run one check in the canonical workspace. Commands run through the selected confined shell.
 * @param check - trusted validated declaration.
 * @param workspace - canonical path of the exact Session workspace.
 * @param signal - invocation cancellation.
 * @param shell - scoped foreground shell, when a command check requires one.
 * @param policy - read-only process policy with positive ownership required.
 * @returns classified check result and elapsed monotonic time.
 */
export async function runDeliveryCheck(check: DeliveryCheck, workspace: string, signal: AbortSignal,
  shell: ShellOperations | undefined, policy: SandboxExecutionPolicy): Promise<ObservedCheck> {
  signal.throwIfAborted()
  const start = performance.now()
  let outcome: CheckOutcome
  let feedback: string | undefined
  let truncated: true | undefined
  if (check.kind !== 'command') {
    const { status, reason } = observeArtifact(check, workspace)
    outcome = { status, ...reason === undefined ? {} : { reason } }
  }
  else if (shell?.sandboxMode === undefined) outcome = { status: 'error', reason: 'checker-unavailable' }
  else {
    try {
      const result = await shell.run(shell.resolve({
        command: check.command, workdir: workspace, timeoutMs: check.timeoutMs, stdoutMaxBytes: CHECKER_OUTPUT_BYTES,
        cleanEnvironment: true, env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' },
        signal, sandboxPolicy: policy,
      }))
      signal.throwIfAborted()
      const exitCode = result.exitCode ?? undefined
      if (result.timedOut) outcome = { status: 'error', reason: 'timeout' }
      else if (result.aborted || result.signal !== null || result.sandbox?.enforcement !== 'full'
        || result.sandbox.denied || (exitCode !== 0 && exitCode !== 1)) {
        outcome = { status: 'error', reason: 'checker-exit', ...exitCode === undefined ? {} : { exitCode } }
      } else if (exitCode === 0) outcome = { status: 'passed', exitCode }
      else {
        outcome = { status: 'failed', reason: 'constraint', exitCode }
        feedback = result.stdout.text.trim()
        truncated = result.stdout.truncated ? true : undefined
      }
    } catch (_checkerFailure) {
      signal.throwIfAborted()
      outcome = { status: 'error', reason: 'checker-unavailable' }
    }
  }
  if (outcome.status === 'failed' && check.kind !== 'command') {
    const constraints = check.kind === 'json' ? { requiredKeys: check.requiredKeys } : { requiredColumns: check.requiredColumns }
    const description = `${check.path}: ${outcome.reason ?? 'constraint'}; expected ${check.kind.toUpperCase()} with ${JSON.stringify(constraints)}`
    feedback = description.slice(0, CHECKER_OUTPUT_BYTES)
    truncated = feedback.length !== description.length ? true : undefined
  }
  return { result: { id: check.id, ...outcome, elapsedMs: Math.round(performance.now() - start) },
    ...feedback ? { feedback } : {}, ...truncated ? { truncated } : {} }
}
