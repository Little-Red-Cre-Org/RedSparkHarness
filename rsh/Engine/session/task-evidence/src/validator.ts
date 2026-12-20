/**
 * Whitelist redaction, strict schema validation, and admission checks for `TaskEvidence.v1`.
 *
 * Validation order matches the Stage-2 specification: structural key presence is checked
 * first (unknown/missing keys fail closed without stripping), all strings are scanned for
 * sensitive patterns before enum validation so truncated secrets never slip past format
 * checks, and closed vocabularies and time/revocation bounds are enforced last.
 *
 * @module @redspark/rsh-task-evidence/validator
 */

import { randomBytes } from 'node:crypto'
import { unicodeCodePointLength } from '@redspark/rsh-rsi-policy'
import {
  ASSERTION_NAME_PATTERN,
  EVIDENCE_ID_PATTERN,
  GRANT_ID_PATTERN,
  MAX_EVIDENCE_STRING_CODE_POINTS,
  PINNED_TASK_RUN_VERIFICATION_SCHEMA,
  REPO_SNAPSHOT_PATTERN,
  RUN_EXECUTION_ID_PATTERN,
  SHA256_HEX_PATTERN,
  TASK_EVIDENCE_ALLOWED_CONTEXT,
  TASK_EVIDENCE_APPROVERS,
  TASK_EVIDENCE_AUTHORIZATION_SCOPES,
  TASK_EVIDENCE_AUTHORIZATION_STATES,
  TASK_EVIDENCE_CATALOG_LABELS,
  TASK_EVIDENCE_FAILURE_CLASSES,
  TASK_EVIDENCE_GOALS,
  TASK_EVIDENCE_OUTCOMES,
  TASK_EVIDENCE_SAFE_AUDIT_REASONS,
  TASK_EVIDENCE_SCHEMA,
  TASK_EVIDENCE_TURN_END_KINDS,
  TASK_EVIDENCE_VISIBLE_ON,
  TASK_RUN_VERIFICATION_SCHEMA,
  UTC_TIMESTAMP_PATTERN,
  WORKSPACE_SCOPE_PATTERN,
  type TaskEvidenceAllowedContext,
  type TaskEvidenceAssertionRef,
  type TaskEvidenceAuthorization,
  type TaskEvidenceCatalogLabel,
  type TaskEvidenceFailureClass,
  type TaskEvidenceGoal,
  type TaskEvidenceOutcome,
  type TaskEvidenceTurnEndKind,
  type TaskEvidenceV1,
  type TaskRunVerificationV1,
  type TaskRunVerificationV2,
} from './types.ts'

const EVIDENCE_KEYS = [
  'allowed_context',
  'assertion_ref',
  'authorization',
  'evidence_id',
  'failure_class',
  'goal',
  'redacted_result',
  'repo_snapshot',
  'schema',
  'workspace_scope',
] as const

const RESULT_KEYS = ['catalog_label', 'exit_code', 'outcome', 'turn_end_kind', 'visible_on'] as const
const AUTH_KEYS = ['approver', 'grant_id', 'not_after', 'not_before', 'scope', 'state'] as const
const ASSERTION_KEYS = ['name', 'version'] as const
const RUN_VERIFICATION_KEYS = [
  'assertion_ref',
  'catalog_label',
  'failure_class',
  'outcome',
  'repo_snapshot',
  'schema',
  'visible_on',
  'workspace_scope',
] as const
const RUN_VERIFICATION_KEY_SET: ReadonlySet<string> = new Set([...RUN_VERIFICATION_KEYS, 'execution_id', 'grant_digest'])

const SAFE_AUDIT_REASON_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_SAFE_AUDIT_REASONS)

const SECRET_RE = /(?:api[_-]?key|secret|password|bearer\s+|sk-[a-z0-9]|AKIA[0-9A-Z]{8,}|-----BEGIN |ghp_|github_pat_|xox[baprs]-)/iu
const SESSION_MARKER_RE = /(?:session\/end-seed|user\/message|assistant\/message|tool\/call)/u
const HOME_PATH_RE = /(?:\/home\/|\/Users\/|C:\\Users\\)/u

