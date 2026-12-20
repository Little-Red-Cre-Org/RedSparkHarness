/**
 * Closed-vocabulary schemas and domain contracts for P2 `TaskEvidence.v1`
 * post-task minimal redacted export, admission validation, revocation, and audit logging.
 *
 * @module @redspark/rsh-task-evidence/types
 */

/** Versioned schema identifier for exported minimal task evidence. */
export const TASK_EVIDENCE_SCHEMA = 'TaskEvidence.v1' as const

/** Versioned schema identifier for isolated offline replay receipts. */
export const REPLAY_RECEIPT_SCHEMA = 'ReplayReceipt.v1' as const

/** Versioned schema identifier for export/replay grant revocation lists. */
export const REVOCATION_LIST_SCHEMA = 'RevocationList.v1' as const

/** Versioned schema identifier for append-only task-evidence audit log records. */
export const TASK_EVIDENCE_AUDIT_SCHEMA = 'TaskEvidenceAudit.v1' as const

/** Closed set of permitted evidence goals in Stage-2. */
export const TASK_EVIDENCE_GOALS = ['refresh-observation-order'] as const

/** One permitted evidence goal identifier. */
export type TaskEvidenceGoal = typeof TASK_EVIDENCE_GOALS[number]

/** Closed set of structural context tags permitted in `allowed_context`. */
export const TASK_EVIDENCE_ALLOWED_CONTEXT = [
  'turn-end-kind',
  'visible-state-label',
  'exit-code',
] as const

/** One permitted `allowed_context` structural tag. */
export type TaskEvidenceAllowedContext = typeof TASK_EVIDENCE_ALLOWED_CONTEXT[number]

/** Closed set of replay observation outcomes. */
export const TASK_EVIDENCE_OUTCOMES = ['reproduced', 'not-reproduced'] as const

/** Outcome of comparing an observation against replay expectations. */
export type TaskEvidenceOutcome = typeof TASK_EVIDENCE_OUTCOMES[number]

/** Closed set of turn-end reason kinds recorded in `redacted_result.turn_end_kind`. */
export const TASK_EVIDENCE_TURN_END_KINDS = [
  'completed',
  'aborted',
  'blocked',
  'error',
  'max-tokens',
  'interrupted',
  'absent',
] as const

/** Redacted turn-end classification without error messages or prompt content. */
export type TaskEvidenceTurnEndKind = typeof TASK_EVIDENCE_TURN_END_KINDS[number]

/** Closed set of observation points allowed for refresh-order evidence. */
export const TASK_EVIDENCE_VISIBLE_ON = ['original-session'] as const

/** Observation point recorded in `redacted_result.visible_on`. */
export type TaskEvidenceVisibleOn = typeof TASK_EVIDENCE_VISIBLE_ON[number]

/** Closed set of synthetic or fixture catalog labels. */
export const TASK_EVIDENCE_CATALOG_LABELS = ['initial', 'fresh', 'absent'] as const

/** Catalog visibility label recorded in `redacted_result.catalog_label`. */
export type TaskEvidenceCatalogLabel = typeof TASK_EVIDENCE_CATALOG_LABELS[number]

/** Closed set of failure classifications in Stage-2. */
export const TASK_EVIDENCE_FAILURE_CLASSES = ['refresh-observation-order', 'none'] as const

/** Failure classification recorded on an evidence object. */
export type TaskEvidenceFailureClass = typeof TASK_EVIDENCE_FAILURE_CLASSES[number]

/** Closed set of authorization states allowed in `TaskEvidence.v1`. */
export const TASK_EVIDENCE_AUTHORIZATION_STATES = ['granted'] as const

/** Closed set of authorization scopes allowed for task evidence export and replay. */
export const TASK_EVIDENCE_AUTHORIZATION_SCOPES = ['export-replay'] as const

/** Closed set of approver identities allowed in Stage-2. */
export const TASK_EVIDENCE_APPROVERS = ['local-user'] as const

/** Maximum Unicode code points allowed in any `TaskEvidence.v1` string field. */
export const MAX_EVIDENCE_STRING_CODE_POINTS = 200

/** Default UTF-8 byte cap for evidence, grant, and revocation JSON files (64 KiB). */
export const DEFAULT_MAX_EVIDENCE_METADATA_BYTES = 65_536

/** Pattern for random non-session-derived evidence identifiers (`tev_<16 hex>`). */
export const EVIDENCE_ID_PATTERN = /^tev_[a-f0-9]{16}$/u

/** Pattern for per-turn unique execution identities (`tex_<16 hex>`). */
export const EXECUTION_ID_PATTERN = /^tex_[a-f0-9]{16}$/u

/** Pattern for explicit run-verification `execution_id` tokens (`8..64 [a-z0-9_-]`). */
export const RUN_EXECUTION_ID_PATTERN = /^[a-z0-9_-]{8,64}$/u

