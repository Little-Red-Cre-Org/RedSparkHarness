/**
 * Fail-closed storage, pre-execution turn binding, independent snapshot/assertion/run verification,
 * transactional audit-first export visibility, sample deletion, grant revocation, and audit logging.
 *
 * @module @redspark/rsh-task-evidence/store
 */

import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs, { constants as fsConstants } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { withFileLock, writeFileAtomic } from '@redspark/rsh-atomic-write'
import { parseStrictJsonObject } from '@redspark/rsh-rsi-policy'
import { type ResolvedTaskEvidenceConfig } from './config.ts'
import { readSnapshotFiles } from './snapshot.ts'
import {
  ASSERTION_NAME_PATTERN,
  EVIDENCE_ID_PATTERN,
  EXECUTION_ID_PATTERN,
  GRANT_ID_PATTERN,
  PINNED_TASK_RUN_VERIFICATION_SCHEMA,
  REPO_SNAPSHOT_PATTERN,
  REVOCATION_LIST_SCHEMA,
  TASK_EVIDENCE_AUDIT_SCHEMA,
  WORKSPACE_SCOPE_PATTERN,
  type ExportAfterTaskInput,
  type ExportTaskEvidenceResult,
  type PinnedTaskObservationInput,
  type RevocationListV1,
  type RevokedGrantEntry,
  type TaskEvidenceAuditAction,
  type TaskEvidenceAuditRecord,
  type TaskEvidenceGoal,
  type TaskRunVerificationV1,
  type TaskRunVerificationV2,
  type TurnEvidenceBinding,
  type WorkspaceExportGrant,
} from './types.ts'
import {
  admitTaskEvidence,
  buildMinimalTaskEvidence,
  findNestedSensitiveStringViolation,
  findSensitiveStringViolation,
  formatUtcSeconds,
  parseStrictUtcTimestamp,
  toSafeAuditReason,
  validateRunVerificationRecord,
  validateTaskEvidenceAuthorization,
} from './validator.ts'

/** Error codes emitted when trusted evidence storage or boundaries fail. */
export type TaskEvidenceStoreErrorCode =
  | 'SYMLINK_FORBIDDEN'
  | 'UNTRUSTED_EVIDENCE_PATH'
  | 'INVALID_GRANT_STORE'
  | 'INVALID_REVOCATION_LIST'
  | 'OVERSIZED_METADATA'

/** Fail-closed error raised when trusted evidence boundaries or metadata fail verification. */
export class TaskEvidenceStoreError extends Error {
  /**
   * @param code - machine-readable storage error code.
   * @param message - sanitized diagnostic explaining the boundary or metadata failure.
   */
  constructor(
    public readonly code: TaskEvidenceStoreErrorCode,
    message: string,
  ) {
    super(`task-evidence [${code}]: ${message}`)
    this.name = 'TaskEvidenceStoreError'
  }
}

const GRANT_ENTRY_KEYS = new Set([
  'workspaceRoot',
  'workspaceScope',
  'repoSnapshot',
  'goal',
  'allowedContext',
  'assertionRef',
  'authorization',
])

function isInsideOrEqual(candidate: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(candidate))
  return rel === '' || (rel.split(sep)[0] !== '..' && !isAbsolute(rel))
}

function isDisjoint(left: string, right: string): boolean {
  return !isInsideOrEqual(left, right) && !isInsideOrEqual(right, left)
}

function assertNoSymlinksOnExistingSegments(targetPath: string): void {
  const abs = resolve(targetPath)
  const rootPart = parse(abs).root
  let current = rootPart
  for (const segment of abs.slice(rootPart.length).split(sep).filter(Boolean)) {
    current = join(current, segment)
    if (!fs.existsSync(current)) break
    /* v8 ignore next -- Darwin firmlink root exclusions (/tmp, /var) only apply when running on macOS. */
    if (process.platform === 'darwin' && (current === '/tmp' || current === '/var')) continue
    if (fs.lstatSync(current).isSymbolicLink()) {
      throw new TaskEvidenceStoreError('SYMLINK_FORBIDDEN', 'Symlink rejected in evidence path')
    }
  }
}

function canonicalDirOrNearestParent(targetPath: string): string {
  const abs = resolve(targetPath)
  const missing: string[] = []
  let probe = abs
  while (!fs.existsSync(probe)) {
    const parent = dirname(probe)
    /* v8 ignore next -- filesystem root always exists, bounding probe ascent. */
    if (parent === probe) return abs
    missing.unshift(basename(probe))
    probe = parent
  }
  const realBase = fs.realpathSync(probe)
  return missing.length === 0 ? realBase : join(realBase, ...missing)
}

