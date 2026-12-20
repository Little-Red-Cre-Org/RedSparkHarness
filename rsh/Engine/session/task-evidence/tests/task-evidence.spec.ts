import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  admitTaskEvidence,
  beginTurnEvidenceExecution,
  buildMinimalTaskEvidence,
  deleteTaskEvidence,
  exportTaskEvidence,
  findNestedSensitiveStringViolation,
  findSensitiveStringViolation,
  formatUtcSeconds,
  generateEvidenceId,
  parseStrictUtcTimestamp,
  parseTaskEvidenceConfig,
  readTaskEvidenceAuditLog,
  recordPinnedTaskObservation,
  revokeTaskEvidenceGrant,
  TaskEvidenceStoreError,
  toSafeAuditReason,
  validateRunVerificationRecord,
  validateTaskEvidenceSchema,
  type TurnEvidenceBinding,
  type TaskRunObservation,
} from '../src/index.ts'
import { NativeTaskEvidence, plugin, toTaskEvidenceTurnEndKind } from '../src/native.ts'
import { readSnapshotFiles } from '../src/snapshot.ts'

const SNAPSHOT_SHA = '581feaa62c4f55bab1ec9da7fac3b0d46821d0df'
const ORACLE_BODY = '{"catalog":"initial"}\n'
const ORACLE_SHA = createHash('sha256').update(ORACLE_BODY).digest('hex')
const CLOCK = '2026-12-16T12:00:00Z'

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeSyntheticBinding(workspaceRoot: string, startRepoSnapshot?: string): TurnEvidenceBinding {
  return {
    executionId: 'tex_0011223344556677',
    workspaceRoot,
    canonicalWorkspace: workspaceRoot,
    gitRoot: workspaceRoot,
    startRepoSnapshot,
    startRepoClean: true,
    startWorktreeDigest: undefined,
    startGrantId: undefined,
    startWorkspaceScope: undefined,
    startGrantDigest: undefined,
    startAssertionName: undefined,
    startAssertionVersion: undefined,
    boundAtUtc: CLOCK,
  }
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(dir: string, filename = 'behavior.py', content = 'AUTO_REFRESH = False\n'): string {
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: dir, stdio: 'ignore' })
  writeFileSync(join(dir, filename), content, 'utf8')
  execFileSync('git', ['add', filename], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
}

function commitGitChange(dir: string, filename: string, content: string): string {
  writeFileSync(join(dir, filename), content, 'utf8')
  execFileSync('git', ['add', filename], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'update'], { cwd: dir, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
}

function makeCleanEvidence(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'TaskEvidence.v1',
    evidence_id: 'tev_8f3c1a92b704e6d0',
    workspace_scope: 'ws_p2fixture01',
    repo_snapshot: SNAPSHOT_SHA,
    goal: 'refresh-observation-order',
    allowed_context: ['exit-code', 'turn-end-kind', 'visible-state-label'],
    redacted_result: {
      outcome: 'reproduced',
      turn_end_kind: 'aborted',
      exit_code: 130,
      visible_on: 'original-session',
      catalog_label: 'initial',
    },
    failure_class: 'refresh-observation-order',
    assertion_ref: {
      name: 'original-session-before-reselect',
      version: ORACLE_SHA,
    },
    authorization: {
      state: 'granted',
      grant_id: 'grant_p2_fixture_live',
      scope: 'export-replay',
      not_before: '2026-12-16T00:00:00Z',
      not_after: '2027-12-16T00:00:00Z',
      approver: 'local-user',
    },
    ...overrides,
  }
}

function writeGrantRegistry(
  grantsPath: string,
  workspaceRoot: string,
  repoSnapshot: string = SNAPSHOT_SHA,
  extraGrantFields: Record<string, unknown> = {},
): void {
  mkdirSync(join(grantsPath, '..'), { recursive: true })
  writeFileSync(grantsPath, JSON.stringify({
    schemaVersion: 1,
    grants: [{
      workspaceRoot,
      workspaceScope: 'ws_p2fixture01',
      repoSnapshot,
      goal: 'refresh-observation-order',
      allowedContext: ['exit-code', 'turn-end-kind', 'visible-state-label'],
      assertionRef: {
        name: 'original-session-before-reselect',
        version: ORACLE_SHA,
      },
      authorization: {
        state: 'granted',
        grant_id: 'grant_p2_fixture_live',
        scope: 'export-replay',
        not_before: '2026-12-16T00:00:00Z',
        not_after: '2027-12-16T00:00:00Z',
        approver: 'local-user',
      },
      ...extraGrantFields,
    }],
  }, null, 2))
}

function writeTrustedAssertion(assertionsDir: string, name = 'original-session-before-reselect', body = ORACLE_BODY): string {
  mkdirSync(assertionsDir, { recursive: true })
  writeFileSync(join(assertionsDir, `${name}.json`), body, 'utf8')
  return createHash('sha256').update(body).digest('hex')
}

function writeTrustedRunRecord(
  runsDir: string,
  workspaceScope: string,
  repoSnapshot: string,
  assertionVersion: string,
  overrides: Record<string, unknown> = {},
  binding?: TurnEvidenceBinding,
): void {
  mkdirSync(runsDir, { recursive: true })
  writeFileSync(join(runsDir, `${workspaceScope}.json`), JSON.stringify({
    schema: 'TaskRunVerification.v1',
    workspace_scope: workspaceScope,
    repo_snapshot: repoSnapshot,
    assertion_ref: {
      name: 'original-session-before-reselect',
      version: assertionVersion,
    },
    outcome: 'reproduced',
    failure_class: 'refresh-observation-order',
    catalog_label: 'initial',
    visible_on: 'original-session',
    ...(binding === undefined ? {} : {
      schema: 'TaskRunVerification.v2',
      execution_id: binding.executionId,
      grant_digest: binding.startGrantDigest,
    }),
    ...overrides,
  }, null, 2))
}

