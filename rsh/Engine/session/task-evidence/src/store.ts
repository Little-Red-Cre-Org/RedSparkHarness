/**
 * Fail-closed storage, explicit grant admission, sample deletion, grant revocation,
 * and append-only audit logging for `TaskEvidence.v1`.
 *
 * Security boundaries enforced here:
 * - Reads grants and writes evidence/audit strictly in user-controlled `$RSH_HOME` / `evidenceRoot`,
 *   never inside the workspace or its enclosing Git repository root.
 * - Rejects symlinks across `evidenceRoot`, `grantsPath`, `revocationsPath`, `samples/`, and `audit.jsonl`.
 * - Enforces strict RFC 8259 JSON decoding on grant and revocation files.
 * - Sanitizes audit entries so rejected sample payloads and secret strings never enter `audit.jsonl`.
 * - Serializes mutations with `withFileLock` and commits artifacts via `writeFileAtomic`.
 *
 * @module @redspark/rsh-task-evidence/store
 */

import {
  appendFileSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { withFileLock, writeFileAtomic } from '@redspark/rsh-atomic-write'
import { parseStrictJsonObject } from '@redspark/rsh-rsi-policy'
import { type ResolvedTaskEvidenceConfig } from './config.ts'
import {
  EVIDENCE_ID_PATTERN,
  GRANT_ID_PATTERN,
  REVOCATION_LIST_SCHEMA,
  TASK_EVIDENCE_AUDIT_SCHEMA,
  WORKSPACE_SCOPE_PATTERN,
  type ExportAfterTaskInput,
  type ExportTaskEvidenceResult,
  type RevocationListV1,
  type RevokedGrantEntry,
  type TaskEvidenceAuditAction,
  type TaskEvidenceAuditRecord,
  type TaskEvidenceCatalogLabel,
  type TaskEvidenceFailureClass,
  type TaskEvidenceOutcome,
  type TaskEvidenceV1,
  type WorkspaceExportGrant,
} from './types.ts'
import {
  admitTaskEvidence,
  buildMinimalTaskEvidence,
  findSensitiveStringViolation,
  formatUtcSeconds,
  parseStrictUtcTimestamp,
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
   * @param message - diagnostic explaining the boundary or metadata failure.
   */
  constructor(
    public readonly code: TaskEvidenceStoreErrorCode,
    message: string,
  ) {
    super(`task-evidence [${code}]: ${message}`)
    this.name = 'TaskEvidenceStoreError'
  }
}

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
      throw new TaskEvidenceStoreError('SYMLINK_FORBIDDEN', `Symlink rejected in evidence path: ${current}`)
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

function assertUntrustedWorkspaceDisjoint(workspaceRoot: string, trustedPaths: readonly string[]): string {
  assertNoSymlinksOnExistingSegments(workspaceRoot)
  const canonicalWorkspace = realpathSync(workspaceRoot)
  const gitRoot = findGitRoot(canonicalWorkspace)
  for (const candidate of trustedPaths) {
    assertNoSymlinksOnExistingSegments(candidate)
    const canonicalCandidate = canonicalDirOrNearestParent(candidate)
    if (!isDisjoint(canonicalCandidate, canonicalWorkspace) || !isDisjoint(canonicalCandidate, gitRoot)) {
      throw new TaskEvidenceStoreError(
        'UNTRUSTED_EVIDENCE_PATH',
        `Trusted evidence path ${candidate} must stay strictly outside workspace and Git roots`,
      )
    }
  }
  return canonicalWorkspace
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
      throw new TaskEvidenceStoreError('SYMLINK_FORBIDDEN', `Symlink rejected opening ${filePath}`)
    }
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', `Unable to read ${filePath}: ${String(error)}`)
    /* v8 ignore stop */
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) {
      throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', `Expected regular file at ${filePath}`)
    }
    if (stat.size > maxBytes) {
      throw new TaskEvidenceStoreError('OVERSIZED_METADATA', `File ${filePath} exceeds ${maxBytes} bytes`)
    }
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset <= maxBytes) {
      const read = readSync(fd, buf, offset, maxBytes + 1 - offset, null)
      if (read === 0) break
      offset += read
    }
    /* v8 ignore next -- guards concurrent file growth during bounded read. */
    if (offset > maxBytes) throw new TaskEvidenceStoreError('OVERSIZED_METADATA', `File ${filePath} exceeds ${maxBytes} bytes`)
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
  } catch (error: unknown) {
    throw new TaskEvidenceStoreError(errorCode, `${filePath} failed strict JSON parsing: ${String(error)}`)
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

function safeAuditField(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null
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
  const reasonViolation = findSensitiveStringViolation(entry.reason)
  const record: TaskEvidenceAuditRecord = {
    schema: TASK_EVIDENCE_AUDIT_SCHEMA,
    action: entry.action,
    timestamp: entry.timestamp,
    evidence_id: safeAuditField(entry.evidenceId, EVIDENCE_ID_PATTERN),
    grant_id: safeAuditField(entry.grantId, GRANT_ID_PATTERN),
    trial_id: null,
    workspace_scope: safeAuditField(entry.workspaceScope, WORKSPACE_SCOPE_PATTERN),
    reason: reasonViolation === undefined ? entry.reason : `redacted:${reasonViolation}`,
  }
  const fd = openSync(
    auditPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW,
    0o600,
  )
  try {
    appendFileSync(fd, `${JSON.stringify(record)}\n`, 'utf8')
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

function asStringField(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function rawGrantToCandidate(
  grant: Record<string, unknown>,
  input: ExportAfterTaskInput,
): unknown {
  const catalogLabel = input.catalogLabel ?? asStringField(grant.catalogLabel, 'absent')
  const outcome = input.outcome
    ?? asStringField(grant.outcome, catalogLabel === 'initial' ? 'reproduced' : 'not-reproduced')
  const failureClass = input.failureClass
    ?? asStringField(grant.failureClass, outcome === 'reproduced' ? 'refresh-observation-order' : 'none')
  const visibleOn = input.visibleOn ?? asStringField(grant.visibleOn, 'original-session')
  const allowedContext = Array.isArray(grant.allowedContext) ? grant.allowedContext : []
  const assertionRef = asPlainRecord(grant.assertionRef) as unknown as WorkspaceExportGrant['assertionRef']
  const auth = asPlainRecord(grant.authorization) as unknown as WorkspaceExportGrant['authorization']

  return buildMinimalTaskEvidence({
    workspaceScope: asStringField(grant.workspaceScope),
    repoSnapshot: asStringField(grant.repoSnapshot),
    goal: asStringField(grant.goal) as WorkspaceExportGrant['goal'],
    allowedContext: allowedContext as WorkspaceExportGrant['allowedContext'],
    outcome: outcome as TaskEvidenceOutcome,
    turnEndKind: input.turnEndKind,
    exitCode: input.exitCode,
    visibleOn,
    catalogLabel: catalogLabel as TaskEvidenceCatalogLabel,
    failureClass: failureClass as TaskEvidenceFailureClass,
    assertionRef,
    authorization: auth,
  })
}

/**
 * Export one minimal redacted `TaskEvidence.v1` record after a settled task when enabled and explicitly authorized.
 * Refuses untrusted paths, revoked/expired grants, sensitive strings, and observation-order violations.
 * @param config - resolved task-evidence configuration.
 * @param input - settled task facts (`workspaceRoot`, `turnEndKind`, `exitCode`, optional synthetic labels).
 * @returns export outcome (`disabled`, `unauthorized`, `rejected`, or `exported`).
 */
export async function exportTaskEvidence(
  config: ResolvedTaskEvidenceConfig,
  input: ExportAfterTaskInput,
): Promise<ExportTaskEvidenceResult> {
  if (!config.enabled) return { status: 'disabled' }
  const nowUtc = input.nowUtc ?? formatUtcSeconds()
  const canonicalWorkspace = assertUntrustedWorkspaceDisjoint(input.workspaceRoot, [
    config.evidenceRoot,
    config.grantsPath,
    config.revocationsPath,
  ])

  return withFileLock(lockTarget(config), async () => {
    const grant = findWorkspaceGrant(config, canonicalWorkspace)
    if (grant === undefined) {
      return { status: 'unauthorized', reason: existsSync(config.grantsPath) ? 'workspace-ungranted' : 'missing-grant-store' }
    }
    const revokedGrantIds = new Set(loadRevocationDocument(config).grants.map(entry => entry.grant_id))
    const candidate = rawGrantToCandidate(grant, input)
    const grantId = asPlainRecord(grant.authorization).grant_id
    const rejection = admitTaskEvidence(candidate, {
      nowUtc,
      revokedGrantIds,
    })
    if (rejection !== undefined) {
      appendAuditEntry(config, {
        action: 'reject',
        timestamp: nowUtc,
        evidenceId: null,
        grantId,
        workspaceScope: grant.workspaceScope,
        reason: rejection,
      })
      return { status: 'rejected', reason: rejection }
    }

    const evidence = candidate as TaskEvidenceV1
    const samplesDir = join(config.evidenceRoot, 'samples')
    assertNoSymlinksOnExistingSegments(samplesDir)
    const samplePath = join(samplesDir, `${evidence.evidence_id}.json`)
    assertNoSymlinksOnExistingSegments(samplePath)
    await writeFileAtomic(samplePath, `${JSON.stringify(evidence, null, 2)}\n`, {
      mode: 0o600,
      dirMode: 0o700,
    })
    appendAuditEntry(config, {
      action: 'export',
      timestamp: nowUtc,
      evidenceId: evidence.evidence_id,
      grantId: evidence.authorization.grant_id,
      workspaceScope: evidence.workspace_scope,
      reason: 'granted',
    })
    return { status: 'exported', evidence, path: samplePath }
  })
}

/**
 * Delete one exported `TaskEvidence.v1` artifact while preserving `audit.jsonl` and `revocations.json`.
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
    throw new TaskEvidenceStoreError('UNTRUSTED_EVIDENCE_PATH', `Invalid evidence_id: ${evidenceId}`)
  }
  assertNoSymlinksOnExistingSegments(config.evidenceRoot)
  const samplesDir = join(config.evidenceRoot, 'samples')
  const samplePath = join(samplesDir, `${evidenceId}.json`)
  assertNoSymlinksOnExistingSegments(samplePath)

  return withFileLock(lockTarget(config), async () => {
    if (!existsSync(samplePath)) return false
    const stat = lstatSync(samplePath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new TaskEvidenceStoreError('SYMLINK_FORBIDDEN', `Refusing to delete non-regular sample path: ${samplePath}`)
    }
    await unlink(samplePath)
    appendAuditEntry(config, {
      action: 'delete',
      timestamp: nowUtc,
      evidenceId,
      grantId: null,
      workspaceScope: null,
      reason: 'sample-deleted',
    })
    return true
  })
}

/**
 * Revoke an export/replay `grant_id` without deleting audit records or modifying workspace files.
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
    throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', `Invalid grant_id: ${grantId}`)
  }
  if (reason.length === 0 || findSensitiveStringViolation(reason) !== undefined) {
    throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', 'Revocation reason rejected by redaction policy')
  }
  if (parseStrictUtcTimestamp(nowUtc) === undefined) {
    throw new TaskEvidenceStoreError('INVALID_REVOCATION_LIST', `Invalid UTC timestamp: ${nowUtc}`)
  }
  assertNoSymlinksOnExistingSegments(config.revocationsPath)

  await withFileLock(lockTarget(config), async () => {
    const doc = loadRevocationDocument(config)
    const grants = doc.grants.some(entry => entry.grant_id === grantId)
      ? doc.grants
      : [...doc.grants, { grant_id: grantId, revoked_at: nowUtc, reason, effect: 'replay-forbidden' as const }]
    await writeFileAtomic(config.revocationsPath, `${JSON.stringify({ schema: REVOCATION_LIST_SCHEMA, grants }, null, 2)}\n`, {
      mode: 0o600,
      dirMode: 0o700,
    })
    appendAuditEntry(config, {
      action: 'revoke',
      timestamp: nowUtc,
      evidenceId: null,
      grantId,
      workspaceScope: null,
      reason,
    })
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
  if (!existsSync(auditPath)) return []
  const raw = readFileSync(auditPath, 'utf8')
  return raw.split('\n').filter(Boolean).map(line => JSON.parse(line) as TaskEvidenceAuditRecord)
}