function findGitRoot(startDir: string): string {
  let current = startDir
  for (;;) {
    if (fs.existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return startDir
    current = parent
  }
}

function assertUntrustedWorkspaceDisjoint(workspaceRoot: string, trustedPaths: readonly string[]): {
  readonly canonicalWorkspace: string
  readonly gitRoot: string
} {
  assertNoSymlinksOnExistingSegments(workspaceRoot)
  const canonicalWorkspace = fs.realpathSync(workspaceRoot)
  const gitRoot = findGitRoot(canonicalWorkspace)
  for (const candidate of trustedPaths) {
    assertNoSymlinksOnExistingSegments(candidate)
    const canonicalCandidate = canonicalDirOrNearestParent(candidate)
    if (!isDisjoint(canonicalCandidate, canonicalWorkspace) || !isDisjoint(canonicalCandidate, gitRoot)) {
      throw new TaskEvidenceStoreError(
        'UNTRUSTED_EVIDENCE_PATH',
        'Trusted evidence path must stay strictly outside workspace and Git roots',
      )
    }
  }
  return { canonicalWorkspace, gitRoot }
}

function trustedDirsFor(config: ResolvedTaskEvidenceConfig): readonly string[] {
  return [config.evidenceRoot, config.grantsPath, config.revocationsPath, config.assertionsDir, config.runsDir]
}

function readBoundedFile(filePath: string, maxBytes: number): Buffer {
  assertNoSymlinksOnExistingSegments(filePath)
  let fd: number
  try {
    fd = fs.openSync(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  } catch (error: unknown) {
    /* v8 ignore start -- kernel ELOOP/ENOENT race fallback after symlink and existence pre-checks. */
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ELOOP') {
      throw new TaskEvidenceStoreError('SYMLINK_FORBIDDEN', 'Symlink rejected opening trusted file')
    }
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Unable to open trusted evidence file')
    /* v8 ignore stop */
  }
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) {
      throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Expected regular file in trusted store')
    }
    if (stat.size > maxBytes) {
      throw new TaskEvidenceStoreError('OVERSIZED_METADATA', `Trusted file exceeds ${maxBytes} bytes`)
    }
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset <= maxBytes) {
      const read = fs.readSync(fd, buf, offset, maxBytes + 1 - offset, null)
      if (read === 0) break
      offset += read
    }
    /* v8 ignore next -- guards concurrent file growth during bounded read. */
    if (offset > maxBytes) throw new TaskEvidenceStoreError('OVERSIZED_METADATA', `Trusted file exceeds ${maxBytes} bytes`)
    return Buffer.from(buf.subarray(0, offset))
  } finally {
    fs.closeSync(fd)
  }
}

function readStrictMetadataJson(
  filePath: string,
  maxBytes: number,
  errorCode: TaskEvidenceStoreErrorCode,
): Record<string, unknown> {
  const bytes = readBoundedFile(filePath, maxBytes)
  try {
    return parseStrictJsonObject(bytes, { asciiKeysOnly: true })
  } catch {
    throw new TaskEvidenceStoreError(errorCode, 'Trusted metadata failed strict JSON parsing')
  }
}

function loadRevocationDocument(config: ResolvedTaskEvidenceConfig): RevocationListV1 {
  assertNoSymlinksOnExistingSegments(config.revocationsPath)
  if (!fs.existsSync(config.revocationsPath)) {
    return { schema: REVOCATION_LIST_SCHEMA, grants: [] }
  }
  const raw = readStrictMetadataJson(config.revocationsPath, config.maxMetadataBytes, 'INVALID_REVOCATION_LIST')
  if (raw.schema !== REVOCATION_LIST_SCHEMA || !Array.isArray(raw.grants)) {
    throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', 'revocations.json must declare RevocationList.v1 and grants[]')
  }
  const entries: RevokedGrantEntry[] = []
  for (const item of raw.grants) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', 'revocation entry must be an object')
    }
    const rec = item as Record<string, unknown>
    if (
      typeof rec.grant_id !== 'string' || !GRANT_ID_PATTERN.test(rec.grant_id)
      || typeof rec.revoked_at !== 'string' || parseStrictUtcTimestamp(rec.revoked_at) === undefined
      || typeof rec.reason !== 'string' || findSensitiveStringViolation(rec.reason) !== undefined
      || rec.effect !== 'replay-forbidden'
    ) {
      throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', 'malformed revocation entry')
    }
    entries.push({
      grant_id: rec.grant_id,
      revoked_at: rec.revoked_at,
      reason: rec.reason,
      effect: 'replay-forbidden',
    })
  }
  return { schema: REVOCATION_LIST_SCHEMA, grants: entries }
}

function findWorkspaceGrant(
  config: ResolvedTaskEvidenceConfig,
  canonicalWorkspace: string,
): Record<string, unknown> | undefined {
  assertNoSymlinksOnExistingSegments(config.grantsPath)
  if (!fs.existsSync(config.grantsPath)) return undefined
  const raw = readStrictMetadataJson(config.grantsPath, config.maxMetadataBytes, 'INVALID_GRANT_STORE')
  if (raw.schemaVersion !== 1 || !Array.isArray(raw.grants)) {
    throw new TaskEvidenceStoreError('INVALID_GRANT_STORE', 'grants.json must declare schemaVersion 1 and grants[]')
  }
  for (const item of raw.grants) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new TaskEvidenceStoreError('INVALID_GRANT_STORE', 'grant registry entry must be an object')
    }
    const entry = item as Record<string, unknown>
    if (Object.keys(entry).some(key => !GRANT_ENTRY_KEYS.has(key))) {
      throw new TaskEvidenceStoreError('INVALID_GRANT_STORE', 'grant entry contains unsupported fields')
    }
    if (typeof entry.workspaceRoot !== 'string' || entry.workspaceRoot.length === 0) {
      throw new TaskEvidenceStoreError('INVALID_GRANT_STORE', 'grant entry requires workspaceRoot')
    }
    assertNoSymlinksOnExistingSegments(entry.workspaceRoot)
    if (!fs.existsSync(entry.workspaceRoot)) continue
    if (fs.realpathSync(entry.workspaceRoot) === canonicalWorkspace) {
      return entry
    }
  }
  return undefined
}

interface GitWorkspaceState {
  readonly commitSha: string
  readonly clean: boolean
  readonly worktreeDigest: string
}

