import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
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
import { afterEach, describe, expect, it } from 'vitest'
import {
  admitTaskEvidence,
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
  revokeTaskEvidenceGrant,
  TaskEvidenceStoreError,
  toSafeAuditReason,
  validateRunVerificationRecord,
  validateTaskEvidenceSchema,
} from '../src/index.ts'
import { NativeTaskEvidence, plugin, toTaskEvidenceTurnEndKind } from '../src/native.ts'

const SNAPSHOT_SHA = '581feaa62c4f55bab1ec9da7fac3b0d46821d0df'
const ORACLE_BODY = '{"catalog":"initial"}\n'
const ORACLE_SHA = createHash('sha256').update(ORACLE_BODY).digest('hex')
const CLOCK = '2026-12-16T12:00:00Z'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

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
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).toEqual({ status: 'disabled' })

    const cfg = parseTaskEvidenceConfig({ enabled: true, rshHome })
    expect(readTaskEvidenceAuditLog(cfg)).toEqual([])
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'missing-grant-store' })

    writeGrantRegistry(cfg.grantsPath, join(root, 'missing-workspace-path'), snapshotA)
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'workspace-ungranted' })

    mkdirSync(join(root, 'other-workspace'), { recursive: true })
    writeGrantRegistry(cfg.grantsPath, join(root, 'other-workspace'), snapshotA)
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'workspace-ungranted' })

    // Missing assertion & missing run record refuse export
    writeGrantRegistry(cfg.grantsPath, workspace, snapshotA)
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-assertion' })

    writeTrustedAssertion(cfg.assertionsDir)
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-run-record' })

    // Contradictory reproduced claim on clean success is rejected (ordinary success never marked reproduced)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA)
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'completed', exitCode: 0, hadExecutionFailure: false, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'contradictory-success-outcome' })

    // Ordinary success with verified clean run record exports not-reproduced / none
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA, {
      outcome: 'not-reproduced',
      failure_class: 'none',
      catalog_label: 'absent',
    })
    const exportedSuccess = await exportTaskEvidence(cfg, {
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

    // Real synthetic failure with matching snapshot A + assertion A + reproduced run record exports cleanly
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotA, ORACLE_SHA)
    const exportedFailure = await exportTaskEvidence(cfg, {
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

    // Snapshot drift: grant pinned A, workspace advanced to commit B -> rejected, never stamps A onto B
    const snapshotB = commitGitChange(workspace, 'behavior.py', 'AUTO_REFRESH = True\n')
    expect(snapshotB).not.toBe(snapshotA)
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unpinned-snapshot' })

    // Advance grant to B while run record still reports A -> rejected
    writeGrantRegistry(cfg.grantsPath, workspace, snapshotB)
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'unpinned-snapshot' })

    // Drifted run record scope or assertion version -> rejected
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotB, ORACLE_SHA, { workspace_scope: 'ws_other0001' })
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'cross-workspace' })

    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotB, 'f'.repeat(64))
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'assertion-mismatch' })

    // Drifted trusted assertion file hash -> rejected
    writeTrustedAssertion(cfg.assertionsDir, 'original-session-before-reselect', '{"catalog":"drifted"}\n')
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'assertion-mismatch' })

    // Restore matching assertion and run record, then revoke and delete cleanly
    writeTrustedAssertion(cfg.assertionsDir)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', snapshotB, ORACLE_SHA)
    await revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'user-revoked', CLOCK)
    await revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'user-revoked', CLOCK)
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'revoked-grant' })

    expect(await deleteTaskEvidence(cfg, exportedFailure.evidence.evidence_id, CLOCK)).toBe(true)
    expect(existsSync(exportedFailure.path)).toBe(false)
    expect(await deleteTaskEvidence(cfg, exportedFailure.evidence.evidence_id, CLOCK)).toBe(false)

    const audit = readTaskEvidenceAuditLog(cfg)
    expect(audit.some(entry => entry.action === 'delete' && entry.evidence_id === exportedFailure.evidence.evidence_id)).toBe(true)
    expect(audit.some(entry => entry.action === 'revoke' && entry.reason === 'revoked')).toBe(true)
  })

  it('guarantees audit and sample visibility consistency across audit I/O failures, retries, and existing samples', async () => {
    const root = makeTempDir('task-evidence-atomicity-')
    const rshHome = join(root, 'rsh-home')
    const workspace = join(root, 'workspace')
    const sha = initGitRepo(workspace)
    const cfg = parseTaskEvidenceConfig({ enabled: true, rshHome })
    writeGrantRegistry(cfg.grantsPath, workspace, sha)
    writeTrustedAssertion(cfg.assertionsDir)
    writeTrustedRunRecord(cfg.runsDir, 'ws_p2fixture01', sha, ORACLE_SHA)

    // 1. Happy path creates initial sample + export audit
    const first = await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })
    expect(first.status).toBe('exported')
    if (first.status !== 'exported') throw new Error('expected first export')
    const samplesDir = join(cfg.evidenceRoot, 'samples')
    expect(readdirSync(samplesDir)).toEqual([`${first.evidence.evidence_id}.json`])

    // 2. Make audit.jsonl read-only -> export MUST fail, leave ZERO new visible samples, preserve existing sample
    const auditPath = join(cfg.evidenceRoot, 'audit.jsonl')
    chmodSync(auditPath, 0o400)
    await expect(exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toThrow()
    expect(readdirSync(samplesDir)).toEqual([`${first.evidence.evidence_id}.json`])

    // Also cover rollback on delete and revoke when audit.jsonl is read-only
    await expect(deleteTaskEvidence(cfg, first.evidence.evidence_id, CLOCK)).rejects.toThrow()
    expect(existsSync(first.path)).toBe(true)
    await expect(revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'temporary-fail', CLOCK)).rejects.toThrow()
    expect(existsSync(cfg.revocationsPath)).toBe(false)

    // Cover revoke rollback when previous revocations.json existed
    chmodSync(auditPath, 0o600)
    await revokeTaskEvidenceGrant(cfg, 'grant_p2_other_0001', 'seed-rev', CLOCK)
    chmodSync(auditPath, 0o400)
    await expect(revokeTaskEvidenceGrant(cfg, 'grant_p2_other_0002', 'rollback-rev', CLOCK)).rejects.toThrow()
    expect(readFileSync(cfg.revocationsPath, 'utf8')).not.toContain('grant_p2_other_0002')

    // 3. Restore audit.jsonl permissions -> retry succeeds, preserves first sample, adds second + audit
    chmodSync(auditPath, 0o600)
    const retried = await exportTaskEvidence(cfg, {
      workspaceRoot: workspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })
    expect(retried.status).toBe('exported')
    if (retried.status !== 'exported') throw new Error('expected retried export')
    const finalSamples = readdirSync(samplesDir).filter(name => !name.startsWith('.')).sort()
    expect(finalSamples).toEqual([
      `${first.evidence.evidence_id}.json`,
      `${retried.evidence.evidence_id}.json`,
    ].sort())
    const exportEntries = readTaskEvidenceAuditLog(cfg).filter(entry => entry.action === 'export')
    expect(exportEntries.map(entry => entry.evidence_id)).toEqual([
      first.evidence.evidence_id,
      retried.evidence.evidence_id,
    ])
  })

  it('rejects symlinks, embedded paths, poisoned metadata, missing snapshots, and keeps audit/errors sanitized', async () => {
    const root = makeTempDir('task-evidence-sec-')
    const repo = join(root, 'repo')
    const repoSha = initGitRepo(repo)
    const subWorkspace = join(repo, 'packages', 'app')
    mkdirSync(subWorkspace, { recursive: true })

    // Embedded inside enclosing Git root -> refused
    const inRepoCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(repo, '.rsi', 'evidence') })
    await expect(exportTaskEvidence(inRepoCfg, {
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
    await expect(exportTaskEvidence(symCfg, {
      workspaceRoot: subWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })

    // Missing Git repository in non-git workspace -> missing-snapshot (no fallback to grant.repoSnapshot)
    const nonGitWs = join(outside, 'non-git-ws')
    mkdirSync(nonGitWs, { recursive: true })
    const cleanCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(outside, 'clean-evidence') })
    writeGrantRegistry(cleanCfg.grantsPath, nonGitWs, repoSha)
    expect(await exportTaskEvidence(cleanCfg, {
      workspaceRoot: nonGitWs, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-snapshot' })

    // Detached/toplevel mismatch when GIT_DIR or missing HEAD
    const emptyGit = join(outside, 'empty-git')
    mkdirSync(emptyGit, { recursive: true })
    execFileSync('git', ['init'], { cwd: emptyGit, stdio: 'ignore' })
    writeGrantRegistry(cleanCfg.grantsPath, emptyGit, repoSha)
    expect(await exportTaskEvidence(cleanCfg, {
      workspaceRoot: emptyGit, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-snapshot' })

    // Git --show-toplevel mismatch when nested folder has its own fake .git directory
    const outerGit = join(outside, 'outer-git')
    const outerSha = initGitRepo(outerGit)
    const nestedDir = join(outerGit, 'nested')
    mkdirSync(join(nestedDir, '.git'), { recursive: true })
    writeGrantRegistry(cleanCfg.grantsPath, nestedDir, outerSha)
    expect(await exportTaskEvidence(cleanCfg, {
      workspaceRoot: nestedDir, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'missing-snapshot' })

    // Sensitive string inside grant -> rejected and NEVER copied into audit.jsonl
    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha, {
      assertionRef: { name: 'sk-ant-api03-leak-test', version: ORACLE_SHA },
    })
    expect(await exportTaskEvidence(cleanCfg, {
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
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'assertion-name' })

    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha)
    mkdirSync(cleanCfg.assertionsDir, { recursive: true })
    writeFileSync(join(cleanCfg.assertionsDir, 'original-session-before-reselect.json'), '{"a":1,"\\u0061":2}')
    await expect(exportTaskEvidence(cleanCfg, {
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'UNTRUSTED_EVIDENCE_PATH' })

    writeTrustedAssertion(cleanCfg.assertionsDir)
    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha, { workspaceScope: 'bad' })
    expect(await exportTaskEvidence(cleanCfg, {
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'workspace-scope' })

    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, repoSha)
    mkdirSync(cleanCfg.runsDir, { recursive: true })
    writeFileSync(join(cleanCfg.runsDir, 'ws_p2fixture01.json'), '{"a":1,"\\u0061":2}')
    expect(await exportTaskEvidence(cleanCfg, {
      workspaceRoot: subWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'invalid-run-record' })

    writeTrustedRunRecord(cleanCfg.runsDir, 'ws_p2fixture01', repoSha, ORACLE_SHA, { schema: 'Bad' })
    expect(await exportTaskEvidence(cleanCfg, {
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
    mkdirSync(join(badAuditCfg.evidenceRoot, 'audit.jsonl'), { recursive: true })
    expect(() => readTaskEvidenceAuditLog(badAuditCfg)).toThrow(TaskEvidenceStoreError)
    await expect(exportTaskEvidence(badAuditCfg, {
      workspaceRoot: badWs, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toThrow()

    // Malformed metadata and boundary guards in store.ts
    const badMetaRoot = makeTempDir('task-evidence-meta-')
    const badWorkspace = join(badMetaRoot, 'ws')
    const metaSha = initGitRepo(badWorkspace)
    const badCfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: join(badMetaRoot, 'ev'), maxMetadataBytes: 1024 })
    mkdirSync(badCfg.grantsPath, { recursive: true })
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'UNTRUSTED_EVIDENCE_PATH' })

    rmSync(badCfg.grantsPath, { recursive: true, force: true })
    writeFileSync(badCfg.grantsPath, '{'.repeat(2048))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'OVERSIZED_METADATA' })

    writeFileSync(badCfg.grantsPath, '{"a":1,"\\u0061":2}')
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 2, grants: [] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 1, grants: ['bad'] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 1, grants: [{ workspaceRoot: '' }] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    // Pre-baked outcome field on grant entry rejected
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, metaSha, { outcome: 'reproduced' })
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'completed', exitCode: 0, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    // Malformed revocations.json & grant field admission rejection
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, metaSha, {
      allowedContext: 'not-array',
      goal: 123,
    })
    writeTrustedAssertion(badCfg.assertionsDir)
    writeTrustedRunRecord(badCfg.runsDir, 'ws_p2fixture01', metaSha, ORACLE_SHA)
    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'Wrong', grants: [] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'RevocationList.v1', grants: ['bad'] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({
      schema: 'RevocationList.v1',
      grants: [{ grant_id: 'bad', revoked_at: CLOCK, reason: 'x', effect: 'replay-forbidden' }],
    }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'RevocationList.v1', grants: [] }))
    expect(await exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace, turnEndKind: 'error', exitCode: 1, hadExecutionFailure: true, nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'goal' })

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
    expect(await exportTaskEvidence(deepCfg, {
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
    expect(await provided!.exportAfterTask({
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
    expect(await enabledSvc!.exportAfterTask({
      workspaceRoot: missingWs,
      turnEndKind: 'completed',
      exitCode: 0,
    })).toEqual({ status: 'unauthorized', reason: 'missing-grant-store' })

    controller.abort()
    await expect(provided!.exportAfterTask({
      workspaceRoot: '/tmp',
      turnEndKind: 'completed',
      exitCode: 0,
    })).rejects.toThrow('disposed')
  })
})
