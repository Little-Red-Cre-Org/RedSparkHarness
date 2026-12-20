/**
 * Fail-closed storage, independent snapshot/assertion/run verification, atomic audit-first export visibility,
 * sample deletion, grant revocation, and append-only audit logging for `TaskEvidence.v1`.
 *
 * Security boundaries enforced here:
 * - Reads grants, assertions, run verification records, and writes evidence/audit strictly in
 *   user-controlled `$RSH_HOME` / `evidenceRoot`, never inside the workspace or its Git root.
 * - Rejects symlinks across all trusted paths (`evidenceRoot`, `grantsPath`, `revocationsPath`,
 *   `assertionsDir`, `runsDir`, `samples/`, and `audit.jsonl`).
 * - Enforces strict RFC 8259 JSON decoding on grant, revocation, assertion, and run-verification files.
 * - Independently verifies actual workspace Git `HEAD`, trusted assertion SHA-256, and trusted
 *   `TaskRunVerification.v1` classification before permitting export; never stamps snapshot A onto B
 *   and never classifies an ordinary successful turn as a reproduced failure.
 * - Commits `'export'` audit lines before making `samples/<evidence_id>.json` visible so audit I/O
 *   failures never leave complete visible samples behind or falsely report `{ status: 'exported' }`.
 * - Sanitizes audit entries and thrown errors so rejected payloads, raw field names, and secrets never persist.
 *
 * @module @redspark/rsh-task-evidence/store
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
} from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { withFileLock, writeFileAtomic } from '@redspark/rsh-atomic-write'
import { parseStrictJsonObject } from '@redspark/rsh-rsi-policy'
import { type ResolvedTaskEvidenceConfig } from './config.ts'
import {
  ASSERTION_NAME_PATTERN,
  EVIDENCE_ID_PATTERN,
  GRANT_ID_PATTERN,
  REPO_SNAPSHOT_PATTERN,
  REVOCATION_LIST_SCHEMA,
  TASK_EVIDENCE_AUDIT_SCHEMA,
  WORKSPACE_SCOPE_PATTERN,
  type ExportAfterTaskInput,
  type ExportTaskEvidenceResult,
  type RevocationListV1,
  type RevokedGrantEntry,
  type TaskEvidenceAuditAction,
  type TaskEvidenceAuditRecord,
  type TaskEvidenceGoal,
  type TaskRunVerificationV1,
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
    if (!existsSync(current)) break
    /* v8 ignore next -- Darwin firmlink root exclusions (/tmp, /var) only apply when running on macOS. */
    if (process.platform === 'darwin' && (current === '/tmp' || current === '/var')) continue
    if (lstatSync(current).isSymbolicLink()) {
      throw new TaskEvidenceStoreError('SYMLINK_FORBIDDEN', 'Symlink rejected in evidence path')
    }
  }
}

function canonicalDirOrNearestParent(targetPath: string): string {
  const abs = resolve(targetPath)
  const missing: string[] = []
  let probe = abs
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    /* v8 ignore next -- filesystem root always exists, bounding probe ascent. */
    if (parent === probe) return abs
    missing.unshift(basename(probe))
    probe = parent
  }
  const realBase = realpathSync(probe)
  return missing.length === 0 ? realBase : join(realBase, ...missing)
}