function resolveGitWorkspaceState(canonicalWorkspace: string, gitRoot: string): GitWorkspaceState | undefined {
  if (!fs.existsSync(join(gitRoot, '.git'))) return undefined
  const opts = { encoding: 'utf8' as const, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'] }
  try {
    const toplevel = execFileSync('git', ['-C', canonicalWorkspace, 'rev-parse', '--show-toplevel'], opts).trim()
    if (fs.realpathSync(toplevel) !== gitRoot) return undefined
    const headSha = execFileSync('git', ['-C', canonicalWorkspace, 'rev-parse', '--verify', '--end-of-options', 'HEAD'], opts).trim()
    /* v8 ignore next -- git rev-parse --verify HEAD returns 40 lowercase hex chars in SHA-1 repositories. */
    if (!REPO_SNAPSHOT_PATTERN.test(headSha)) return undefined
    const statusOut = execFileSync('git', ['-C', gitRoot, 'status', '--porcelain=v1', '-z', '--untracked-files=no'], opts)
    const indexDiffOut = execFileSync('git', ['-C', gitRoot, 'diff-index', '--cached', '--no-ext-diff', 'HEAD'], opts)
    const worktreeDiffOut = execFileSync('git', ['-C', gitRoot, 'diff', '--no-ext-diff', 'HEAD'], opts)
    const clean = statusOut.length === 0 && indexDiffOut.length === 0 && worktreeDiffOut.length === 0
    const worktreeDigest = createHash('sha256')
      .update(`${headSha}\0${statusOut}\0${indexDiffOut}\0${worktreeDiffOut}`)
      .digest('hex')
    return { commitSha: headSha, clean, worktreeDigest }
  } catch {
    return undefined
  }
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => canonicalizeJson(item))
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a < b ? -1 : 1)
        .map(([k, v]) => [k, canonicalizeJson(v)]),
    )
  }
  return value
}

function computeGrantDigest(grant: Record<string, unknown>, canonicalWorkspace: string): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalizeJson({ ...grant, workspaceRoot: canonicalWorkspace })))
    .digest('hex')
}

function activeExecutionPath(config: ResolvedTaskEvidenceConfig, workspaceScope: string): string {
  return join(config.runsDir, '.active', `${workspaceScope}.json`)
}

function writeActiveExecutionMarkerSync(
  config: ResolvedTaskEvidenceConfig,
  binding: {
    readonly executionId: string
    readonly workspaceScope: string
    readonly repoSnapshot: string
    readonly grantDigest: string
    readonly assertionVersion: string
    readonly boundAtUtc: string
  },
): void {
  const activeDir = join(config.runsDir, '.active')
  assertNoSymlinksOnExistingSegments(activeDir)
  const target = activeExecutionPath(config, binding.workspaceScope)
  assertNoSymlinksOnExistingSegments(target)
  const tmp = join(activeDir, `.${binding.workspaceScope}.${process.pid}.tmp`)
  try {
    fs.mkdirSync(activeDir, { recursive: true, mode: 0o700 })
    const body = `${JSON.stringify({
      schema: 'TaskEvidenceActiveExecution.v2',
      execution_id: binding.executionId,
      workspace_scope: binding.workspaceScope,
      repo_snapshot: binding.repoSnapshot,
      grant_digest: binding.grantDigest,
      assertion_version: binding.assertionVersion,
      bound_at_utc: binding.boundAtUtc,
    }, null, 2)}\n`
    fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, target)
  } catch {
    unlinkQuietly(tmp)
  }
}

function clearActiveExecutionMarker(config: ResolvedTaskEvidenceConfig, workspaceScope: string, executionId: string): void {
  const target = activeExecutionPath(config, workspaceScope)
  assertNoSymlinksOnExistingSegments(target)
  if (!fs.existsSync(target)) return
  try {
    const raw = readStrictMetadataJson(target, config.maxMetadataBytes, 'UNTRUSTED_EVIDENCE_PATH')
    if (raw.execution_id === executionId) unlinkQuietly(target)
  } catch {
    /* Stale malformed active markers remain inert and never block export or cleanup. */
  }
}

function readTrustedAssertion(
  config: ResolvedTaskEvidenceConfig,
  assertionName: string,
): { readonly ok: true; readonly version: string; readonly assertion: Record<string, unknown> }
  | { readonly ok: false; readonly reason: string } {
  if (!ASSERTION_NAME_PATTERN.test(assertionName)) {
    return { ok: false, reason: 'assertion-name' }
  }
  const assertionPath = join(config.assertionsDir, `${assertionName}.json`)
  assertNoSymlinksOnExistingSegments(config.assertionsDir)
  assertNoSymlinksOnExistingSegments(assertionPath)
  if (!fs.existsSync(assertionPath)) {
    return { ok: false, reason: 'missing-assertion' }
  }
  const rawBytes = readBoundedFile(assertionPath, config.maxMetadataBytes)
  let assertion: Record<string, unknown>
  try {
    assertion = parseStrictJsonObject(rawBytes, { asciiKeysOnly: true })
  } catch {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Trusted assertion file failed strict JSON parsing')
  }
  const version = createHash('sha256').update(rawBytes).digest('hex')
  return { ok: true, version, assertion }
}