const GOAL_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_GOALS)
const ALLOWED_CONTEXT_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_ALLOWED_CONTEXT)
const OUTCOME_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_OUTCOMES)
const TURN_END_KIND_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_TURN_END_KINDS)
const VISIBLE_ON_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_VISIBLE_ON)
const CATALOG_LABEL_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_CATALOG_LABELS)
const FAILURE_CLASS_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_FAILURE_CLASSES)
const AUTH_STATE_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_AUTHORIZATION_STATES)
const AUTH_SCOPE_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_AUTHORIZATION_SCOPES)
const APPROVER_SET: ReadonlySet<string> = new Set<string>(TASK_EVIDENCE_APPROVERS)

/** Reasons a string fails the Stage-2 redaction scan. */
export type SensitiveStringViolation =
  | 'secret-pattern'
  | 'session-marker'
  | 'home-path'
  | 'overlong-string'

/** Options for {@link admitTaskEvidence}. */
export interface TaskEvidenceAdmissionOptions {
  /** UTC clock timestamp (`YYYY-MM-DDTHH:MM:SSZ`) for grant window verification. */
  readonly nowUtc: string
  /** Expected 40-char commit SHA when pinned to a snapshot. */
  readonly pinnedRepoSnapshot?: string
  /** Expected opaque workspace scope token when pinned to a workspace. */
  readonly pinnedWorkspaceScope?: string
  /** Expected single live grant identifier when pinned. */
  readonly liveGrantId?: string
  /** Expected SHA-256 hex digest of the hidden scorer assertion file. */
  readonly expectedAssertionVersion?: string
  /** Set of revoked `grant_id` values that forbid export and replay. */
  readonly revokedGrantIds?: ReadonlySet<string>
}

/** Input fields accepted when constructing a minimal whitelisted `TaskEvidence.v1`. */
export interface BuildMinimalTaskEvidenceInput {
  readonly workspaceScope: string
  readonly repoSnapshot: string
  readonly goal: TaskEvidenceGoal
  readonly allowedContext: readonly TaskEvidenceAllowedContext[]
  readonly outcome: TaskEvidenceOutcome
  readonly turnEndKind: TaskEvidenceTurnEndKind
  readonly exitCode: number
  readonly visibleOn: string
  readonly catalogLabel: TaskEvidenceCatalogLabel
  readonly failureClass: TaskEvidenceFailureClass
  readonly assertionRef: TaskEvidenceAssertionRef
  readonly authorization: TaskEvidenceAuthorization
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkExactKeys(obj: Record<string, unknown>, expected: readonly string[]): string | undefined {
  const actual = Object.keys(obj)
  const expectedSet = new Set(expected)
  const actualSet = new Set(actual)
  if (actual.some(key => !expectedSet.has(key))) return 'unknown-field'
  if (expected.some(key => !actualSet.has(key))) return 'missing-field'
  return undefined
}

function* walkStrings(value: unknown): Generator<string> {
  if (typeof value === 'string') {
    yield value
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) yield* walkStrings(item)
    return
  }
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      yield key
      yield* walkStrings(item)
    }
  }
}

/**
 * Format a `Date` as strict UTC `YYYY-MM-DDTHH:MM:SSZ` without fractional seconds.
 * @param date - timestamp to format (defaults to current clock).
 * @returns formatted UTC string.
 */
export function formatUtcSeconds(date: Date = new Date()): string {
  return `${date.toISOString().slice(0, 19)}Z`
}

/**
 * Validate a strict UTC `YYYY-MM-DDTHH:MM:SSZ` calendar timestamp.
 * @param value - candidate timestamp string.
 * @returns epoch milliseconds when valid, or `undefined`.
 */
export function parseStrictUtcTimestamp(value: string): number | undefined {
  if (!UTC_TIMESTAMP_PATTERN.test(value)) return undefined
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) return undefined
  return `${new Date(ms).toISOString().slice(0, 19)}Z` === value ? ms : undefined
}