/** Pattern for opaque workspace scope tokens (`ws_<8..32 alnum>`). */
export const WORKSPACE_SCOPE_PATTERN = /^ws_[a-z0-9]{8,32}$/u

/** Pattern for explicit authorization grant identifiers (`grant_<8..48 alnum_>`). */
export const GRANT_ID_PATTERN = /^grant_[a-z0-9_]{8,48}$/u

/** Pattern for 40-character lowercase Git commit SHA snapshot pins. */
export const REPO_SNAPSHOT_PATTERN = /^[0-9a-f]{40}$/u

/** Pattern for hidden assertion reference names (`8..80 [a-z0-9-]`). */
export const ASSERTION_NAME_PATTERN = /^[a-z0-9-]{8,80}$/u

/** Pattern for 64-character lowercase SHA-256 hex digests. */
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u

/** Pattern for strict UTC timestamps (`YYYY-MM-DDTHH:MM:SSZ`). */
export const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u

/** Minimal redacted outcome fields carried inside `TaskEvidence.v1`. */
export interface TaskEvidenceRedactedResult {
  readonly outcome: TaskEvidenceOutcome
  readonly turn_end_kind: TaskEvidenceTurnEndKind
  readonly exit_code: number
  readonly visible_on: TaskEvidenceVisibleOn
  readonly catalog_label: TaskEvidenceCatalogLabel
}

/** Reference to a hidden scorer assertion without embedding the oracle payload. */
export interface TaskEvidenceAssertionRef {
  readonly name: string
  readonly version: string
}

/** Explicit local authorization grant stamped onto an exported evidence item. */
export interface TaskEvidenceAuthorization {
  readonly state: 'granted'
  readonly grant_id: string
  readonly scope: 'export-replay'
  readonly not_before: string
  readonly not_after: string
  readonly approver: 'local-user'
}

/** Complete `TaskEvidence.v1` document emitted strictly after explicit authorization. */
export interface TaskEvidenceV1 {
  readonly schema: 'TaskEvidence.v1'
  readonly evidence_id: string
  readonly workspace_scope: string
  readonly repo_snapshot: string
  readonly goal: TaskEvidenceGoal
  readonly allowed_context: readonly TaskEvidenceAllowedContext[]
  readonly redacted_result: TaskEvidenceRedactedResult
  readonly failure_class: TaskEvidenceFailureClass
  readonly assertion_ref: TaskEvidenceAssertionRef
  readonly authorization: TaskEvidenceAuthorization
}

/** One revoked grant entry inside `revocations.json`. */
export interface RevokedGrantEntry {
  readonly grant_id: string
  readonly revoked_at: string
  readonly reason: string
  readonly effect: 'replay-forbidden'
}

/** Document format for `revocations.json`. */
export interface RevocationListV1 {
  readonly schema: 'RevocationList.v1'
  readonly grants: readonly RevokedGrantEntry[]
}

/** Supported audit trail action names. */
export type TaskEvidenceAuditAction = 'export' | 'reject' | 'replay' | 'delete' | 'revoke'

/** Closed set of safe non-sensitive reason codes permitted in `audit.jsonl`. */
export const TASK_EVIDENCE_SAFE_AUDIT_REASONS = [
  'granted',
  'verified',
  'sample-deleted',
  'revoked',
  'not-object',
  'unknown-field',
  'missing-field',
  'schema',
  'secret-pattern',
  'session-marker',
  'home-path',
  'overlong-string',
  'evidence-id',
  'workspace-scope',
  'snapshot',
  'goal',
  'failure-class',
  'allowed-context',
  'redacted-result',
  'outcome',
  'turn-end-kind',
  'visible-on',
  'catalog-label',
  'exit-code',
  'assertion-ref',
  'assertion-name',
  'assertion-version',
  'authorization',
  'auth-state',
  'auth-scope',
  'approver',
  'grant-id',
  'not-before',
  'not-after',
  'grant-window',
  'unpinned-snapshot',
  'dirty-worktree',
  'cross-workspace',
  'revoked-grant',
  'unknown-grant',
  'assertion-mismatch',
  'observation-order',
  'missing-snapshot',
  'missing-assertion',
  'missing-run-record',
  'invalid-run-record',
  'unmatched-run-execution',
  'unverified-observation-content',
  'snapshot-drifted-during-turn',
  'duplicate-execution',
  'contradictory-success-outcome',
  'rejected',
] as const

/** Versioned schema identifier for trusted post-task run verification records. */
export const TASK_RUN_VERIFICATION_SCHEMA = 'TaskRunVerification.v1' as const

/** Run record written by the trusted observer API after verification of its snapshot inputs. */
export const PINNED_TASK_RUN_VERIFICATION_SCHEMA = 'TaskRunVerification.v2' as const

/** One workspace-scoped export authorization grant stored in user-controlled `$RSH_HOME`. */
export interface WorkspaceExportGrant {
  readonly workspaceRoot: string
  readonly workspaceScope: string
  readonly repoSnapshot: string
  readonly goal: TaskEvidenceGoal
  readonly allowedContext: readonly TaskEvidenceAllowedContext[]
  readonly assertionRef: TaskEvidenceAssertionRef
  readonly authorization: TaskEvidenceAuthorization
}