function loadTurnRunVerification(
  config: ResolvedTaskEvidenceConfig,
  workspaceScope: string,
  executionId: string,
): { readonly ok: true; readonly record: TaskRunVerificationV1 | TaskRunVerificationV2; readonly sourcePath: string }
  | { readonly ok: false; readonly reason: string } {
  if (!WORKSPACE_SCOPE_PATTERN.test(workspaceScope)) {
    return { ok: false, reason: 'workspace-scope' }
  }
  assertNoSymlinksOnExistingSegments(config.runsDir)
  const perExecutionPath = join(config.runsDir, `${executionId}.json`)
  const perScopePath = join(config.runsDir, `${workspaceScope}.json`)
  assertNoSymlinksOnExistingSegments(perExecutionPath)
  assertNoSymlinksOnExistingSegments(perScopePath)
  const chosenPath = fs.existsSync(perExecutionPath) ? perExecutionPath : perScopePath
  if (!fs.existsSync(chosenPath)) {
    return { ok: false, reason: 'missing-run-record' }
  }
  const bytes = readBoundedFile(chosenPath, config.maxMetadataBytes)
  let parsed: Record<string, unknown>
  try {
    parsed = parseStrictJsonObject(bytes, { asciiKeysOnly: true })
  } catch {
    return { ok: false, reason: 'invalid-run-record' }
  }
  if (!validateRunVerificationRecord(parsed)) {
    return { ok: false, reason: 'invalid-run-record' }
  }
  return { ok: true, record: parsed, sourcePath: chosenPath }
}

function safeAuditField(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) && findSensitiveStringViolation(value) === undefined
    ? value
    : null
}

function buildAuditRecord(entry: {
  readonly action: TaskEvidenceAuditAction
  readonly timestamp: string
  readonly evidenceId: unknown
  readonly grantId: unknown
  readonly workspaceScope: unknown
  readonly reason: string
}): TaskEvidenceAuditRecord {
  return {
    schema: TASK_EVIDENCE_AUDIT_SCHEMA,
    action: entry.action,
    timestamp: entry.timestamp,
    evidence_id: safeAuditField(entry.evidenceId, EVIDENCE_ID_PATTERN),
    grant_id: safeAuditField(entry.grantId, GRANT_ID_PATTERN),
    trial_id: null,
    workspace_scope: safeAuditField(entry.workspaceScope, WORKSPACE_SCOPE_PATTERN),
    reason: toSafeAuditReason(entry.reason),
  }
}

/**
 * Append one audit entry under `store.lock`, call `fsyncSync`, run `onSyncedCommit`, and revert any
 * uncommitted suffix if `appendFileSync`, `fsyncSync`, or `onSyncedCommit` fails.
 */