function findGitRoot(startDir: string): string {
  let current = startDir
  for (;;) {
    if (existsSync(join(current, '.git'))) return current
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
  const canonicalWorkspace = realpathSync(workspaceRoot)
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

function readBoundedFile(filePath: string, maxBytes: number): Buffer {
  assertNoSymlinksOnExistingSegments(filePath)
  let fd: number
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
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
    const stat = fstatSync(fd)
    if (!stat.isFile()) {
      throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Expected regular file in trusted store')
    }
    if (stat.size > maxBytes) {
      throw new TaskEvidenceStoreError('OVERSIZED_METADATA', `Trusted file exceeds ${maxBytes} bytes`)
    }
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset <= maxBytes) {
      const read = readSync(fd, buf, offset, maxBytes + 1 - offset, null)
      if (read === 0) break
      offset += read
    }
    /* v8 ignore next -- guards concurrent file growth during bounded read. */
    if (offset > maxBytes) throw new TaskEvidenceStoreError('OVERSIZED_METADATA', `Trusted file exceeds ${maxBytes} bytes`)
    return Buffer.from(buf.subarray(0, offset))
  } finally {
    closeSync(fd)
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
  if (!existsSync(config.revocationsPath)) {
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
  if (!existsSync(config.grantsPath)) return undefined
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
    if (!existsSync(entry.workspaceRoot)) continue
    if (realpathSync(entry.workspaceRoot) === canonicalWorkspace) {
      return entry
    }
  }
  return undefined
}

function resolveActualGitSnapshot(canonicalWorkspace: string, gitRoot: string): string | undefined {
  if (!existsSync(join(gitRoot, '.git'))) return undefined
  try {
    const toplevel = execFileSync('git', ['-C', canonicalWorkspace, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (realpathSync(toplevel) !== gitRoot) return undefined
    const headSha = execFileSync('git', ['-C', canonicalWorkspace, 'rev-parse', '--verify', '--end-of-options', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    /* v8 ignore next -- git rev-parse --verify HEAD returns 40 lowercase hex chars in SHA-1 repositories. */
    return REPO_SNAPSHOT_PATTERN.test(headSha) ? headSha : undefined
  } catch {
    return undefined
  }
}

function verifyTrustedAssertionVersion(
  config: ResolvedTaskEvidenceConfig,
  assertionName: string,
): { readonly ok: true; readonly version: string } | { readonly ok: false; readonly reason: string } {
  if (!ASSERTION_NAME_PATTERN.test(assertionName)) {
    return { ok: false, reason: 'assertion-name' }
  }
  const assertionPath = join(config.assertionsDir, `${assertionName}.json`)
  assertNoSymlinksOnExistingSegments(config.assertionsDir)
  assertNoSymlinksOnExistingSegments(assertionPath)
  if (!existsSync(assertionPath)) {
    return { ok: false, reason: 'missing-assertion' }
  }
  const rawBytes = readBoundedFile(assertionPath, config.maxMetadataBytes)
  try {
    parseStrictJsonObject(rawBytes, { asciiKeysOnly: true })
  } catch {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Trusted assertion file failed strict JSON parsing')
  }
  const version = createHash('sha256').update(rawBytes).digest('hex')
  return { ok: true, version }
}

function loadTrustedRunVerification(
  config: ResolvedTaskEvidenceConfig,
  workspaceScope: string,
): { readonly ok: true; readonly record: TaskRunVerificationV1 } | { readonly ok: false; readonly reason: string } {
  if (!WORKSPACE_SCOPE_PATTERN.test(workspaceScope)) {
    return { ok: false, reason: 'workspace-scope' }
  }
  const runPath = join(config.runsDir, `${workspaceScope}.json`)
  assertNoSymlinksOnExistingSegments(config.runsDir)
  assertNoSymlinksOnExistingSegments(runPath)
  if (!existsSync(runPath)) {
    return { ok: false, reason: 'missing-run-record' }
  }
  const bytes = readBoundedFile(runPath, config.maxMetadataBytes)
  let parsed: Record<string, unknown>
  try {
    parsed = parseStrictJsonObject(bytes, { asciiKeysOnly: true })
  } catch {
    return { ok: false, reason: 'invalid-run-record' }
  }
  if (!validateRunVerificationRecord(parsed)) {
    return { ok: false, reason: 'invalid-run-record' }
  }
  return { ok: true, record: parsed }
}

function safeAuditField(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) && findSensitiveStringViolation(value) === undefined
    ? value
    : null
}

function appendAuditEntry(
  config: ResolvedTaskEvidenceConfig,
  entry: {
    readonly action: TaskEvidenceAuditAction
    readonly timestamp: string
    readonly evidenceId: unknown
    readonly grantId: unknown
    readonly workspaceScope: unknown
    readonly reason: string
  },
): void {
  const auditPath = join(config.evidenceRoot, 'audit.jsonl')
  assertNoSymlinksOnExistingSegments(config.evidenceRoot)
  mkdirSync(config.evidenceRoot, { recursive: true, mode: 0o700 })
  assertNoSymlinksOnExistingSegments(auditPath)
  if (existsSync(auditPath) && !lstatSync(auditPath).isFile()) {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Audit path is not a regular file')
  }
  const record: TaskEvidenceAuditRecord = {
    schema: TASK_EVIDENCE_AUDIT_SCHEMA,
    action: entry.action,
    timestamp: entry.timestamp,
    evidence_id: safeAuditField(entry.evidenceId, EVIDENCE_ID_PATTERN),
    grant_id: safeAuditField(entry.grantId, GRANT_ID_PATTERN),
    trial_id: null,
    workspace_scope: safeAuditField(entry.workspaceScope, WORKSPACE_SCOPE_PATTERN),
    reason: toSafeAuditReason(entry.reason),
  }
  const fd = openSync(
    auditPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW,
    0o600,
  )
  try {
    appendFileSync(fd, `${JSON.stringify(record)}\n`, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function lockTarget(config: ResolvedTaskEvidenceConfig): string {
  assertNoSymlinksOnExistingSegments(config.evidenceRoot)
  mkdirSync(config.evidenceRoot, { recursive: true, mode: 0o700 })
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
  appendAuditEntry(config, {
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
    unlinkSync(filePath)
  } catch {
    /* Cleanup failure during rollback leaves the outer I/O failure as the surfaced error. */
  }
}

/**
 * Export one minimal redacted `TaskEvidence.v1` record after a settled task when enabled and explicitly authorized.
 * Independently verifies workspace Git `HEAD`, trusted assertion digest, trusted run verification record,
 * and settled task outcome, committing `audit.jsonl` before making the sample visible.
 * @param config - resolved task-evidence configuration.
 * @param input - settled task facts (`workspaceRoot`, `turnEndKind`, `exitCode`, `hadExecutionFailure`).
 * @returns export outcome (`disabled`, `unauthorized`, `rejected`, or `exported`).
 */
export async function exportTaskEvidence(
  config: ResolvedTaskEvidenceConfig,
  input: ExportAfterTaskInput,
): Promise<ExportTaskEvidenceResult> {
  if (!config.enabled) return { status: 'disabled' }
  const nowUtc = input.nowUtc ?? formatUtcSeconds()
  const { canonicalWorkspace, gitRoot } = assertUntrustedWorkspaceDisjoint(input.workspaceRoot, [
    config.evidenceRoot,
    config.grantsPath,
    config.revocationsPath,
    config.assertionsDir,
    config.runsDir,
  ])

  return withFileLock(lockTarget(config), async () => {
    const grant = findWorkspaceGrant(config, canonicalWorkspace)
    if (grant === undefined) {
      return { status: 'unauthorized', reason: existsSync(config.grantsPath) ? 'workspace-ungranted' : 'missing-grant-store' }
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

    const actualRepoSnapshot = resolveActualGitSnapshot(canonicalWorkspace, gitRoot)
    if (actualRepoSnapshot === undefined) {
      return rejectAndAudit(config, nowUtc, grant, 'missing-snapshot')
    }
    if (actualRepoSnapshot !== grantSnapshot) {
      return rejectAndAudit(config, nowUtc, grant, 'unpinned-snapshot')
    }

    const assertionCheck = verifyTrustedAssertionVersion(config, grantAssertionName)
    if (!assertionCheck.ok) {
      return rejectAndAudit(config, nowUtc, grant, assertionCheck.reason)
    }
    if (assertionCheck.version !== grantAssertionVersion) {
      return rejectAndAudit(config, nowUtc, grant, 'assertion-mismatch')
    }

    const runCheck = loadTrustedRunVerification(config, grantScope)
    if (!runCheck.ok) {
      return rejectAndAudit(config, nowUtc, grant, runCheck.reason)
    }
    const runRecord = runCheck.record
    if (runRecord.workspace_scope !== grantScope) {
      return rejectAndAudit(config, nowUtc, grant, 'cross-workspace')
    }
    if (runRecord.repo_snapshot !== actualRepoSnapshot) {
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
      repoSnapshot: actualRepoSnapshot,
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
      pinnedRepoSnapshot: actualRepoSnapshot,
      pinnedWorkspaceScope: grantScope,
      expectedAssertionVersion: assertionCheck.version,
      revokedGrantIds,
    })
    if (rejection !== undefined) {
      return rejectAndAudit(config, nowUtc, grant, rejection)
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
    try {
      appendAuditEntry(config, {
        action: 'export',
        timestamp: nowUtc,
        evidenceId: evidence.evidence_id,
        grantId: evidence.authorization.grant_id,
        workspaceScope: evidence.workspace_scope,
        reason: 'granted',
      })
      assertNoSymlinksOnExistingSegments(samplePath)
      renameSync(stagingPath, samplePath)
    } catch (error: unknown) {
      unlinkQuietly(stagingPath)
      throw error
    }
    return { status: 'exported', evidence, path: samplePath }
  })
}

/**
 * Delete one exported `TaskEvidence.v1` artifact while preserving `audit.jsonl` and `revocations.json`.
 * Restores the sample file if appending the `'delete'` audit entry fails.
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
    if (!existsSync(samplePath)) return false
    const stat = lstatSync(samplePath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new TaskEvidenceStoreError('SYMLINK_FORBIDDEN', 'Refusing to delete non-regular sample path')
    }
    const backup = readFileSync(samplePath, 'utf8')
    await unlink(samplePath)
    try {
      appendAuditEntry(config, {
        action: 'delete',
        timestamp: nowUtc,
        evidenceId,
        grantId: null,
        workspaceScope: null,
        reason: 'sample-deleted',
      })
    } catch (error: unknown) {
      await writeFileAtomic(samplePath, backup, { mode: 0o600, dirMode: 0o700 })
      throw error
    }
    return true
  })
}

/**
 * Revoke an export/replay `grant_id` without deleting audit records or modifying workspace files.
 * Restores `revocations.json` if appending the `'revoke'` audit entry fails.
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
    const hadPrevious = existsSync(config.revocationsPath)
    const previousBytes = hadPrevious ? readFileSync(config.revocationsPath, 'utf8') : undefined
    const doc = loadRevocationDocument(config)
    const grants = doc.grants.some(entry => entry.grant_id === grantId)
      ? doc.grants
      : [...doc.grants, { grant_id: grantId, revoked_at: nowUtc, reason, effect: 'replay-forbidden' as const }]
    await writeFileAtomic(config.revocationsPath, `${JSON.stringify({ schema: REVOCATION_LIST_SCHEMA, grants }, null, 2)}\n`, {
      mode: 0o600,
      dirMode: 0o700,
    })
    try {
      appendAuditEntry(config, {
        action: 'revoke',
        timestamp: nowUtc,
        evidenceId: null,
        grantId,
        workspaceScope: null,
        reason: 'revoked',
      })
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
  if (existsSync(auditPath) && !lstatSync(auditPath).isFile()) {
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', 'Audit path is not a regular file')
  }
  if (!existsSync(auditPath)) return []
  const raw = readFileSync(auditPath, 'utf8')
  return raw.split('\n').filter(Boolean).map(line => JSON.parse(line) as TaskEvidenceAuditRecord)
}