/** Legacy observation record. Export cannot establish which content it observed. */
export interface TaskRunVerificationV1 {
  readonly schema: 'TaskRunVerification.v1'
  readonly execution_id?: string
  readonly workspace_scope: string
  readonly repo_snapshot: string
  readonly assertion_ref: TaskEvidenceAssertionRef
  readonly outcome: TaskEvidenceOutcome
  readonly failure_class: TaskEvidenceFailureClass
  readonly catalog_label: TaskEvidenceCatalogLabel
  readonly visible_on: TaskEvidenceVisibleOn
}

/** Single-use observation produced from the authorized commit and assertion for one live turn. */
export interface TaskRunVerificationV2 extends Omit<TaskRunVerificationV1, 'schema' | 'execution_id'> {
  readonly schema: 'TaskRunVerification.v2'
  readonly execution_id: string
  readonly grant_digest: string
}

/** Closed outcome fields supplied by a trusted observer after evaluating its fixed inputs. */
export type TaskRunObservation = Pick<TaskRunVerificationV2, 'outcome' | 'failure_class' | 'catalog_label' | 'visible_on'>

/** Inputs for observing pinned content on behalf of a specific in-flight turn. */
export interface PinnedTaskObservationInput {
  readonly workspaceRoot: string
  readonly executionId: string
  /** Regular files selected by the observer, relative to the repository root. */
  readonly candidatePaths: readonly [string, ...string[]]
  /**
   * Evaluate only these verified file bytes, in selection order, against the verified assertion.
   * Run candidate code in an isolated environment with access only to the supplied candidate files and trusted runtime.
   */
  readonly observe: (
    files: readonly Buffer[],
    assertion: Readonly<Record<string, unknown>>,
  ) => TaskRunObservation | Promise<TaskRunObservation>
  readonly nowUtc?: string
}

/** Per-turn immutable execution binding captured BEFORE the task runs. */
export interface TurnEvidenceBinding {
  readonly executionId: string
  readonly workspaceRoot: string
  readonly canonicalWorkspace: string
  readonly gitRoot: string
  readonly startRepoSnapshot: string | undefined
  readonly startRepoClean: boolean
  readonly startWorktreeDigest: string | undefined
  readonly startGrantId: string | undefined
  readonly startWorkspaceScope: string | undefined
  readonly startGrantDigest: string | undefined
  readonly startAssertionName: string | undefined
  readonly startAssertionVersion: string | undefined
  readonly boundAtUtc: string
}

/** User-controlled export authorization registry (`grants.json`). */
export interface WorkspaceExportGrantRegistry {
  readonly schemaVersion: 1
  readonly grants: readonly WorkspaceExportGrant[]
}

/** Append-only audit record stored without copying rejected payloads or secrets. */
export interface TaskEvidenceAuditRecord {
  readonly schema: 'TaskEvidenceAudit.v1'
  readonly action: TaskEvidenceAuditAction
  readonly timestamp: string
  readonly evidence_id: string | null
  readonly grant_id: string | null
  readonly trial_id: string | null
  readonly workspace_scope: string | null
  readonly reason: string
}

/** Profile configuration for `@redspark/rsh-task-evidence`. Defaults to `enabled: false`. */
export interface TaskEvidenceConfig {
  /** Master switch; defaults to `false` so evidence export stays opt-in. */
  readonly enabled: boolean
  /** Override for `$RSH_HOME` when locating the user-controlled evidence store. */
  readonly rshHome?: string
  /** Override for the evidence store directory (must sit outside workspace and Git roots). */
  readonly evidenceRoot?: string
  /** Override for the user-controlled export grant registry path. */
  readonly grantsPath?: string
  /** Override for the grant revocation list path. */
  readonly revocationsPath?: string
  /** Override for the user-controlled hidden assertion directory. */
  readonly assertionsDir?: string
  /** Override for the user-controlled trusted run verification directory. */
  readonly runsDir?: string
  /** Override max metadata bytes for grant, revocation, and evidence files. */
  readonly maxMetadataBytes?: number
}

/** Inputs supplied by Headless or SDK after a turn settles, paired with pre-turn binding. */
export interface ExportAfterTaskInput {
  readonly binding: TurnEvidenceBinding
  readonly workspaceRoot: string
  readonly turnEndKind: TaskEvidenceTurnEndKind
  readonly exitCode: number
  readonly hadExecutionFailure?: boolean
  readonly nowUtc?: string
}

/** Result of attempting post-task evidence export. */
export type ExportTaskEvidenceResult =
  | { readonly status: 'disabled' }
  | { readonly status: 'unauthorized'; readonly reason: string }
  | { readonly status: 'rejected'; readonly reason: string }
  | { readonly status: 'exported'; readonly evidence: TaskEvidenceV1; readonly path: string }