describe('@redspark/rsh-task-evidence', () => {
  it('defaults enabled to false and rejects unknown config fields', () => {
    const cfg = parseTaskEvidenceConfig()
    expect(cfg.enabled).toBe(false)
    expect(cfg.evidenceRoot).toContain('evidence')
    expect(cfg.assertionsDir).toContain('assertions')
    expect(cfg.runsDir).toContain('runs')
    expect(() => parseTaskEvidenceConfig({ unknownField: true })).toThrow()

    const custom = parseTaskEvidenceConfig({
      enabled: true,
      rshHome: '/tmp/custom-rsh-home',
      evidenceRoot: '/tmp/custom-evidence',
      grantsPath: '/tmp/custom-grants.json',
      revocationsPath: '/tmp/custom-revocations.json',
      assertionsDir: '/tmp/custom-assertions',
      runsDir: '/tmp/custom-runs',
      maxMetadataBytes: 8192,
    })
    expect(custom.enabled).toBe(true)
    expect(custom.assertionsDir).toBe('/tmp/custom-assertions')
    expect(custom.runsDir).toBe('/tmp/custom-runs')
    expect(custom.maxMetadataBytes).toBe(8192)
  })

  it('rejects sensitive keys/strings, unknown/missing fields, and out-of-window grants without stripping', () => {
    expect(findSensitiveStringViolation('clean-label')).toBeUndefined()
    expect(findSensitiveStringViolation('prefix sk-ant')).toBe('secret-pattern')
    expect(findSensitiveStringViolation('AKIAIOSFODNN7EXAMPLE')).toBe('secret-pattern')
    expect(findSensitiveStringViolation('Bearer tok')).toBe('secret-pattern')
    expect(findSensitiveStringViolation('ghp_12345')).toBe('secret-pattern')
    expect(findSensitiveStringViolation('session/end-seed')).toBe('session-marker')
    expect(findSensitiveStringViolation('user/message')).toBe('session-marker')
    expect(findSensitiveStringViolation('/home/alice/project')).toBe('home-path')
    expect(findSensitiveStringViolation('/Users/alice/project')).toBe('home-path')
    expect(findSensitiveStringViolation('C:\\Users\\alice\\project')).toBe('home-path')
    expect(findSensitiveStringViolation('🚀'.repeat(201))).toBe('overlong-string')
    expect(findSensitiveStringViolation('🚀'.repeat(200))).toBeUndefined()
    expect(findNestedSensitiveStringViolation(['ok', { nested: 'assistant/message' }])).toBe('session-marker')
    expect(findNestedSensitiveStringViolation({ 'sk-secret-key': 'safe-value' })).toBe('secret-pattern')
    expect(toSafeAuditReason('granted')).toBe('granted')
    expect(toSafeAuditReason('raw-untrusted-reason')).toBe('rejected')

    expect(admitTaskEvidence(makeCleanEvidence(), {
      nowUtc: CLOCK,
      pinnedRepoSnapshot: SNAPSHOT_SHA,
      pinnedWorkspaceScope: 'ws_p2fixture01',
      liveGrantId: 'grant_p2_fixture_live',
      expectedAssertionVersion: ORACLE_SHA,
      revokedGrantIds: new Set(['grant_p2_fixture_revoked']),
    })).toBeUndefined()

    expect(validateTaskEvidenceSchema('not-an-object', CLOCK)).toBe('not-object')
    expect(validateTaskEvidenceSchema({ ...makeCleanEvidence(), prompt: 'raw prompt' }, CLOCK)).toBe('unknown-field')
    expect(validateTaskEvidenceSchema({ ...makeCleanEvidence(), 'sk-ant-secret': 'x' }, CLOCK)).toBe('secret-pattern')
    const missingAuth = makeCleanEvidence()
    delete missingAuth.authorization
    expect(validateTaskEvidenceSchema(missingAuth, CLOCK)).toBe('missing-field')

    expect(validateTaskEvidenceSchema(makeCleanEvidence({ schema: 'TaskEvidence.v0' }), CLOCK)).toBe('schema')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({ evidence_id: 'bad-id' }), CLOCK)).toBe('evidence-id')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({ workspace_scope: 'bad' }), CLOCK)).toBe('workspace-scope')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({ repo_snapshot: 'deadbeef' }), CLOCK)).toBe('snapshot')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({ goal: 'other' }), CLOCK)).toBe('goal')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({ failure_class: 'other' }), CLOCK)).toBe('failure-class')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({ allowed_context: [] }), CLOCK)).toBe('allowed-context')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      redacted_result: { outcome: 'reproduced', turn_end_kind: 'aborted', exit_code: 130, visible_on: 'after-reselect', catalog_label: 'fresh' },
    }), CLOCK)).toBe('visible-on')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      redacted_result: { outcome: 'reproduced', turn_end_kind: 'aborted', exit_code: -0, visible_on: 'original-session', catalog_label: 'initial' },
    }), CLOCK)).toBe('exit-code')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      redacted_result: { outcome: 'reproduced', turn_end_kind: 'aborted', exit_code: 1.5, visible_on: 'original-session', catalog_label: 'initial' },
    }), CLOCK)).toBe('exit-code')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      redacted_result: { outcome: 'bad', turn_end_kind: 'aborted', exit_code: 130, visible_on: 'original-session', catalog_label: 'initial' },
    }), CLOCK)).toBe('outcome')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      redacted_result: { outcome: 'reproduced', turn_end_kind: 'bad', exit_code: 130, visible_on: 'original-session', catalog_label: 'initial' },
    }), CLOCK)).toBe('turn-end-kind')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      redacted_result: { outcome: 'reproduced', turn_end_kind: 'aborted', exit_code: 130, visible_on: 'original-session', catalog_label: 'bad' },
    }), CLOCK)).toBe('catalog-label')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      redacted_result: { outcome: 'reproduced' },
    }), CLOCK)).toBe('redacted-result')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      assertion_ref: { name: 'short', version: ORACLE_SHA },
    }), CLOCK)).toBe('assertion-name')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      assertion_ref: { name: 'original-session-before-reselect', version: 'not-sha' },
    }), CLOCK)).toBe('assertion-version')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      assertion_ref: { name: 'original-session-before-reselect' },
    }), CLOCK)).toBe('assertion-ref')

    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'revoked', grant_id: 'grant_p2_fixture_live', scope: 'export-replay', not_before: '2026-12-16T00:00:00Z', not_after: '2027-12-16T00:00:00Z', approver: 'local-user' },
    }), CLOCK)).toBe('auth-state')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted', grant_id: 'grant_p2_fixture_live', scope: 'promote', not_before: '2026-12-16T00:00:00Z', not_after: '2027-12-16T00:00:00Z', approver: 'local-user' },
    }), CLOCK)).toBe('auth-scope')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted', grant_id: 'grant_p2_fixture_live', scope: 'export-replay', not_before: '2026-12-16T00:00:00Z', not_after: '2027-12-16T00:00:00Z', approver: 'other' },
    }), CLOCK)).toBe('approver')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted', grant_id: 'bad', scope: 'export-replay', not_before: '2026-12-16T00:00:00Z', not_after: '2027-12-16T00:00:00Z', approver: 'local-user' },
    }), CLOCK)).toBe('grant-id')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted', grant_id: 'grant_p2_fixture_live', scope: 'export-replay', not_before: 123, not_after: '2027-12-16T00:00:00Z', approver: 'local-user' },
    }), CLOCK)).toBe('not-before')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted', grant_id: 'grant_p2_fixture_live', scope: 'export-replay', not_before: '2026-12-16T00:00:00Z', not_after: 456, approver: 'local-user' },
    }), CLOCK)).toBe('not-after')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted', grant_id: 'grant_p2_fixture_live', scope: 'export-replay', not_before: '2026-02-30T00:00:00Z', not_after: '2027-12-16T00:00:00Z', approver: 'local-user' },
    }), CLOCK)).toBe('not-before')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted', grant_id: 'grant_p2_fixture_live', scope: 'export-replay', not_before: '2026-12-16T00:00:00Z', not_after: 'bad', approver: 'local-user' },
    }), CLOCK)).toBe('not-after')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted', grant_id: 'grant_p2_fixture_live', scope: 'export-replay', not_before: '2027-01-01T00:00:00Z', not_after: '2027-12-16T00:00:00Z', approver: 'local-user' },
    }), CLOCK)).toBe('grant-window')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      authorization: { state: 'granted' },
    }), CLOCK)).toBe('authorization')

    expect(admitTaskEvidence(makeCleanEvidence(), { nowUtc: CLOCK, pinnedRepoSnapshot: '0'.repeat(40) })).toBe('unpinned-snapshot')
    expect(admitTaskEvidence(makeCleanEvidence(), { nowUtc: CLOCK, pinnedWorkspaceScope: 'ws_otherproj1' })).toBe('cross-workspace')
    expect(admitTaskEvidence(makeCleanEvidence(), { nowUtc: CLOCK, revokedGrantIds: new Set(['grant_p2_fixture_live']) })).toBe('revoked-grant')
    expect(admitTaskEvidence(makeCleanEvidence(), { nowUtc: CLOCK, liveGrantId: 'grant_other_live_01' })).toBe('unknown-grant')
    expect(admitTaskEvidence(makeCleanEvidence(), { nowUtc: CLOCK, expectedAssertionVersion: 'f'.repeat(64) })).toBe('assertion-mismatch')

    // Run verification record validation
    expect(validateRunVerificationRecord('not-obj')).toBe(false)
    expect(validateRunVerificationRecord({})).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
      unknownKey: 'rejected',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', execution_id: 'bad', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'Wrong', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'sk-secret-name-here', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'bad', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: 'bad',
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: 'bad',
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'bad', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: 'bad' },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'bad', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'bad', catalog_label: 'absent', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'bad', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'bad',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'reproduced', failure_class: 'none', catalog_label: 'initial', visible_on: 'original-session',
    })).toBe(false)
    expect(validateRunVerificationRecord({
      schema: 'TaskRunVerification.v1', workspace_scope: 'ws_p2fixture01', repo_snapshot: SNAPSHOT_SHA,
      assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      outcome: 'reproduced', failure_class: 'refresh-observation-order', catalog_label: 'initial', visible_on: 'original-session',
    })).toBe(true)

    expect(parseStrictUtcTimestamp('2026-12-16T12:00:00Z')).toBeTypeOf('number')
    expect(parseStrictUtcTimestamp('2026-13-01T00:00:00Z')).toBeUndefined()
    expect(parseStrictUtcTimestamp('2026-02-30T12:00:00Z')).toBeUndefined()
    expect(formatUtcSeconds()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    expect(formatUtcSeconds(new Date('2026-12-16T12:00:00.123Z'))).toBe('2026-12-16T12:00:00Z')
    expect(generateEvidenceId()).toMatch(/^tev_[a-f0-9]{16}$/)

    const built = buildMinimalTaskEvidence({
      workspaceScope: 'ws_p2fixture01',
      repoSnapshot: SNAPSHOT_SHA,
      goal: 'refresh-observation-order',
      allowedContext: ['exit-code', 'exit-code', 'turn-end-kind'],
      outcome: 'reproduced',
      turnEndKind: 'aborted',
      exitCode: 130,
      visibleOn: 'original-session',
      catalogLabel: 'initial',
      failureClass: 'refresh-observation-order',
      assertionRef: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      authorization: {
        state: 'granted',
        grant_id: 'grant_p2_fixture_live',
        scope: 'export-replay',
        not_before: '2026-12-16T00:00:00Z',
        not_after: '2027-12-16T00:00:00Z',
        approver: 'local-user',
      },
    })
    expect(built.allowed_context).toEqual(['exit-code', 'turn-end-kind'])
    expect(admitTaskEvidence(built, { nowUtc: CLOCK })).toBeUndefined()
  })

  it('independently verifies snapshots, assertions, and run records without mislabeling clean success or drift', async () => {
    const root = makeTempDir('task-evidence-store-')
    const rshHome = join(root, 'rsh-home')
    const workspace = join(root, 'workspace')
    const snapshotA = initGitRepo(workspace)

    const disabledCfg = parseTaskEvidenceConfig({ enabled: false, rshHome })
    expect(await exportTaskEvidence(disabledCfg, {
      binding: makeSyntheticBinding(workspace, snapshotA),
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).toEqual({ status: 'disabled' })

    const cfg = parseTaskEvidenceConfig({ enabled: true, rshHome })
    expect(readTaskEvidenceAuditLog(cfg)).toEqual([])
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'missing-grant-store' })

    writeGrantRegistry(cfg.grantsPath, join(root, 'missing-workspace-path'), snapshotA)
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'workspace-ungranted' })

    mkdirSync(join(root, 'other-workspace'), { recursive: true })
    writeGrantRegistry(cfg.grantsPath, join(root, 'other-workspace'), snapshotA)
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'workspace-ungranted' })

    // Missing assertion & missing run record refuse export
    writeGrantRegistry(cfg.grantsPath, workspace, snapshotA)
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-assertion' })

    writeTrustedAssertion(cfg.assertionsDir)
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-run-record' })

    // Missing execution_id in run record -> rejected (unmatched-run-execution), never borrows anonymous records
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA)
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unmatched-run-execution' })

    const unproven = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, { execution_id: unproven.executionId })
    expect(await exportTaskEvidence(cfg, {
      binding: unproven, workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unverified-observation-content' })

    const wrongGrant = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, { grant_digest: 'f'.repeat(64) }, wrongGrant)
    expect(await exportTaskEvidence(cfg, {
      binding: wrongGrant, workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unverified-observation-content' })

    // Contradictory reproduced claim on clean success -> rejected & unconsumed; Turn 2 without fresh record CANNOT borrow Turn 1
    const contraBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, {
      execution_id: contraBinding.executionId,
    })
    expect(await exportTaskEvidence(cfg, {
      binding: contraBinding,
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, hadExecutionFailure: false, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'contradictory-success-outcome' })
    expect(existsSync(join(cfg.runsDir, 'ws_p2fixture01.json'))).toBe(true)
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unmatched-run-execution' })

    // Ordinary success with verified clean run record matching current execution_id exports not-reproduced / none
    const cleanSuccessBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, {
      outcome: 'not-reproduced',
      failure_class: 'none',
      catalog_label: 'absent',
    }, cleanSuccessBinding)
    const exportedSuccess = await exportTaskEvidence(cfg, {
      binding: cleanSuccessBinding,
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, hadExecutionFailure: false, nowUtc: CLOCK,
    })
    expect(exportedSuccess).toMatchObject({
      status: 'exported',
      evidence: {
        failure_class: 'none',
        repo_snapshot: snapshotA,
        redacted_result: { outcome: 'not-reproduced', catalog_label: 'absent', exit_code: 0, turn_end_kind: 'completed' },
      },
    })

    // Real synthetic failure with matching per-execution run record (`runs/<execution_id>.json`) exports cleanly
    const perExecBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    await recordPinnedTaskObservation(cfg, {
      executionId: perExecBinding.executionId,
      workspaceRoot: workspace,
      candidatePaths: ['behavior.py'],
      nowUtc: CLOCK,
      observe([file], assertion) {
        expect(file?.toString()).toBe('AUTO_REFRESH = False\n')
        expect(assertion).toEqual({ catalog: 'initial' })
        return { outcome: 'reproduced', failure_class: 'refresh-observation-order', catalog_label: 'initial', visible_on: 'original-session' }
      },
    })
    const exportedPerExec = await exportTaskEvidence(cfg, {
      binding: perExecBinding,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })
    expect(exportedPerExec.status).toBe('exported')

    // Real synthetic failure with matching execution_id + snapshot A + assertion A exports and consumes run record
    const turnBinding1 = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, {}, turnBinding1)
    const exportedFailure = await exportTaskEvidence(cfg, {
      binding: turnBinding1,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })
    expect(exportedFailure.status).toBe('exported')
    if (exportedFailure.status !== 'exported') throw new Error('expected exportedFailure')
    expect(existsSync(exportedFailure.path)).toBe(true)
    expect(exportedFailure.evidence.redacted_result).toEqual({
      outcome: 'reproduced',
      turn_end_kind: 'aborted',
      exit_code: 130,
      visible_on: 'original-session',
      catalog_label: 'initial',
    })

    // Reusing already-consumed executionId is rejected cleanly with duplicate-execution
    expect(await exportTaskEvidence(cfg, {
      binding: turnBinding1,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'duplicate-execution' })

    // Consecutive Turn 2 without a new run record MUST NOT borrow Turn 1's consumed record
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-run-record' })

    // Run record explicitly tagged for a different execution_id -> unmatched-run-execution
    const wrongExecBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, {
      execution_id: 'tex_ffffffffffffffff',
    })
    expect(await exportTaskEvidence(cfg, {
      binding: wrongExecBinding,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unmatched-run-execution' })

    // Mid-turn dirty tracked file (HEAD unchanged) -> snapshot-drifted-during-turn
    const midDirtyBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeFileSync(join(workspace, 'behavior.py'), 'AUTO_REFRESH = True  # dirty\n', 'utf8')
    expect(await exportTaskEvidence(cfg, {
      binding: midDirtyBinding,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'snapshot-drifted-during-turn' })

    // Dirty at start (tracked edit or staged index while HEAD unchanged) -> dirty-worktree
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'dirty-worktree' })
    execFileSync('git', ['add', 'behavior.py'], { cwd: workspace, stdio: 'ignore' })
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'dirty-worktree' })
    execFileSync('git', ['reset', '--hard', snapshotA], { cwd: workspace, stdio: 'ignore' })

    // Mid-turn snapshot drift (bind A, commit B during turn, grant updated to B) -> snapshot-drifted-during-turn
    const midTurnDriftBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    const snapshotB = commitGitChange(workspace, 'behavior.py', 'AUTO_REFRESH = True\n')
    expect(snapshotB).not.toBe(snapshotA)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, {
      execution_id: midTurnDriftBinding.executionId,
    })
    expect(await exportTaskEvidence(cfg, {
      binding: midTurnDriftBinding,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'snapshot-drifted-during-turn' })

    // Snapshot drift after bind at B when grant still pins A -> unpinned-snapshot
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unpinned-snapshot' })

    // Advance grant to B while run record still reports A -> rejected
    writeGrantRegistry(cfg.grantsPath, workspace, snapshotB)
    const bVsABinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, { execution_id: bVsABinding.executionId })
    expect(await exportTaskEvidence(cfg, {
      binding: bVsABinding,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unpinned-snapshot' })

    // Drifted run record scope or assertion version -> rejected
    const crossWsBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotB, ORACLE_SHA, {
      execution_id: crossWsBinding.executionId,
      workspace_scope: 'ws_other0001',
    })
    expect(await exportTaskEvidence(cfg, {
      binding: crossWsBinding,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'cross-workspace' })

    const badRunAssertionBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotB, 'f'.repeat(64), {
      execution_id: badRunAssertionBinding.executionId,
    })
    expect(await exportTaskEvidence(cfg, {
      binding: badRunAssertionBinding,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'assertion-mismatch' })

    // Drifted trusted assertion file hash -> rejected
    writeTrustedAssertion(cfg.assertionsDir, 'original-session-before-reselect', '{"catalog":"drifted"}\n')
    expect(await exportTaskEvidence(cfg, {
      binding: beginTurnEvidenceExecution(cfg, workspace, CLOCK),
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'assertion-mismatch' })

    // Mid-turn grant_id, workspaceScope, assertion, and grant-field drift -> rejected cleanly
    writeTrustedAssertion(cfg.assertionsDir)
    const preGrantSwap = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotB, ORACLE_SHA, { execution_id: preGrantSwap.executionId })
    writeGrantRegistry(cfg.grantsPath, workspace, snapshotB, {
      authorization: {
        state: 'granted', grant_id: 'grant_p2_swapped_mid', scope: 'export-replay',
        not_before: '2026-12-16T00:00:00Z', not_after: '2027-12-16T00:00:00Z', approver: 'local-user',
      },
    })
    expect(await exportTaskEvidence(cfg, {
      binding: preGrantSwap, workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unknown-grant' })

    writeGrantRegistry(cfg.grantsPath, workspace, snapshotB)
    const preScopeSwap = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeGrantRegistry(cfg.grantsPath, workspace, snapshotB, { workspaceScope: 'ws_p2swapped1' })
    expect(await exportTaskEvidence(cfg, {
      binding: preScopeSwap, workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'cross-workspace' })

    writeGrantRegistry(cfg.grantsPath, workspace, snapshotB)
    const preAssertionSwap = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedAssertion(cfg.assertionsDir, 'original-session-before-reselect', '{"catalog":"drifted-mid"}\n')
    expect(await exportTaskEvidence(cfg, {
      binding: preAssertionSwap, workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'assertion-mismatch' })

    writeTrustedAssertion(cfg.assertionsDir)
    const preGoalSwap = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeGrantRegistry(cfg.grantsPath, workspace, snapshotB, { allowedContext: ['exit-code'] })
    expect(await exportTaskEvidence(cfg, {
      binding: preGoalSwap, workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unknown-grant' })

    // Restore matching assertion and run record, then revoke and delete cleanly
    writeGrantRegistry(cfg.grantsPath, workspace, snapshotB)
    const revokeBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotB, ORACLE_SHA, { execution_id: revokeBinding.executionId })
    await revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'user-revoked', CLOCK)
    await revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'user-revoked', CLOCK)
    expect(await exportTaskEvidence(cfg, {
      binding: revokeBinding,
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'revoked-grant' })

    expect(await deleteTaskEvidence(cfg, exportedFailure.evidence.evidence_id, CLOCK)).toBe(true)
    expect(existsSync(exportedFailure.path)).toBe(false)
    expect(await deleteTaskEvidence(cfg, exportedFailure.evidence.evidence_id, CLOCK)).toBe(false)

    const audit = readTaskEvidenceAuditLog(cfg)
    expect(audit.some(entry => entry.action === 'delete' && entry.evidence_id === exportedFailure.evidence.evidence_id)).toBe(true)
    expect(audit.some(entry => entry.action === 'revoke' && entry.reason === 'revoked')).toBe(true)
  })

  it('observes committed objects and refuses stale execution, workspace, or grant bindings', async () => {
    const root = makeTempDir('task-evidence-observer-')
    const workspace = join(root, 'workspace')
    const cfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(root, 'trusted') })
    const snapshot = initGitRepo(workspace)
    mkdirSync(join(workspace, 'nested'))
    symlinkSync('behavior.py', join(workspace, 'behavior-link'))
    execFileSync('git', ['add', 'behavior-link'], { cwd: workspace, stdio: 'ignore' })
    const pinned = commitGitChange(workspace, 'nested/behavior.py', 'pinned bytes\n')
    execFileSync('git', ['replace', pinned, snapshot], { cwd: workspace, stdio: 'ignore' })
    writeGrantRegistry(cfg.grantsPath, workspace, pinned)
    writeTrustedAssertion(cfg.assertionsDir)
    const binding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    const verified: TaskRunObservation = {
      outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session',
    }
    const evaluate = vi.fn(() => verified)
    const input = {
      workspaceRoot: workspace,
      executionId: binding.executionId,
      candidatePaths: ['nested/behavior.py'] as const,
      observe: evaluate,
      nowUtc: CLOCK,
    }
    await expect(recordPinnedTaskObservation(cfg, { ...input, executionId: 'wrong' })).rejects.toThrow()
    await expect(recordPinnedTaskObservation(cfg, { ...input, executionId: 'tex_0000000000000000' })).rejects.toThrow()
    await expect(recordPinnedTaskObservation(cfg, { ...input, nowUtc: '2030-01-01T00:00:00Z' })).rejects.toThrow()
    rmSync(cfg.grantsPath)
    await expect(recordPinnedTaskObservation(cfg, input)).rejects.toThrow()
    writeGrantRegistry(cfg.grantsPath, workspace, pinned, { workspaceScope: 'wrong' })
    await expect(recordPinnedTaskObservation(cfg, input)).rejects.toThrow()
    writeGrantRegistry(cfg.grantsPath, workspace, pinned)
    writeTrustedAssertion(cfg.assertionsDir, 'original-session-before-reselect', '{}')
    await expect(recordPinnedTaskObservation(cfg, input)).rejects.toThrow()
    writeTrustedAssertion(cfg.assertionsDir)
    await expect(recordPinnedTaskObservation(cfg, { ...input, candidatePaths: ['behavior-link'] })).rejects.toThrow()
    await expect(recordPinnedTaskObservation(cfg, { ...input, candidatePaths: ['nested/../behavior.py'] })).rejects.toThrow()
    await expect(recordPinnedTaskObservation(cfg, { ...input, candidatePaths: ['untracked.py'] })).rejects.toThrow()
    expect(evaluate).not.toHaveBeenCalled()

    const other = join(root, 'other')
    mkdirSync(other)
    writeGrantRegistry(cfg.grantsPath, other, pinned)
    await expect(recordPinnedTaskObservation(cfg, { ...input, workspaceRoot: other })).rejects.toThrow()
    expect(evaluate).not.toHaveBeenCalled()
    writeGrantRegistry(cfg.grantsPath, workspace, pinned)
    await expect(recordPinnedTaskObservation(cfg, { ...input, observe: () => ({ ...verified, outcome: 'reproduced' }) }))
      .rejects.toThrow()
    const path = await recordPinnedTaskObservation(cfg, input)
    expect(evaluate).toHaveBeenCalledWith([Buffer.from('pinned bytes\n')], { catalog: 'initial' })
    const record = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(validateRunVerificationRecord({ ...record, grant_digest: 'wrong' })).toBe(false)
    expect(validateRunVerificationRecord({ ...record, execution_id: undefined })).toBe(false)
    await expect(recordPinnedTaskObservation(cfg, input)).rejects.toThrow()
    expect(existsSync(path)).toBe(true)

    const later = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    await expect(recordPinnedTaskObservation(cfg, {
      ...input,
      executionId: later.executionId,
      async observe() {
        await revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'during-observation', CLOCK)
        return verified
      },
    })).rejects.toThrow()
    expect(existsSync(join(cfg.runsDir, `${later.executionId}.json`))).toBe(false)
  })

  it('observes the exact bytes of an authorized 1,200,000-byte text file and exports its redacted result', async () => {
    const root = makeTempDir('task-evidence-large-blob-')
    const workspace = join(root, 'workspace')
    const config = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(root, 'trusted') })
    const content = 'éx\n'.repeat(300_000)
    const snapshot = initGitRepo(workspace, 'candidate.txt', content)
    writeGrantRegistry(config.grantsPath, workspace, snapshot)
    writeTrustedAssertion(config.assertionsDir)
    const binding = beginTurnEvidenceExecution(config, workspace, CLOCK)
    const observe = vi.fn(([file]: readonly Buffer[], assertion: Readonly<Record<string, unknown>>): TaskRunObservation => {
      expect(file?.equals(Buffer.from(content))).toBe(true)
      expect(assertion).toEqual({ catalog: 'initial' })
      return { outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session' }
    })

    const record = await recordPinnedTaskObservation(config, {
      workspaceRoot: workspace, executionId: binding.executionId, candidatePaths: ['candidate.txt'], observe, nowUtc: CLOCK,
    })
    expect(observe).toHaveBeenCalledTimes(1)
    const exported = await exportTaskEvidence(config, {
      binding, workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, hadExecutionFailure: false, nowUtc: CLOCK,
    })
    expect(exported).toMatchObject({ status: 'exported', evidence: { repo_snapshot: snapshot } })
    if (exported.status !== 'exported') throw new Error('expected large-file evidence')
    expect(readFileSync(exported.path, 'utf8')).not.toContain('candidate.txt')
    expect(readFileSync(exported.path, 'utf8')).not.toContain('éx')
    expect(existsSync(record)).toBe(false)
  })

  it('admits a blob at the byte limit and refuses a one-byte-larger selection before observation or export', async () => {
    const root = makeTempDir('task-evidence-blob-limit-')
    const workspace = join(root, 'workspace')
    const config = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(root, 'trusted') })
    const exact = 'éx\n'.repeat(524_288)
    initGitRepo(workspace, 'exact.txt', exact)
    const snapshot = commitGitChange(workspace, 'oversized.txt', `${exact}x`)
    writeGrantRegistry(config.grantsPath, workspace, snapshot)
    writeTrustedAssertion(config.assertionsDir)
    const firstBinding = beginTurnEvidenceExecution(config, workspace, CLOCK)
    const observe = vi.fn(([file]: readonly Buffer[]): TaskRunObservation => {
      expect(file?.equals(Buffer.from(exact))).toBe(true)
      return { outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'absent', visible_on: 'original-session' }
    })
    const input = { workspaceRoot: workspace, observe, nowUtc: CLOCK }
    await recordPinnedTaskObservation(config, {
      ...input, executionId: firstBinding.executionId, candidatePaths: ['exact.txt'],
    })
    expect(observe).toHaveBeenCalledTimes(1)

    const binding = beginTurnEvidenceExecution(config, workspace, CLOCK)
    await expect(recordPinnedTaskObservation(config, {
      ...input, executionId: binding.executionId, candidatePaths: ['exact.txt', 'oversized.txt'],
    })).rejects.toStrictEqual(new Error('Observation Git blob exceeds 2097152 bytes'))
    expect(observe).toHaveBeenCalledTimes(1)
    expect(existsSync(join(config.runsDir, `${binding.executionId}.json`))).toBe(false)
    expect(await exportTaskEvidence(config, {
      binding, workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, hadExecutionFailure: false, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-run-record' })
    expect(existsSync(join(config.evidenceRoot, 'samples'))).toBe(false)
    expect(readTaskEvidenceAuditLog(config).some(entry => entry.action === 'export')).toBe(false)
  })

  it('refuses corrupt snapshot objects before observing their bytes', () => {
    const workspace = makeTempDir('task-evidence-objects-')
    const snapshot = initGitRepo(workspace)
    const git = (args: string[], input?: string) => execFileSync('git', args, {
      cwd: workspace, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'],
    }).trim()
    const writeObject = (type: string, body: string) => git(['hash-object', '-w', '--stdin', '--literally', '-t', type], body)
    expect(() => readSnapshotFiles(workspace, 'not-a-commit', ['behavior.py'])).toThrow('Invalid observation object ID')
    const invalidCommit = writeObject('commit', 'untethered commit\n')
    expect(() => readSnapshotFiles(workspace, invalidCommit, ['behavior.py'])).toThrow('does not name a tree')
    const oversizedCommit = writeObject('commit', 'a'.repeat(1_048_577))
    expect(() => readSnapshotFiles(workspace, oversizedCommit, ['behavior.py'])).toThrow('Observation Git commit exceeds 1048576 bytes')
    const invalidTree = writeObject('tree', 'invalid entry')
    const commitWithInvalidTree = writeObject('commit', `tree ${invalidTree}\n`)
    expect(() => readSnapshotFiles(workspace, commitWithInvalidTree, ['behavior.py'])).toThrow('not a regular file')

    const blob = git(['rev-parse', 'HEAD:behavior.py'])
    const replacement = writeObject('blob', 'different file bytes\n')
    const objectPath = (oid: string) => join(workspace, '.git', 'objects', oid.slice(0, 2), oid.slice(2))
    rmSync(objectPath(blob))
    expect(() => readSnapshotFiles(workspace, snapshot, ['behavior.py'])).toThrow('Observation Git object could not be read')
    writeFileSync(objectPath(blob), readFileSync(objectPath(replacement)))
    expect(() => readSnapshotFiles(workspace, snapshot, ['behavior.py'])).toThrow('does not match its Git ID')
  })

  it('guarantees audit and sample visibility consistency across audit I/O failures, retries, and existing samples', async () => {
    const root = makeTempDir('task-evidence-atomicity-')
    const rshHome = join(root, 'rsh-home')
    const workspace = join(root, 'workspace')
    const sha = initGitRepo(workspace)
    const cfg = parseTaskEvidenceConfig({ enabled: true, rshHome })
    writeGrantRegistry(cfg.grantsPath, workspace, sha)
    writeTrustedAssertion(cfg.assertionsDir)
    const firstBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', sha, ORACLE_SHA, {}, firstBinding)

    // 1. Happy path creates initial sample + export audit
    const first = await exportTaskEvidence(cfg, {
      binding: firstBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })
    expect(first.status).toBe('exported')
    if (first.status !== 'exported') throw new Error('expected first export')
    const samplesDir = join(cfg.evidenceRoot, 'samples')
    expect(readdirSync(samplesDir)).toEqual([`${first.evidence.evidence_id}.json`])

    const auditPath = join(cfg.evidenceRoot, 'audit.jsonl')

    // Initial-create (!hadBefore) fsync failure and commit failure both unlink uncommitted audit.jsonl cleanly
    const freshSyncRoot = makeTempDir('te-fresh-fsync-')
    const freshCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(freshSyncRoot, 'ev') })
    const fsyncSpyFresh = vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
      throw new Error('simulated EIO on initial audit create')
    })
    await expect(revokeTaskEvidenceGrant(freshCfg, 'grant_p2_fixture_live', 'fresh-sync-fail', CLOCK))
      .rejects.toThrow('simulated EIO on initial audit create')
    fsyncSpyFresh.mockRestore()
    expect(existsSync(join(freshCfg.evidenceRoot, 'audit.jsonl'))).toBe(false)
    expect(existsSync(freshCfg.revocationsPath)).toBe(false)

    writeGrantRegistry(freshCfg.grantsPath, workspace, sha)
    writeTrustedAssertion(freshCfg.assertionsDir)
    const freshCommitBinding = beginTurnEvidenceExecution(freshCfg, workspace, CLOCK)
    writeTrustedRunRecord(freshCfg.runsDir, 'ws_p2fixture01', sha, ORACLE_SHA, {}, freshCommitBinding)
    const renameSpyFresh = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('simulated renameSync failure on initial audit create')
    })
    await expect(exportTaskEvidence(freshCfg, {
      binding: freshCommitBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toThrow('simulated renameSync failure on initial audit create')
    renameSpyFresh.mockRestore()
    expect(existsSync(join(freshCfg.evidenceRoot, 'audit.jsonl'))).toBe(false)

    // Post-close onSyncedCommit failure when hadBefore=true truncates via fs.truncateSync
    const beforeCommitErrSize = readFileSync(auditPath, 'utf8').length
    const commitErrBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', sha, ORACLE_SHA, {}, commitErrBinding)
    const renameSpyFail = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('simulated renameSync failure after audit close')
    })
    await expect(exportTaskEvidence(cfg, {
      binding: commitErrBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toThrow('simulated renameSync failure after audit close')
    renameSpyFail.mockRestore()
    expect(readFileSync(auditPath, 'utf8').length).toBe(beforeCommitErrSize)
    expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toEqual([`${first.evidence.evidence_id}.json`])

    // Post-write run-record consumption I/O failure AFTER audit write+fsync AND sample visibility renameSync:
    // MUST roll back audit line, UNLINK visible samplePath, keep run record unconsumed, preserve prior data,
    // allow clean single retry, and reject duplicate re-export with duplicate-execution.
    const realRenameSync = fs.renameSync.bind(fs)
    const consumeFailBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    const consumeRunPath = join(cfg.runsDir, 'ws_p2fixture01.json')
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', sha, ORACLE_SHA, {}, consumeFailBinding)
    const preConsumeFailAudit = readFileSync(auditPath, 'utf8')
    const preConsumeFailRecord = readFileSync(consumeRunPath, 'utf8')
    const renameSpyConsumeFail = vi.spyOn(fs, 'renameSync').mockImplementation((src, dst) => {
      if (src === consumeRunPath) {
        expect(readdirSync(samplesDir)).toHaveLength(2)
        expect(readFileSync(auditPath, 'utf8').startsWith(preConsumeFailAudit)).toBe(true)
        expect(readFileSync(auditPath, 'utf8')).not.toBe(preConsumeFailAudit)
        throw new Error('simulated EIO while consuming run verification record')
      }
      realRenameSync(src, dst)
    })
    await expect(exportTaskEvidence(cfg, {
      binding: consumeFailBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toThrow('simulated EIO while consuming run verification record')
    renameSpyConsumeFail.mockRestore()
    expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toEqual([`${first.evidence.evidence_id}.json`])
    expect(readFileSync(auditPath, 'utf8')).toBe(preConsumeFailAudit)
    expect(readFileSync(consumeRunPath, 'utf8')).toBe(preConsumeFailRecord)
    expect(existsSync(join(cfg.runsDir, '.consumed', `${consumeFailBinding.executionId}.json`))).toBe(false)

    // Retry the exact consumeFailBinding -> succeeds ONCE; immediate repeat -> duplicate-execution
    const retriedConsume = await exportTaskEvidence(cfg, {
      binding: consumeFailBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })
    expect(retriedConsume.status).toBe('exported')
    if (retriedConsume.status !== 'exported') throw new Error('expected retriedConsume')
    expect(existsSync(consumeRunPath)).toBe(false)
    expect(readFileSync(join(cfg.runsDir, '.consumed', `${consumeFailBinding.executionId}.json`), 'utf8')).toBe(preConsumeFailRecord)
    expect(await exportTaskEvidence(cfg, {
      binding: consumeFailBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'duplicate-execution' })

    // 2. Post-write fsync failure across export, delete, AND revoke -> rolls back uncommitted audit & state, leaves zero false success
    const realFsyncSync = fs.fsyncSync.bind(fs)
    const preSyncFailureSize = readFileSync(auditPath, 'utf8').length

    const fsyncSpyExport = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw new Error('simulated EIO during audit fsync (export)')
    })
    const syncFailBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', sha, ORACLE_SHA, {}, syncFailBinding)
    await expect(exportTaskEvidence(cfg, {
      binding: syncFailBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toThrow('simulated EIO during audit fsync (export)')
    fsyncSpyExport.mockRestore()
    expect(readdirSync(samplesDir).filter(name => !name.startsWith('.')).sort()).toEqual([
      `${first.evidence.evidence_id}.json`,
      `${retriedConsume.evidence.evidence_id}.json`,
    ].sort())
    expect(existsSync(join(cfg.runsDir, '.consumed', `${syncFailBinding.executionId}.json`))).toBe(false)
    expect(readFileSync(auditPath, 'utf8').length).toBe(preSyncFailureSize)

    // Delete post-write fsync failure -> restores sample & truncates uncommitted audit line
    const fsyncSpyDelete = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw new Error('simulated EIO during audit fsync (delete)')
    })
    await expect(deleteTaskEvidence(cfg, first.evidence.evidence_id, CLOCK)).rejects.toThrow('simulated EIO during audit fsync (delete)')
    fsyncSpyDelete.mockRestore()
    expect(existsSync(first.path)).toBe(true)
    expect(readFileSync(auditPath, 'utf8').length).toBe(preSyncFailureSize)

    // Revoke post-write fsync failure -> restores revocations.json (both absent and prior) & truncates uncommitted audit line
    const fsyncSpyRevoke = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw new Error('simulated EIO during audit fsync (revoke)')
    })
    await expect(revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'sync-fail', CLOCK))
      .rejects.toThrow('simulated EIO during audit fsync (revoke)')
    fsyncSpyRevoke.mockRestore()
    expect(existsSync(cfg.revocationsPath)).toBe(false)
    expect(readFileSync(auditPath, 'utf8').length).toBe(preSyncFailureSize)

    // Read-only (0o400) audit.jsonl control -> fails across export, delete, revoke without false visibility
    chmodSync(auditPath, 0o400)
    const roBinding = beginTurnEvidenceExecution(cfg, workspace, CLOCK)
    await expect(exportTaskEvidence(cfg, {
      binding: roBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toThrow()
    expect(readdirSync(samplesDir).sort()).toEqual([
      `${first.evidence.evidence_id}.json`,
      `${retriedConsume.evidence.evidence_id}.json`,
    ].sort())

    await expect(deleteTaskEvidence(cfg, first.evidence.evidence_id, CLOCK)).rejects.toThrow()
    expect(existsSync(first.path)).toBe(true)
    await expect(revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'temporary-fail', CLOCK)).rejects.toThrow()
    expect(existsSync(cfg.revocationsPath)).toBe(false)

    // Cover revoke rollback when previous revocations.json existed (both 0o400 and fsync fail)
    chmodSync(auditPath, 0o600)
    await revokeTaskEvidenceGrant(cfg, 'grant_p2_other_0001', 'seed-rev', CLOCK)
    chmodSync(auditPath, 0o400)
    await expect(revokeTaskEvidenceGrant(cfg, 'grant_p2_other_0002', 'rollback-rev', CLOCK)).rejects.toThrow()
    expect(readFileSync(cfg.revocationsPath, 'utf8')).not.toContain('grant_p2_other_0002')
    chmodSync(auditPath, 0o600)
    const beforeRevSyncErr = readFileSync(auditPath, 'utf8').length
    const fsyncSpyRevExisting = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw new Error('simulated EIO with existing revocations')
    })
    await expect(revokeTaskEvidenceGrant(cfg, 'grant_p2_other_0002', 'rollback-rev', CLOCK))
      .rejects.toThrow('simulated EIO with existing revocations')
    fsyncSpyRevExisting.mockRestore()
    expect(readFileSync(cfg.revocationsPath, 'utf8')).toContain('grant_p2_other_0001')
    expect(readFileSync(cfg.revocationsPath, 'utf8')).not.toContain('grant_p2_other_0002')
    expect(readFileSync(auditPath, 'utf8').length).toBe(beforeRevSyncErr)

    // Concurrent writer appends cleanly after failed export; retry with same binding -> duplicate-execution once committed
    const retriedAfterSyncFail = await exportTaskEvidence(cfg, {
      binding: syncFailBinding,
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })
    expect(retriedAfterSyncFail.status).toBe('exported')
    if (retriedAfterSyncFail.status !== 'exported') throw new Error('expected retried export')
    const [concurrentSecond] = await Promise.all([
      exportTaskEvidence(cfg, {
        binding: syncFailBinding,
        workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
      }),
      revokeTaskEvidenceGrant(cfg, 'grant_p2_other_0003', 'concurrent-rev', CLOCK),
    ])
    expect(concurrentSecond).toEqual({ status: 'rejected', reason: 'duplicate-execution' })
    const finalSamples = readdirSync(samplesDir).filter(name => !name.startsWith('.')).sort()
    expect(finalSamples).toEqual([
      `${first.evidence.evidence_id}.json`,
      `${retriedConsume.evidence.evidence_id}.json`,
      `${retriedAfterSyncFail.evidence.evidence_id}.json`,
    ].sort())
    const allAudit = readTaskEvidenceAuditLog(cfg)
    const exportEntries = allAudit.filter(entry => entry.action === 'export')
    expect(exportEntries.map(entry => entry.evidence_id)).toEqual([
      first.evidence.evidence_id,
      retriedConsume.evidence.evidence_id,
      retriedAfterSyncFail.evidence.evidence_id,
    ])
    expect(allAudit.some(entry => entry.action === 'revoke' && entry.grant_id === 'grant_p2_other_0003')).toBe(true)
    expect(realFsyncSync).toBeTypeOf('function')
  })

  it('rejects symlinks, embedded paths, poisoned metadata, missing snapshots, and keeps audit/errors sanitized', async () => {
    const root = makeTempDir('task-evidence-sec-')
    const repo = join(root, 'repo')
    const repoSha = initGitRepo(repo)
    const subWorkspace = join(repo, 'packages', 'app')
    mkdirSync(subWorkspace, { recursive: true })

    // Embedded inside enclosing Git root -> refused
    const inRepoCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(repo, '.rsi', 'evidence') })
    expect(() => beginTurnEvidenceExecution(inRepoCfg, subWorkspace, CLOCK)).toThrow(TaskEvidenceStoreError)
    await expect(exportTaskEvidence(inRepoCfg, {
      binding: makeSyntheticBinding(subWorkspace, repoSha),
      workspaceRoot: subWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toThrow(TaskEvidenceStoreError)

    // Symlink in evidenceRoot -> refused
    const outside = join(root, 'outside')
    mkdirSync(outside, { recursive: true })
    const realEvidenceDir = join(outside, 'real-evidence')
    mkdirSync(realEvidenceDir, { recursive: true })
    const symlinkEvidenceDir = join(outside, 'link-evidence')
    symlinkSync(realEvidenceDir, symlinkEvidenceDir)
    const symCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: symlinkEvidenceDir })
    expect(() => beginTurnEvidenceExecution(symCfg, subWorkspace, CLOCK)).toThrow(TaskEvidenceStoreError)
    await expect(exportTaskEvidence(symCfg, {
      binding: makeSyntheticBinding(subWorkspace, repoSha),
      workspaceRoot: subWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })

    // Missing Git repository in non-git workspace -> missing-snapshot (no fallback to grant.repoSnapshot)
    const nonGitWs = join(outside, 'non-git-ws')
    mkdirSync(nonGitWs, { recursive: true })
    const cleanCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(outside, 'clean-evidence') })
    writeGrantRegistry(cleanCfg.grantsPath, nonGitWs, repoSha)
    expect(await exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, nonGitWs, CLOCK),
      workspaceRoot: nonGitWs, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-snapshot' })

    // Detached/toplevel mismatch when GIT_DIR or missing HEAD
    const emptyGit = join(outside, 'empty-git')
    mkdirSync(emptyGit, { recursive: true })
    execFileSync('git', ['init'], { cwd: emptyGit, stdio: 'ignore' })
    writeGrantRegistry(cleanCfg.grantsPath, emptyGit, repoSha)
    expect(await exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, emptyGit, CLOCK),
      workspaceRoot: emptyGit, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-snapshot' })

    // Git --show-toplevel mismatch when nested folder has its own fake .git directory
    const outerGit = join(outside, 'outer-git')
    const outerSha = initGitRepo(outerGit)
    const nestedDir = join(outerGit, 'nested')
    mkdirSync(join(nestedDir, '.git'), { recursive: true })
    writeGrantRegistry(cleanCfg.grantsPath, nestedDir, outerSha)
    expect(await exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, nestedDir, CLOCK),
      workspaceRoot: nestedDir, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-snapshot' })

    // Invalid binding executionId or changed workspace across turn -> refused loudly
    await expect(exportTaskEvidence(cleanCfg, {
      binding: { ...makeSyntheticBinding(subWorkspace, repoSha), executionId: 'bad-id' },
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'UNTRUSTED_EVIDENCE_PATH' })
    await expect(exportTaskEvidence(cleanCfg, {
      binding: { ...beginTurnEvidenceExecution(cleanCfg, subWorkspace, CLOCK), canonicalWorkspace: outerGit },
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'UNTRUSTED_EVIDENCE_PATH' })

    // Sensitive string inside grant -> rejected and NEVER copied into audit.jsonl
    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha, {
      assertionRef: { name: 'sk-ant-api03-leak-test', version: ORACLE_SHA },
    })
    expect(await exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, subWorkspace, CLOCK),
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'secret-pattern' })
    const rawAudit = readFileSync(join(cleanCfg.evidenceRoot, 'audit.jsonl'), 'utf8')
    expect(rawAudit).not.toContain('sk-ant')
    expect(rawAudit).toContain('"action":"reject"')

    // Invalid assertion name, non-JSON assertion, invalid run record formats
    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha, {
      assertionRef: { name: 'bad', version: ORACLE_SHA },
    })
    expect(await exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, subWorkspace, CLOCK),
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'assertion-name' })

    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha)
    mkdirSync(cleanCfg.assertionsDir, { recursive: true })
    writeFileSync(join(cleanCfg.assertionsDir, 'original-session-before-reselect.json'), '{"a":1,"\\u0061":2}')
    await expect(exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, subWorkspace, CLOCK),
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'UNTRUSTED_EVIDENCE_PATH' })

    writeTrustedAssertion(cleanCfg.assertionsDir)
    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha, { workspaceScope: 'bad' })
    expect(await exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, subWorkspace, CLOCK),
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'workspace-scope' })

    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha)
    mkdirSync(cleanCfg.runsDir, { recursive: true })
    writeFileSync(join(cleanCfg.runsDir, 'ws_p2fixture01.json'), '{"a":1,"\\u0061":2}')
    expect(await exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, subWorkspace, CLOCK),
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'invalid-run-record' })

    writeTrustedRunRecord(cleanCfg.runsDir, 'ws_p2fixture01', repoSha, ORACLE_SHA, { schema: 'Bad' })
    expect(await exportTaskEvidence(cleanCfg, {
      binding: beginTurnEvidenceExecution(cleanCfg, subWorkspace, CLOCK),
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'invalid-run-record' })

    // Sanitized error checks (no raw bad ID echoed)
    await expect(deleteTaskEvidence(cleanCfg, 'sk-raw-bad-id')).rejects.not.toThrow('sk-raw-bad-id')
    const dirSample = join(cleanCfg.evidenceRoot, 'samples', 'tev_aaaaaaaaaaaaaaaa.json')
    mkdirSync(dirSample, { recursive: true })
    await expect(deleteTaskEvidence(cleanCfg, 'tev_aaaaaaaaaaaaaaaa')).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })
    await expect(revokeTaskEvidenceGrant(cleanCfg, 'sk-bad-grant', 'reason', CLOCK)).rejects.not.toThrow('sk-bad-grant')
    await expect(revokeTaskEvidenceGrant(cleanCfg, 'grant_p2_fixture_live', 'sk-ant-secret', CLOCK)).rejects.toThrow(TaskEvidenceStoreError)
    await expect(revokeTaskEvidenceGrant(cleanCfg, 'grant_p2_fixture_live', 'ok-reason', 'bad-ts')).rejects.toThrow(TaskEvidenceStoreError)

    // Audit path as directory -> regular file failure
    const badAuditDir = makeTempDir('te-bad-audit-')
    const badAuditCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(badAuditDir, 'ev') })
    const badWs = join(badAuditDir, 'ws')
    const badSha = initGitRepo(badWs)
    writeGrantRegistry(badAuditCfg.grantsPath, badWs, badSha)
    writeTrustedAssertion(badAuditCfg.assertionsDir)
    writeTrustedRunRecord(badAuditCfg.runsDir, 'ws_p2fixture01', badSha, ORACLE_SHA)
    const badAuditBinding = beginTurnEvidenceExecution(badAuditCfg, badWs, CLOCK)
    writeTrustedRunRecord(badAuditCfg.runsDir, 'ws_p2fixture01', badSha, ORACLE_SHA, { execution_id: badAuditBinding.executionId })
    mkdirSync(join(badAuditCfg.evidenceRoot, 'audit.jsonl'), { recursive: true })
    expect(() => readTaskEvidenceAuditLog(badAuditCfg)).toThrow(TaskEvidenceStoreError)
    await expect(exportTaskEvidence(badAuditCfg, {
      binding: badAuditBinding,
      workspaceRoot: badWs, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toThrow()

    // Malformed metadata and boundary guards in store.ts
    const badMetaRoot = makeTempDir('task-evidence-meta-')
    const badWorkspace = join(badMetaRoot, 'ws')
    const metaSha = initGitRepo(badWorkspace)
    const badCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(badMetaRoot, 'ev'), maxMetadataBytes: 1024 })
    mkdirSync(badCfg.grantsPath, { recursive: true })
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'UNTRUSTED_EVIDENCE_PATH' })

    rmSync(badCfg.grantsPath, { recursive: true, force: true })
    writeFileSync(badCfg.grantsPath, '{'.repeat(2048))
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'OVERSIZED_METADATA' })

    writeFileSync(badCfg.grantsPath, '{"a":1,"\\u0061":2}')
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 2, grants: [] }))
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 1, grants: ['bad'] }))
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 1, grants: [{ workspaceRoot: '' }] }))
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    // Pre-baked outcome field on grant entry rejected
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, metaSha, { outcome: 'reproduced' })
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    // Malformed revocations.json & grant field admission rejection
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, metaSha, {
      allowedContext: 'not-array',
      goal: 123,
    })
    writeTrustedAssertion(badCfg.assertionsDir)
    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'Wrong', grants: [] }))
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'RevocationList.v1', grants: ['bad'] }))
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({
      schema: 'RevocationList.v1',
      grants: [{ grant_id: 'bad', revoked_at: CLOCK, reason: 'x', effect: 'replay-forbidden' }],
    }))
    await expect(exportTaskEvidence(badCfg, {
      binding: beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK),
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'RevocationList.v1', grants: [] }))
    const badGoalBinding = beginTurnEvidenceExecution(badCfg, badWorkspace, CLOCK)
    writeTrustedRunRecord(badCfg.runsDir, 'ws_p2fixture01', metaSha, ORACLE_SHA, { execution_id: badGoalBinding.executionId })
    expect(await exportTaskEvidence(badCfg, {
      binding: badGoalBinding,
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'goal' })

    // Resilience of .active marker when write fails or .active marker is malformed JSON
    const roActiveCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: join(badMetaRoot, 'ro-active-ev'),
      grantsPath: badCfg.grantsPath,
      assertionsDir: badCfg.assertionsDir,
      runsDir: join(badMetaRoot, 'ro-runs'),
    })
    writeFileSync(join(badMetaRoot, 'ro-runs'), 'not-a-dir', 'utf8')
    const roActiveBinding = beginTurnEvidenceExecution(roActiveCfg, badWorkspace, CLOCK)
    expect(roActiveBinding.startWorkspaceScope).toBe('ws_p2fixture01')

    const malformedActiveCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: join(badMetaRoot, 'bad-active-ev'),
      grantsPath: badCfg.grantsPath,
      assertionsDir: badCfg.assertionsDir,
    })
    const malformedActiveBinding = beginTurnEvidenceExecution(malformedActiveCfg, badWorkspace, CLOCK)
    writeTrustedRunRecord(malformedActiveCfg.runsDir, 'ws_p2fixture01', metaSha, ORACLE_SHA, {
      execution_id: malformedActiveBinding.executionId,
    })
    writeFileSync(join(malformedActiveCfg.runsDir, '.active', 'ws_p2fixture01.json'), '{bad-json', 'utf8')
    expect(await exportTaskEvidence(malformedActiveCfg, {
      binding: malformedActiveBinding,
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'goal' })

    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha, {
      workspaceScope: '',
      assertionRef: { name: '', version: ORACLE_SHA },
      authorization: {
        state: 'granted',
        grant_id: '',
        scope: 'export-replay',
        not_before: '2026-12-16T00:00:00Z',
        not_after: '2027-12-16T00:00:00Z',
        approver: 'local-user',
      },
    })
    const emptyGrantBinding = beginTurnEvidenceExecution(cleanCfg, subWorkspace, CLOCK)
    expect(emptyGrantBinding.startGrantId).toBeUndefined()
    expect(emptyGrantBinding.startWorkspaceScope).toBeUndefined()
    expect(emptyGrantBinding.startAssertionName).toBeUndefined()

    const linkGrantDir = makeTempDir('te-link-grant-')
    const linkEvCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: join(linkGrantDir, 'ev'),
    })
    writeGrantRegistry(linkEvCfg.grantsPath, subWorkspace, repoSha)
    mkdirSync(linkEvCfg.assertionsDir, { recursive: true })
    const realAssertionTarget = join(linkGrantDir, 'real-assertion.json')
    writeFileSync(realAssertionTarget, ORACLE_BODY, 'utf8')
    symlinkSync(realAssertionTarget, join(linkEvCfg.assertionsDir, 'original-session-before-reselect.json'))
    expect(() => beginTurnEvidenceExecution(linkEvCfg, subWorkspace, CLOCK)).toThrow(TaskEvidenceStoreError)

    // Deep nested evidenceRoot + grant-id redaction check
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, metaSha, {
      authorization: {
        state: 'granted',
        grant_id: 'grant_bad!',
        scope: 'export-replay',
        not_before: '2026-12-16T00:00:00Z',
        not_after: '2027-12-16T00:00:00Z',
        approver: 'local-user',
      },
    })
    const deepCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: join(badMetaRoot, 'nested', 'deep', 'ev'),
      grantsPath: badCfg.grantsPath,
      assertionsDir: badCfg.assertionsDir,
      runsDir: badCfg.runsDir,
    })
    const deepBinding = beginTurnEvidenceExecution(deepCfg, badWorkspace, CLOCK)
    writeTrustedRunRecord(deepCfg.runsDir, 'ws_p2fixture01', metaSha, ORACLE_SHA, { execution_id: deepBinding.executionId })
    expect(await exportTaskEvidence(deepCfg, {
      binding: deepBinding,
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'grant-id' })
  })

  it('wires NativeTaskEvidence plugin, turn-end mapping, and disposal guard', async () => {
    expect(toTaskEvidenceTurnEndKind(undefined)).toBe('absent')
    expect(toTaskEvidenceTurnEndKind({ kind: 'completed' })).toBe('completed')
    expect(toTaskEvidenceTurnEndKind({ kind: 'aborted', reason: { kind: 'user' } })).toBe('aborted')
    expect(toTaskEvidenceTurnEndKind({ kind: 'error', error: { code: 'UNKNOWN', message: 'secret error' } })).toBe('error')
    expect(toTaskEvidenceTurnEndKind({ kind: 'custom-plugin-end' })).toBe('error')

    const controller = new AbortController()
    let provided: NativeTaskEvidence | undefined
    const installer = plugin.resolve({})
    await installer({
      signal: controller.signal,
      provide(_name: string, value: unknown) {
        provided = value as NativeTaskEvidence
      },
    } as unknown as Parameters<typeof installer>[0])
    expect(provided).toBeInstanceOf(NativeTaskEvidence)
    expect(provided!.enabled).toBe(false)
    expect(provided!.resolvedConfig.enabled).toBe(false)
    expect(provided!.beginTurnExecution('/tmp')).toBeUndefined()
    expect(await provided!.exportAfterTask({
      binding: makeSyntheticBinding('/tmp'),
      workspaceRoot: '/tmp',
      turnEndKind: 'completed',
      exitCode: 0,
    })).toEqual({ status: 'disabled' })

    const enabledCtrl = new AbortController()
    let enabledSvc: NativeTaskEvidence | undefined
    const enabledInstaller = plugin.resolve({ enabled: true, rshHome: makeTempDir('native-te-') })
    await enabledInstaller({
      signal: enabledCtrl.signal,
      provide(_name: string, value: unknown) {
        enabledSvc = value as NativeTaskEvidence
      },
    } as unknown as Parameters<typeof enabledInstaller>[0])
    const missingWs = makeTempDir('native-te-ws-')
    const nativeBinding = enabledSvc!.beginTurnExecution(missingWs)
    expect(nativeBinding).toBeDefined()
    expect(await enabledSvc!.exportAfterTask({
      binding: nativeBinding!,
      workspaceRoot: missingWs,
      turnEndKind: 'completed',
      exitCode: 0,
    })).toEqual({ status: 'unauthorized', reason: 'missing-grant-store' })

    controller.abort()
    expect(() => provided!.beginTurnExecution('/tmp')).toThrow('disposed')
    await expect(provided!.exportAfterTask({
      binding: makeSyntheticBinding('/tmp'),
      workspaceRoot: '/tmp',
      turnEndKind: 'completed',
      exitCode: 0,
    })).rejects.toThrow('disposed')
  })
})