function appendAuditTransactional(
  config: ResolvedTaskEvidenceConfig,
  entry: {
    readonly action: TaskEvidenceAuditAction
    readonly timestamp: string
    readonly evidenceId: unknown
    readonly grantId: unknown
    readonly workspaceScope: unknown
    readonly reason: string
  },
  onSyncedCommit?: () => void,
  onRollback?: () => void,
): void {
  const auditPath = join(config.evidenceRoot, 'audit.jsonl')
  assertNoSymlinksOnExistingSegments(config.evidenceRoot)
  fs.mkdirSync(config.evidenceRoot, { recursive: true, mode: 0o700 })
  assertNoSymlinksOnExistingSegments(auditPath)
  if (fs.existsSync(auditPath) && !fs.lstatSync(auditPath).isFile()) {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Audit path is not a regular file')
  }
  const hadBefore = fs.existsSync(auditPath)
  const preSize = hadBefore ? fs.lstatSync(auditPath).size : 0
  const line = `${JSON.stringify(buildAuditRecord(entry))}\n`

  let fd: number
  try {
    fd = fs.openSync(auditPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW, 0o600)
  } catch (error: unknown) {
    onRollback?.()
    throw error
  }

  let closed = false
  try {
    fs.appendFileSync(fd, line, 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    closed = true
    onSyncedCommit?.()
  } catch (error: unknown) {
    try {
      if (hadBefore) {
        if (closed) {
          fs.truncateSync(auditPath, preSize)
        } else {
          fs.ftruncateSync(fd, preSize)
        }
      } else {
        if (!closed) {
          fs.closeSync(fd)
          closed = true
        }
        unlinkQuietly(auditPath)
      }
    } catch {
      /* Preserve original sync/commit failure when rollback truncation itself fails. */
    } finally {
      if (!closed) fs.closeSync(fd)
    }
    onRollback?.()
    throw error
  }
}

function lockTarget(config: ResolvedTaskEvidenceConfig): string {
  assertNoSymlinksOnExistingSegments(config.evidenceRoot)
  fs.mkdirSync(config.evidenceRoot, { recursive: true, mode: 0o700 })
  return join(config.evidenceRoot, 'store')
}

function asPlainRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function asStringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function rejectAndAudit(
  config: ResolvedTaskEvidenceConfig,
  nowUtc: string,
  grant: Record<string, unknown>,
  reason: string,
): { readonly status: 'rejected'; readonly reason: string } {
  const safeReason = toSafeAuditReason(reason)
  const auth = asPlainRecord(grant.authorization)
  appendAuditTransactional(config, {
    action: 'reject',
    timestamp: nowUtc,
    evidenceId: null,
    grantId: safeReason === 'grant-id' || safeReason === 'secret-pattern' ? null : auth.grant_id,
    workspaceScope: safeReason === 'workspace-scope' || safeReason === 'secret-pattern' ? null : grant.workspaceScope,
    reason: safeReason,
  })
  return { status: 'rejected', reason: safeReason }
}

function unlinkQuietly(filePath: string): void {
  try {
    fs.unlinkSync(filePath)
  } catch {
    /* Cleanup failure during rollback leaves the outer I/O failure as the surfaced error. */
  }
}

function consumedRunPath(config: ResolvedTaskEvidenceConfig, executionId: string): string {
  return join(config.runsDir, '.consumed', `${executionId}.json`)
}

/**
 * Execute a trusted observation against verified Git files and assertion bytes for an active turn.
 * Validation rejects blobs over 2 MiB or commits and trees over 1 MiB before calling the observer.
 * The caller must correlate its observation to the actual in-flight execution and isolate candidate
 * code from the live checkout and trusted store. Only the closed result fields are persisted.
 * @param config - resolved task-evidence configuration shared with the running profile.
 * @param input - active execution, observer-selected files, and trusted evaluator.
 * @returns the path of the single-use run record, or rejects without publishing a record.
 */
export async function recordPinnedTaskObservation(config: ResolvedTaskEvidenceConfig, input: PinnedTaskObservationInput): Promise<string> {
  const { executionId, nowUtc } = input
  const fail = () => new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Pinned task observation could not be verified')
  if (!config.enabled || !EXECUTION_ID_PATTERN.test(executionId) || input.candidatePaths.length === 0) throw fail()
  const { canonicalWorkspace, gitRoot } = assertUntrustedWorkspaceDisjoint(input.workspaceRoot, trustedDirsFor(config))
  const grant = findWorkspaceGrant(config, canonicalWorkspace)
  if (grant === undefined || findNestedSensitiveStringViolation({ ...grant, workspaceRoot: '' }) !== undefined) throw fail()
  const workspaceScope = asStringField(grant.workspaceScope)
  const repoSnapshot = asStringField(grant.repoSnapshot)
  if (!WORKSPACE_SCOPE_PATTERN.test(workspaceScope) || !REPO_SNAPSHOT_PATTERN.test(repoSnapshot)) throw fail()

  const grantDigest = computeGrantDigest(grant, canonicalWorkspace)
  const grantAssertion = asPlainRecord(grant.assertionRef)
  const assertionName = asStringField(grantAssertion.name)
  const assertion = readTrustedAssertion(config, assertionName)
  if (!assertion.ok || assertion.version !== grantAssertion.version) throw fail()

  const markerPath = activeExecutionPath(config, workspaceScope)
  const checkActiveAuthorization = (): void => {
    const marker = readStrictMetadataJson(markerPath, config.maxMetadataBytes, 'UNTRUSTED_EVIDENCE_PATH')
    const liveGrant = findWorkspaceGrant(config, canonicalWorkspace)
    const grantId = asPlainRecord(grant.authorization).grant_id
    if (marker.schema !== 'TaskEvidenceActiveExecution.v2'
      || marker.execution_id !== executionId || marker.workspace_scope !== workspaceScope
      || marker.repo_snapshot !== repoSnapshot || marker.grant_digest !== grantDigest
      || marker.assertion_version !== assertion.version
      || liveGrant === undefined || computeGrantDigest(liveGrant, canonicalWorkspace) !== grantDigest
      || validateTaskEvidenceAuthorization(grant.authorization, asStringField(marker.bound_at_utc)) !== undefined
      || validateTaskEvidenceAuthorization(grant.authorization, nowUtc ?? formatUtcSeconds()) !== undefined
      || loadRevocationDocument(config).grants.some(entry => entry.grant_id === grantId)) throw fail()
  }
  checkActiveAuthorization()

  const result = await input.observe(readSnapshotFiles(gitRoot, repoSnapshot, input.candidatePaths), assertion.assertion)
  const record: TaskRunVerificationV2 = {
    schema: PINNED_TASK_RUN_VERIFICATION_SCHEMA,
    execution_id: executionId,
    workspace_scope: workspaceScope,
    repo_snapshot: repoSnapshot,
    assertion_ref: { name: assertionName, version: assertion.version },
    grant_digest: grantDigest,
    outcome: result.outcome,
    failure_class: result.failure_class,
    catalog_label: result.catalog_label,
    visible_on: result.visible_on,
  }
  if (!validateRunVerificationRecord(record)) throw fail()
  const path = join(config.runsDir, `${executionId}.json`)
  return withFileLock(lockTarget(config), async () => {
    checkActiveAuthorization()
    assertNoSymlinksOnExistingSegments(path)
    if (fs.existsSync(path) || fs.existsSync(consumedRunPath(config, executionId))) throw fail()
    await writeFileAtomic(path, `${JSON.stringify(record)}\n`, { mode: 0o600, dirMode: 0o700 })
    return path
  })
}

/**
 * Capture a unique per-turn execution identity, actual workspace Git snapshot, grant binding,
 * and trusted assertion version BEFORE executing a Headless or SDK turn.
 * @param config - resolved task-evidence configuration.
 * @param workspaceRoot - target workspace root for the turn about to execute.
 * @param nowUtc - optional UTC clock override (`YYYY-MM-DDTHH:MM:SSZ`).
 * @returns immutable per-turn binding passed into {@link exportTaskEvidence} after settlement.
 */
export function beginTurnEvidenceExecution(
  config: ResolvedTaskEvidenceConfig,
  workspaceRoot: string,
  nowUtc: string = formatUtcSeconds(),
): TurnEvidenceBinding {
  const { canonicalWorkspace, gitRoot } = assertUntrustedWorkspaceDisjoint(workspaceRoot, trustedDirsFor(config))
  const startState = resolveGitWorkspaceState(canonicalWorkspace, gitRoot)
  const startRepoSnapshot = startState?.commitSha
  const startRepoClean = startState?.clean === true
  const startWorktreeDigest = startState?.worktreeDigest
  let startGrantId: string | undefined
  let startWorkspaceScope: string | undefined
  let startGrantDigest: string | undefined
  let startAssertionName: string | undefined
  let startAssertionVersion: string | undefined

  try {
    const grant = findWorkspaceGrant(config, canonicalWorkspace)
    if (grant !== undefined) {
      const auth = asPlainRecord(grant.authorization)
      const assertion = asPlainRecord(grant.assertionRef)
      const rawGrantId = asStringField(auth.grant_id)
      const rawScope = asStringField(grant.workspaceScope)
      const rawAssertionName = asStringField(assertion.name)
      startGrantId = rawGrantId.length > 0 ? rawGrantId : undefined
      startWorkspaceScope = rawScope.length > 0 ? rawScope : undefined
      startGrantDigest = computeGrantDigest(grant, canonicalWorkspace)
      startAssertionName = rawAssertionName.length > 0 ? rawAssertionName : undefined
      if (startAssertionName !== undefined) {
        const checked = readTrustedAssertion(config, startAssertionName)
        if (checked.ok) startAssertionVersion = checked.version
      }
    }
  } catch (error: unknown) {
    // Preserve symlink failures; let grant/metadata malformed or directory errors report cleanly via exportTaskEvidence.
    if (error instanceof TaskEvidenceStoreError && error.code === 'SYMLINK_FORBIDDEN') {
      throw error
    }
  }

  const executionId = `tex_${randomBytes(8).toString('hex')}`
  if (
    config.enabled
    && startWorkspaceScope !== undefined
    && WORKSPACE_SCOPE_PATTERN.test(startWorkspaceScope)
    && startRepoSnapshot !== undefined
    && startGrantDigest !== undefined
    && startAssertionVersion !== undefined
  ) {
    writeActiveExecutionMarkerSync(config, {
      executionId,
      workspaceScope: startWorkspaceScope,
      repoSnapshot: startRepoSnapshot,
      grantDigest: startGrantDigest,
      assertionVersion: startAssertionVersion,
      boundAtUtc: nowUtc,
    })
  }

  return Object.freeze({
    executionId,
    workspaceRoot,
    canonicalWorkspace,
    gitRoot,
    startRepoSnapshot,
    startRepoClean,
    startWorktreeDigest,
    startGrantId,
    startWorkspaceScope,
    startGrantDigest,
    startAssertionName,
    startAssertionVersion,
    boundAtUtc: nowUtc,
  })
}

/**
 * Export one minimal redacted `TaskEvidence.v1` record after a settled task when enabled and explicitly authorized.
 * Verifies the pre-turn {@link TurnEvidenceBinding}, consumes single-use run verification records atomically,
 * and rolls back both visibility and uncommitted audit lines if audit write or `fsync` fails.
 * @param config - resolved task-evidence configuration.
 * @param input - settled task facts paired with pre-turn execution binding.
 * @returns export outcome (`disabled`, `unauthorized`, `rejected`, or `exported`).
 */
export async function exportTaskEvidence(
  config: ResolvedTaskEvidenceConfig,
  input: ExportAfterTaskInput,
): Promise<ExportTaskEvidenceResult> {
  if (!config.enabled) return { status: 'disabled' }
  const { binding } = input
  if (!EXECUTION_ID_PATTERN.test(binding.executionId)) {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Invalid per-turn execution binding identifier')
  }
  const nowUtc = input.nowUtc ?? formatUtcSeconds()
  const { canonicalWorkspace, gitRoot } = assertUntrustedWorkspaceDisjoint(input.workspaceRoot, trustedDirsFor(config))
  if (canonicalWorkspace !== binding.canonicalWorkspace) {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Workspace root changed across turn execution')
  }

  return withFileLock(lockTarget(config), async () => {
    try {
      const consumedDir = join(config.runsDir, '.consumed')
      assertNoSymlinksOnExistingSegments(consumedDir)
      const consumedPath = consumedRunPath(config, binding.executionId)
      assertNoSymlinksOnExistingSegments(consumedPath)
      if (fs.existsSync(consumedPath)) {
        return rejectAndAudit(config, nowUtc, {}, 'duplicate-execution')
      }

      const grant = findWorkspaceGrant(config, canonicalWorkspace)
      if (grant === undefined) {
        return { status: 'unauthorized', reason: fs.existsSync(config.grantsPath) ? 'workspace-ungranted' : 'missing-grant-store' }
      }
      const revokedGrantIds = new Set(loadRevocationDocument(config).grants.map(entry => entry.grant_id))
      const grantSnapshot = asStringField(grant.repoSnapshot)
      const grantScope = asStringField(grant.workspaceScope)
      const grantAssertion = asPlainRecord(grant.assertionRef)
      const grantAssertionName = asStringField(grantAssertion.name)
      const grantAssertionVersion = asStringField(grantAssertion.version)
      const auth = asPlainRecord(grant.authorization) as unknown as WorkspaceExportGrant['authorization']

      // Scan grant metadata excluding workspaceRoot (host paths naturally sit under $HOME and never enter TaskEvidence.v1).
      if (findNestedSensitiveStringViolation({ ...grant, workspaceRoot: '' }) !== undefined) {
        return rejectAndAudit(config, nowUtc, {}, 'secret-pattern')
      }
      if (binding.startGrantId !== undefined && auth.grant_id !== binding.startGrantId) {
        return rejectAndAudit(config, nowUtc, grant, 'unknown-grant')
      }
      if (binding.startWorkspaceScope !== undefined && grantScope !== binding.startWorkspaceScope) {
        return rejectAndAudit(config, nowUtc, grant, 'cross-workspace')
      }

      const postState = resolveGitWorkspaceState(canonicalWorkspace, gitRoot)
      if (binding.startRepoSnapshot === undefined || postState === undefined) {
        return rejectAndAudit(config, nowUtc, grant, 'missing-snapshot')
      }
      if (!binding.startRepoClean) {
        return rejectAndAudit(config, nowUtc, grant, 'dirty-worktree')
      }
      const trackedTreeDrifted = postState.commitSha !== binding.startRepoSnapshot
        || !postState.clean
        || postState.worktreeDigest !== binding.startWorktreeDigest
      if (trackedTreeDrifted) {
        return rejectAndAudit(config, nowUtc, grant, 'snapshot-drifted-during-turn')
      }
      const postRepoSnapshot = postState.commitSha
      if (postRepoSnapshot !== grantSnapshot) {
        return rejectAndAudit(config, nowUtc, grant, 'unpinned-snapshot')
      }

      const assertionCheck = readTrustedAssertion(config, grantAssertionName)
      if (!assertionCheck.ok) {
        return rejectAndAudit(config, nowUtc, grant, assertionCheck.reason)
      }
      if (binding.startAssertionVersion !== undefined && assertionCheck.version !== binding.startAssertionVersion) {
        return rejectAndAudit(config, nowUtc, grant, 'assertion-mismatch')
      }
      if (assertionCheck.version !== grantAssertionVersion) {
        return rejectAndAudit(config, nowUtc, grant, 'assertion-mismatch')
      }
      if (binding.startGrantDigest !== undefined && computeGrantDigest(grant, canonicalWorkspace) !== binding.startGrantDigest) {
        return rejectAndAudit(config, nowUtc, grant, 'unknown-grant')
      }

      const runCheck = loadTurnRunVerification(config, grantScope, binding.executionId)
      if (!runCheck.ok) {
        return rejectAndAudit(config, nowUtc, grant, runCheck.reason)
      }
      const runRecord = runCheck.record
      if (runRecord.execution_id !== binding.executionId) {
        return rejectAndAudit(config, nowUtc, grant, 'unmatched-run-execution')
      }
      if (runRecord.workspace_scope !== grantScope) {
        return rejectAndAudit(config, nowUtc, grant, 'cross-workspace')
      }
      if (runRecord.repo_snapshot !== postRepoSnapshot) {
        return rejectAndAudit(config, nowUtc, grant, 'unpinned-snapshot')
      }
      if (runRecord.assertion_ref.name !== grantAssertionName || runRecord.assertion_ref.version !== assertionCheck.version) {
        return rejectAndAudit(config, nowUtc, grant, 'assertion-mismatch')
      }

      const cleanSuccessTurn = input.turnEndKind === 'completed'
        && input.exitCode === 0
        && input.hadExecutionFailure !== true
      if (cleanSuccessTurn && (runRecord.outcome === 'reproduced' || runRecord.failure_class === 'refresh-observation-order')) {
        return rejectAndAudit(config, nowUtc, grant, 'contradictory-success-outcome')
      }

      const allowedContext = Array.isArray(grant.allowedContext) ? grant.allowedContext : []
      const candidate = buildMinimalTaskEvidence({
        workspaceScope: grantScope,
        repoSnapshot: postRepoSnapshot,
        goal: asStringField(grant.goal) as TaskEvidenceGoal,
        allowedContext: allowedContext as WorkspaceExportGrant['allowedContext'],
        outcome: runRecord.outcome,
        turnEndKind: input.turnEndKind,
        exitCode: input.exitCode,
        visibleOn: runRecord.visible_on,
        catalogLabel: runRecord.catalog_label,
        failureClass: runRecord.failure_class,
        assertionRef: {
          name: grantAssertionName,
          version: assertionCheck.version,
        },
        authorization: auth,
      })

      const rejection = admitTaskEvidence(candidate, {
        nowUtc,
        pinnedRepoSnapshot: postRepoSnapshot,
        pinnedWorkspaceScope: grantScope,
        expectedAssertionVersion: assertionCheck.version,
        revokedGrantIds,
      })
      if (rejection !== undefined) {
        return rejectAndAudit(config, nowUtc, grant, rejection)
      }
      if (runRecord.schema !== PINNED_TASK_RUN_VERIFICATION_SCHEMA || runRecord.grant_digest !== binding.startGrantDigest
        || binding.startAssertionName !== grantAssertionName || binding.startAssertionVersion !== assertionCheck.version) {
        return rejectAndAudit(config, nowUtc, grant, 'unverified-observation-content')
      }

      const evidence = candidate
      const samplesDir = join(config.evidenceRoot, 'samples')
      assertNoSymlinksOnExistingSegments(samplesDir)
      const samplePath = join(samplesDir, `${evidence.evidence_id}.json`)
      assertNoSymlinksOnExistingSegments(samplePath)
      const stagingPath = join(samplesDir, `.staging-${evidence.evidence_id}.tmp`)
      assertNoSymlinksOnExistingSegments(stagingPath)

      await writeFileAtomic(stagingPath, `${JSON.stringify(evidence, null, 2)}\n`, {
        mode: 0o600,
        dirMode: 0o700,
      })

      let movedToSample = false
      let movedToConsumed = false
      appendAuditTransactional(
        config,
        {
          action: 'export',
          timestamp: nowUtc,
          evidenceId: evidence.evidence_id,
          grantId: evidence.authorization.grant_id,
          workspaceScope: evidence.workspace_scope,
          reason: 'granted',
        },
        () => {
          fs.mkdirSync(consumedDir, { recursive: true, mode: 0o700 })
          assertNoSymlinksOnExistingSegments(samplePath)
          assertNoSymlinksOnExistingSegments(consumedPath)
          fs.renameSync(stagingPath, samplePath)
          movedToSample = true
          fs.renameSync(runCheck.sourcePath, consumedPath)
          movedToConsumed = true
        },
        () => {
          /* v8 ignore start -- run consumption runs last inside commit; restored if a subsequent commit step is ever added. */
          if (movedToConsumed) {
            try {
              fs.renameSync(consumedPath, runCheck.sourcePath)
            } catch {
              /* Best-effort run record restoration after partial commit failure. */
            }
          }
          /* v8 ignore stop */
          if (movedToSample) {
            unlinkQuietly(samplePath)
          }
          unlinkQuietly(stagingPath)
        },
      )
      return { status: 'exported', evidence, path: samplePath }
    } finally {
      if (binding.startWorkspaceScope !== undefined) {
        clearActiveExecutionMarker(config, binding.startWorkspaceScope, binding.executionId)
      }
    }
  })
}

/**
 * Delete one exported `TaskEvidence.v1` artifact while preserving `audit.jsonl` and `revocations.json`.
 * Rolls back sample deletion and uncommitted audit bytes if audit append or `fsync` fails.
 * @param config - resolved task-evidence configuration.
 * @param evidenceId - `tev_<16 hex>` identifier of the sample to remove.
 * @param nowUtc - optional UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) for the audit log entry.
 * @returns `true` if a sample file was removed, `false` if absent.
 */
export async function deleteTaskEvidence(
  config: ResolvedTaskEvidenceConfig,
  evidenceId: string,
  nowUtc: string = formatUtcSeconds(),
): Promise<boolean> {
  if (!EVIDENCE_ID_PATTERN.test(evidenceId)) {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Invalid evidence_id format')
  }
  assertNoSymlinksOnExistingSegments(config.evidenceRoot)
  const samplesDir = join(config.evidenceRoot, 'samples')
  const samplePath = join(samplesDir, `${evidenceId}.json`)
  assertNoSymlinksOnExistingSegments(samplePath)

  return withFileLock(lockTarget(config), async () => {
    if (!fs.existsSync(samplePath)) return false
    const stat = fs.lstatSync(samplePath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new TaskEvidenceStoreError('SYMLINK_FORBIDDEN', 'Refusing to delete non-regular sample path')
    }
    const backup = fs.readFileSync(samplePath, 'utf8')
    await unlink(samplePath)
    try {
      appendAuditTransactional(
        config,
        {
          action: 'delete',
          timestamp: nowUtc,
          evidenceId,
          grantId: null,
          workspaceScope: null,
          reason: 'sample-deleted',
        },
      )
    } catch (error: unknown) {
      await writeFileAtomic(samplePath, backup, { mode: 0o600, dirMode: 0o700 })
      throw error
    }
    return true
  })
}

/**
 * Revoke an export/replay `grant_id` idempotently without deleting audit records or modifying workspace files.
 * Rolls back `revocations.json` and uncommitted audit bytes if audit append or `fsync` fails.
 * @param config - resolved task-evidence configuration.
 * @param grantId - `grant_...` identifier to revoke.
 * @param reason - bounded non-sensitive revocation reason.
 * @param nowUtc - optional UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
 */
export async function revokeTaskEvidenceGrant(
  config: ResolvedTaskEvidenceConfig,
  grantId: string,
  reason: string,
  nowUtc: string = formatUtcSeconds(),
): Promise<void> {
  if (!GRANT_ID_PATTERN.test(grantId)) {
    throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', 'Invalid grant_id format')
  }
  if (reason.length === 0 || findSensitiveStringViolation(reason) !== undefined) {
    throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', 'Revocation reason rejected by redaction policy')
  }
  if (parseStrictUtcTimestamp(nowUtc) === undefined) {
    throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', 'Invalid UTC timestamp format')
  }
  assertNoSymlinksOnExistingSegments(config.revocationsPath)

  await withFileLock(lockTarget(config), async () => {
    const previousBytes = fs.existsSync(config.revocationsPath) ? fs.readFileSync(config.revocationsPath, 'utf8') : undefined
    const doc = loadRevocationDocument(config)
    if (doc.grants.some(entry => entry.grant_id === grantId)) {
      return
    }
    const grants = [...doc.grants, { grant_id: grantId, revoked_at: nowUtc, reason, effect: 'replay-forbidden' as const }]
    await writeFileAtomic(config.revocationsPath, `${JSON.stringify({ schema: REVOCATION_LIST_SCHEMA, grants }, null, 2)}\n`, {
      mode: 0o600,
      dirMode: 0o700,
    })
    try {
      appendAuditTransactional(
        config,
        {
          action: 'revoke',
          timestamp: nowUtc,
          evidenceId: null,
          grantId,
          workspaceScope: null,
          reason: 'revoked',
        },
      )
    } catch (error: unknown) {
      if (previousBytes !== undefined) {
        await writeFileAtomic(config.revocationsPath, previousBytes, { mode: 0o600, dirMode: 0o700 })
      } else {
        unlinkQuietly(config.revocationsPath)
      }
      throw error
    }
  })
}

/**
 * Read append-only `audit.jsonl` records from the user-controlled evidence store.
 * @param config - resolved task-evidence configuration.
 * @returns parsed audit entries in chronological append order.
 */
export function readTaskEvidenceAuditLog(config: ResolvedTaskEvidenceConfig): readonly TaskEvidenceAuditRecord[] {
  const auditPath = join(config.evidenceRoot, 'audit.jsonl')
  assertNoSymlinksOnExistingSegments(auditPath)
  if (fs.existsSync(auditPath) && !fs.lstatSync(auditPath).isFile()) {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Audit path is not a regular file')
  }
  if (!fs.existsSync(auditPath)) return []
  const raw = fs.readFileSync(auditPath, 'utf8')
  return raw.split('\n').filter(Boolean).map(line => JSON.parse(line) as TaskEvidenceAuditRecord)
}