/**
 * Scan one string for secret patterns, session transcript markers, home paths, or overlong content.
 * @param text - candidate string from an evidence or grant payload.
 * @returns the first matching violation tag, or `undefined` when clean.
 */
export function findSensitiveStringViolation(text: string): SensitiveStringViolation | undefined {
  if (SECRET_RE.test(text)) return 'secret-pattern'
  if (SESSION_MARKER_RE.test(text)) return 'session-marker'
  if (HOME_PATH_RE.test(text)) return 'home-path'
  if (unicodeCodePointLength(text) > MAX_EVIDENCE_STRING_CODE_POINTS) return 'overlong-string'
  return undefined
}

/**
 * Scan any nested JSON value recursively for sensitive strings.
 * @param value - parsed object, array, or scalar value.
 * @returns the first matching violation tag, or `undefined` when all strings are clean.
 */
export function findNestedSensitiveStringViolation(value: unknown): SensitiveStringViolation | undefined {
  for (const text of walkStrings(value)) {
    const hit = findSensitiveStringViolation(text)
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * Normalize an audit reason into the closed safe allowlist so raw payloads or keys never persist.
 * @param reason - candidate reason string.
 * @returns an allowlisted safe reason code (`'rejected'` when unrecognized).
 */
export function toSafeAuditReason(reason: string): string {
  return SAFE_AUDIT_REASON_SET.has(reason) ? reason : 'rejected'
}

/**
 * Validate the observation fields and version-specific identity fields of a trusted run record.
 * Enforces exact keys, sensitivity bounds, and consistency between `outcome`, `failure_class`, and `catalog_label`.
 * @param doc - parsed verification record object.
 * @returns whether the record has a supported schema and valid fields.
 */
export function validateRunVerificationRecord(doc: unknown): doc is TaskRunVerificationV1 | TaskRunVerificationV2 {
  if (!isPlainObject(doc)) return false
  const actualKeys = Object.keys(doc)
  if (actualKeys.some(key => !RUN_VERIFICATION_KEY_SET.has(key))) return false
  if (RUN_VERIFICATION_KEYS.some(key => !(key in doc))) return false
  if (doc.schema === PINNED_TASK_RUN_VERIFICATION_SCHEMA) {
    if (typeof doc.execution_id !== 'string' || typeof doc.grant_digest !== 'string' || !SHA256_HEX_PATTERN.test(doc.grant_digest)) {
      return false
    }
  } else if (doc.schema !== TASK_RUN_VERIFICATION_SCHEMA || 'grant_digest' in doc) {
    return false
  }
  if (doc.execution_id !== undefined && (typeof doc.execution_id !== 'string' || !RUN_EXECUTION_ID_PATTERN.test(doc.execution_id))) {
    return false
  }
  if (findNestedSensitiveStringViolation(doc) !== undefined) return false
  if (typeof doc.workspace_scope !== 'string' || !WORKSPACE_SCOPE_PATTERN.test(doc.workspace_scope)) return false
  if (typeof doc.repo_snapshot !== 'string' || !REPO_SNAPSHOT_PATTERN.test(doc.repo_snapshot)) return false
  const assertion = doc.assertion_ref
  if (!isPlainObject(assertion) || checkExactKeys(assertion, ASSERTION_KEYS) !== undefined) return false
  if (typeof assertion.name !== 'string' || !ASSERTION_NAME_PATTERN.test(assertion.name)) return false
  if (typeof assertion.version !== 'string' || !SHA256_HEX_PATTERN.test(assertion.version)) return false
  if (typeof doc.outcome !== 'string' || !OUTCOME_SET.has(doc.outcome)) return false
  if (typeof doc.failure_class !== 'string' || !FAILURE_CLASS_SET.has(doc.failure_class)) return false
  if (typeof doc.catalog_label !== 'string' || !CATALOG_LABEL_SET.has(doc.catalog_label)) return false
  if (typeof doc.visible_on !== 'string' || !VISIBLE_ON_SET.has(doc.visible_on)) return false
  if (doc.outcome === 'reproduced') {
    return doc.failure_class === 'refresh-observation-order' && doc.catalog_label === 'initial'
  }
  return doc.failure_class === 'none'
}

/**
 * Validate the structural schema, sensitivity bounds, closed vocabulary, and authorization window of `TaskEvidence.v1`.
 * Rejects unknown keys, sensitive strings, and invalid field formats without mutating or stripping input.
 * @param doc - parsed evidence candidate.
 * @param nowUtc - current UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
 * @returns rejection reason code, or `undefined` when valid.
 */
export function validateTaskEvidenceSchema(doc: unknown, nowUtc: string): string | undefined {
  if (!isPlainObject(doc)) return 'not-object'
  const sensitiveHit = findNestedSensitiveStringViolation(doc)
  if (sensitiveHit !== undefined) return sensitiveHit
  const topKeyError = checkExactKeys(doc, EVIDENCE_KEYS)
  if (topKeyError !== undefined) return topKeyError
  if (doc.schema !== TASK_EVIDENCE_SCHEMA) return 'schema'

  if (typeof doc.evidence_id !== 'string' || !EVIDENCE_ID_PATTERN.test(doc.evidence_id)) return 'evidence-id'
  if (typeof doc.workspace_scope !== 'string' || !WORKSPACE_SCOPE_PATTERN.test(doc.workspace_scope)) return 'workspace-scope'
  if (typeof doc.repo_snapshot !== 'string' || !REPO_SNAPSHOT_PATTERN.test(doc.repo_snapshot)) return 'snapshot'
  if (typeof doc.goal !== 'string' || !GOAL_SET.has(doc.goal)) return 'goal'
  if (typeof doc.failure_class !== 'string' || !FAILURE_CLASS_SET.has(doc.failure_class)) return 'failure-class'

  if (!Array.isArray(doc.allowed_context) || doc.allowed_context.length === 0
    || doc.allowed_context.some(item => typeof item !== 'string' || !ALLOWED_CONTEXT_SET.has(item))) {
    return 'allowed-context'
  }

  const result = doc.redacted_result
  if (!isPlainObject(result) || checkExactKeys(result, RESULT_KEYS) !== undefined) return 'redacted-result'
  if (typeof result.outcome !== 'string' || !OUTCOME_SET.has(result.outcome)) return 'outcome'
  if (typeof result.turn_end_kind !== 'string' || !TURN_END_KIND_SET.has(result.turn_end_kind)) return 'turn-end-kind'
  if (typeof result.visible_on !== 'string' || !VISIBLE_ON_SET.has(result.visible_on)) return 'visible-on'
  if (typeof result.catalog_label !== 'string' || !CATALOG_LABEL_SET.has(result.catalog_label)) return 'catalog-label'
  if (typeof result.exit_code !== 'number' || !Number.isSafeInteger(result.exit_code) || Object.is(result.exit_code, -0)) {
    return 'exit-code'
  }

  const assertion = doc.assertion_ref
  if (!isPlainObject(assertion) || checkExactKeys(assertion, ASSERTION_KEYS) !== undefined) return 'assertion-ref'
  if (typeof assertion.name !== 'string' || !ASSERTION_NAME_PATTERN.test(assertion.name)) return 'assertion-name'
  if (typeof assertion.version !== 'string' || !SHA256_HEX_PATTERN.test(assertion.version)) return 'assertion-version'

  return validateTaskEvidenceAuthorization(doc.authorization, nowUtc)
}

/**
 * Validate grant identity, approval and the inclusive authorization window.
 * @param auth - parsed authorization fields.
 * @param nowUtc - timestamp at which authorization is required.
 * @returns closed rejection reason, or `undefined` for a valid grant.
 */
export function validateTaskEvidenceAuthorization(auth: unknown, nowUtc: string): string | undefined {
  if (!isPlainObject(auth) || checkExactKeys(auth, AUTH_KEYS) !== undefined) return 'authorization'
  if (typeof auth.state !== 'string' || !AUTH_STATE_SET.has(auth.state)) return 'auth-state'
  if (typeof auth.scope !== 'string' || !AUTH_SCOPE_SET.has(auth.scope)) return 'auth-scope'
  if (typeof auth.approver !== 'string' || !APPROVER_SET.has(auth.approver)) return 'approver'
  if (typeof auth.grant_id !== 'string' || !GRANT_ID_PATTERN.test(auth.grant_id)) return 'grant-id'

  const notBeforeMs = typeof auth.not_before === 'string' ? parseStrictUtcTimestamp(auth.not_before) : undefined
  if (notBeforeMs === undefined) return 'not-before'
  const notAfterMs = typeof auth.not_after === 'string' ? parseStrictUtcTimestamp(auth.not_after) : undefined
  if (notAfterMs === undefined) return 'not-after'
  const nowMs = parseStrictUtcTimestamp(nowUtc)
  if (nowMs === undefined || nowMs < notBeforeMs || nowMs > notAfterMs) return 'grant-window'

  return undefined
}

/**
 * Admit a `TaskEvidence.v1` object against schema, redaction, snapshot, workspace, revocation, and assertion rules.
 * @param doc - parsed evidence candidate.
 * @param options - clock, pin, revocation, and assertion expectations.
 * @returns rejection reason code, or `undefined` when admitted.
 */
export function admitTaskEvidence(doc: unknown, options: TaskEvidenceAdmissionOptions): string | undefined {
  const schemaError = validateTaskEvidenceSchema(doc, options.nowUtc)
  if (schemaError !== undefined) return schemaError
  const evidence = doc as TaskEvidenceV1
  if (options.pinnedRepoSnapshot !== undefined && evidence.repo_snapshot !== options.pinnedRepoSnapshot) {
    return 'unpinned-snapshot'
  }
  if (options.pinnedWorkspaceScope !== undefined && evidence.workspace_scope !== options.pinnedWorkspaceScope) {
    return 'cross-workspace'
  }
  if (options.revokedGrantIds?.has(evidence.authorization.grant_id)) {
    return 'revoked-grant'
  }
  if (options.liveGrantId !== undefined && evidence.authorization.grant_id !== options.liveGrantId) {
    return 'unknown-grant'
  }
  if (options.expectedAssertionVersion !== undefined && evidence.assertion_ref.version !== options.expectedAssertionVersion) {
    return 'assertion-mismatch'
  }
  return undefined
}

/**
 * Mint a random non-session-derived `TaskEvidence.v1` identifier (`tev_<16 hex>`).
 * @returns fresh random identifier.
 */
export function generateEvidenceId(): string {
  return `tev_${randomBytes(8).toString('hex')}`
}

/**
 * Assemble a minimal whitelisted `TaskEvidence.v1` object using only explicit Stage-2 primitives.
 * The caller validates the resulting object through {@link admitTaskEvidence} before persisting.
 * @param input - whitelisted observation, snapshot, assertion reference, and authorization fields.
 * @returns assembled `TaskEvidence.v1` document with a random `evidence_id`.
 */
export function buildMinimalTaskEvidence(input: BuildMinimalTaskEvidenceInput): TaskEvidenceV1 {
  const uniqueContext = [...new Set(input.allowedContext)]
  return {
    schema: TASK_EVIDENCE_SCHEMA,
    evidence_id: generateEvidenceId(),
    workspace_scope: input.workspaceScope,
    repo_snapshot: input.repoSnapshot,
    goal: input.goal,
    allowed_context: uniqueContext,
    redacted_result: {
      outcome: input.outcome,
      turn_end_kind: input.turnEndKind,
      exit_code: input.exitCode,
      visible_on: input.visibleOn as TaskEvidenceV1['redacted_result']['visible_on'],
      catalog_label: input.catalogLabel,
    },
    failure_class: input.failureClass,
    assertion_ref: {
      name: input.assertionRef.name,
      version: input.assertionRef.version,
    },
    authorization: {
      state: input.authorization.state,
      grant_id: input.authorization.grant_id,
      scope: input.authorization.scope,
      not_before: input.authorization.not_before,
      not_after: input.authorization.not_after,
      approver: input.authorization.approver,
    },
  }
}
