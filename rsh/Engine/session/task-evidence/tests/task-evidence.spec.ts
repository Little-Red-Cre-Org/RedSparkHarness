import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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
  validateTaskEvidenceSchema,
} from '../src/index.ts'
import { NativeTaskEvidence, plugin, toTaskEvidenceTurnEndKind } from '../src/native.ts'

const SNAPSHOT_SHA = '581feaa62c4f55bab1ec9da7fac3b0d46821d0df'
const ORACLE_SHA = createHash('sha256').update('{"catalog":"initial"}\n').digest('hex')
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

function writeGrantRegistry(grantsPath: string, workspaceRoot: string, extraGrantFields: Record<string, unknown> = {}): void {
  mkdirSync(join(grantsPath, '..'), { recursive: true })
  writeFileSync(grantsPath, JSON.stringify({
    schemaVersion: 1,
    grants: [{
      workspaceRoot,
      workspaceScope: 'ws_p2fixture01',
      repoSnapshot: SNAPSHOT_SHA,
      goal: 'refresh-observation-order',
      allowedContext: ['exit-code', 'turn-end-kind', 'visible-state-label'],
      assertionRef: {
        name: 'original-session-before-reselect',
        version: ORACLE_SHA,
      },
      visibleOn: 'original-session',
      catalogLabel: 'initial',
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

describe('@redspark/rsh-task-evidence', () => {
  it('defaults enabled to false and rejects unknown config fields', () => {
    const cfg = parseTaskEvidenceConfig()
    expect(cfg.enabled).toBe(false)
    expect(cfg.evidenceRoot).toContain('evidence')
    expect(() => parseTaskEvidenceConfig({ unknownField: true })).toThrow()

    const custom = parseTaskEvidenceConfig({
      enabled: true,
      rshHome: '/tmp/custom-rsh-home',
      evidenceRoot: '/tmp/custom-evidence',
      grantsPath: '/tmp/custom-grants.json',
      revocationsPath: '/tmp/custom-revocations.json',
      maxMetadataBytes: 8192,
    })
    expect(custom.enabled).toBe(true)
    expect(custom.maxMetadataBytes).toBe(8192)
  })

  it('rejects sensitive strings, unknown fields, missing fields, and out-of-window grants without stripping', () => {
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

    expect(admitTaskEvidence(makeCleanEvidence(), {
      nowUtc: CLOCK,
      pinnedRepoSnapshot: SNAPSHOT_SHA,
      pinnedWorkspaceScope: 'ws_p2fixture01',
      liveGrantId: 'grant_p2_fixture_live',
      expectedAssertionVersion: ORACLE_SHA,
      revokedGrantIds: new Set(['grant_p2_fixture_revoked']),
    })).toBeUndefined()

    expect(validateTaskEvidenceSchema('not-an-object', CLOCK)).toBe('not-object')
    expect(validateTaskEvidenceSchema({ ...makeCleanEvidence(), prompt: 'raw prompt' }, CLOCK)).toBe('unknown-field:prompt')
    expect(validateTaskEvidenceSchema({ ...makeCleanEvidence(), reference_answer: { catalog: 'initial' } }, CLOCK))
      .toBe('unknown-field:reference_answer')
    const missingAuth = makeCleanEvidence()
    delete missingAuth.authorization
    expect(validateTaskEvidenceSchema(missingAuth, CLOCK)).toBe('missing-field:authorization')

    expect(validateTaskEvidenceSchema(makeCleanEvidence({ schema: 'TaskEvidence.v0' }), CLOCK)).toBe('schema')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      assertion_ref: { name: 'sk-ant-api03-secret-value', version: ORACLE_SHA },
    }), CLOCK)).toBe('secret-pattern')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      assertion_ref: { name: 'prefix sk-ant', version: ORACLE_SHA },
    }), CLOCK)).toBe('secret-pattern')
    expect(validateTaskEvidenceSchema(makeCleanEvidence({
      assertion_ref: { name: 'session/end-seed user/message', version: ORACLE_SHA },
    }), CLOCK)).toBe('session-marker')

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

    expect(admitTaskEvidence(makeCleanEvidence(), {
      nowUtc: CLOCK,
      pinnedRepoSnapshot: '0'.repeat(40),
    })).toBe('unpinned-snapshot')
    expect(admitTaskEvidence(makeCleanEvidence(), {
      nowUtc: CLOCK,
      pinnedWorkspaceScope: 'ws_otherproj1',
    })).toBe('cross-workspace')
    expect(admitTaskEvidence(makeCleanEvidence(), {
      nowUtc: CLOCK,
      revokedGrantIds: new Set(['grant_p2_fixture_live']),
    })).toBe('revoked-grant')
    expect(admitTaskEvidence(makeCleanEvidence(), {
      nowUtc: CLOCK,
      liveGrantId: 'grant_other_live_01',
    })).toBe('unknown-grant')
    expect(admitTaskEvidence(makeCleanEvidence(), {
      nowUtc: CLOCK,
      expectedAssertionVersion: 'f'.repeat(64),
    })).toBe('assertion-mismatch')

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

  it('exports minimal evidence only when enabled and authorized, enforces revocation, and preserves audit across delete', async () => {
    const root = makeTempDir('task-evidence-store-')
    const rshHome = join(root, 'rsh-home')
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })

    const disabledCfg = parseTaskEvidenceConfig({ enabled: false, rshHome })
    expect(await exportTaskEvidence(disabledCfg, {
      workspaceRoot: workspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).toEqual({ status: 'disabled' })

    const cfg = parseTaskEvidenceConfig({ enabled: true, rshHome })
    expect(readTaskEvidenceAuditLog(cfg)).toEqual([])
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'missing-grant-store' })

    writeGrantRegistry(cfg.grantsPath, join(root, 'missing-workspace-path'))
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'workspace-ungranted' })

    writeGrantRegistry(cfg.grantsPath, join(root, 'other-workspace'))
    mkdirSync(join(root, 'other-workspace'), { recursive: true })
    expect(await exportTaskEvidence(cfg, {
      workspaceRoot: workspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).toEqual({ status: 'unauthorized', reason: 'workspace-ungranted' })

    writeGrantRegistry(cfg.grantsPath, workspace)
    const exported1 = await exportTaskEvidence(cfg, {
      workspaceRoot: workspace,
      turnEndKind: 'aborted',
      exitCode: 130,
      nowUtc: CLOCK,
    })
    expect(exported1.status).toBe('exported')
    if (exported1.status !== 'exported') throw new Error('expected exported')
    expect(existsSync(exported1.path)).toBe(true)
    expect(exported1.evidence.redacted_result).toEqual({
      outcome: 'reproduced',
      turn_end_kind: 'aborted',
      exit_code: 130,
      visible_on: 'original-session',
      catalog_label: 'initial',
    })

    const exported2 = await exportTaskEvidence(cfg, {
      workspaceRoot: workspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })
    expect(exported2.status).toBe('exported')
    if (exported2.status !== 'exported') throw new Error('expected exported 2')
    expect(exported2.evidence.evidence_id).not.toBe(exported1.evidence.evidence_id)

    await revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'user-revoked', CLOCK)
    // Idempotent second revoke of same grant
    await revokeTaskEvidenceGrant(cfg, 'grant_p2_fixture_live', 'user-revoked', CLOCK)

    const rejected = await exportTaskEvidence(cfg, {
      workspaceRoot: workspace,
      turnEndKind: 'aborted',
      exitCode: 130,
      nowUtc: CLOCK,
    })
    expect(rejected).toEqual({ status: 'rejected', reason: 'revoked-grant' })

    expect(await deleteTaskEvidence(cfg, exported1.evidence.evidence_id, CLOCK)).toBe(true)
    expect(existsSync(exported1.path)).toBe(false)
    expect(await deleteTaskEvidence(cfg, exported1.evidence.evidence_id, CLOCK)).toBe(false)

    const audit = readTaskEvidenceAuditLog(cfg)
    expect(audit.map(entry => entry.action)).toEqual(['export', 'export', 'revoke', 'revoke', 'reject', 'delete'])
    expect(audit.find(entry => entry.action === 'delete')?.evidence_id).toBe(exported1.evidence.evidence_id)
    expect(audit.find(entry => entry.action === 'reject')?.reason).toBe('revoked-grant')
  })

  it('rejects symlink paths, workspace-embedded evidence paths, poisoned grant stores, and preserves sanitized audit on sensitive rejection', async () => {
    const root = makeTempDir('task-evidence-sec-')
    const workspace = join(root, 'repo')
    mkdirSync(join(workspace, '.git'), { recursive: true })
    const subWorkspace = join(workspace, 'packages', 'app')
    mkdirSync(subWorkspace, { recursive: true })

    // Nested inside enclosing Git root -> refused
    const inRepoCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: join(workspace, '.rsi', 'evidence'),
    })
    await expect(exportTaskEvidence(inRepoCfg, {
      workspaceRoot: subWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toThrow(TaskEvidenceStoreError)

    // Symlink in evidenceRoot -> refused
    const outside = join(root, 'outside')
    mkdirSync(outside, { recursive: true })
    const realEvidenceDir = join(outside, 'real-evidence')
    mkdirSync(realEvidenceDir, { recursive: true })
    const symlinkEvidenceDir = join(outside, 'link-evidence')
    symlinkSync(realEvidenceDir, symlinkEvidenceDir)
    const symCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: symlinkEvidenceDir,
    })
    await expect(exportTaskEvidence(symCfg, {
      workspaceRoot: subWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })

    // Sensitive string inside grant assertionRef.name -> rejected and NEVER copied into audit.jsonl
    const cleanCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: join(outside, 'clean-evidence'),
    })
    writeGrantRegistry(cleanCfg.grantsPath, subWorkspace, {
      assertionRef: {
        name: 'sk-ant-api03-leak-test',
        version: ORACLE_SHA,
      },
    })
    const res = await exportTaskEvidence(cleanCfg, {
      workspaceRoot: subWorkspace,
      turnEndKind: 'error',
      exitCode: 1,
      nowUtc: CLOCK,
    })
    expect(res).toEqual({ status: 'rejected', reason: 'secret-pattern' })
    const rawAudit = readFileSync(join(cleanCfg.evidenceRoot, 'audit.jsonl'), 'utf8')
    expect(rawAudit).not.toContain('sk-ant')
    expect(rawAudit).toContain('"action":"reject"')

    await expect(deleteTaskEvidence(cleanCfg, 'bad-id')).rejects.toThrow(TaskEvidenceStoreError)
    const dirSample = join(cleanCfg.evidenceRoot, 'samples', 'tev_aaaaaaaaaaaaaaaa.json')
    mkdirSync(dirSample, { recursive: true })
    await expect(deleteTaskEvidence(cleanCfg, 'tev_aaaaaaaaaaaaaaaa')).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })
    await expect(revokeTaskEvidenceGrant(cleanCfg, 'bad-grant', 'reason', CLOCK)).rejects.toThrow(TaskEvidenceStoreError)
    await expect(revokeTaskEvidenceGrant(cleanCfg, 'grant_p2_fixture_live', 'sk-ant-secret', CLOCK)).rejects.toThrow(TaskEvidenceStoreError)
    await expect(revokeTaskEvidenceGrant(cleanCfg, 'grant_p2_fixture_live', 'ok-reason', 'bad-ts')).rejects.toThrow(TaskEvidenceStoreError)

    // Malformed metadata and boundary guards in store.ts
    const badMetaRoot = makeTempDir('task-evidence-meta-')
    const badWorkspace = join(badMetaRoot, 'ws')
    mkdirSync(badWorkspace, { recursive: true })
    const badCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: join(badMetaRoot, 'ev'),
      maxMetadataBytes: 1024,
    })
    mkdirSync(badCfg.grantsPath, { recursive: true })
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'UNTRUSTED_EVIDENCE_PATH' })

    rmSync(badCfg.grantsPath, { recursive: true, force: true })
    writeFileSync(badCfg.grantsPath, '{'.repeat(2048))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'OVERSIZED_METADATA' })

    writeFileSync(badCfg.grantsPath, '{"a":1,"\\u0061":2}')
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 2, grants: [] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 1, grants: ['bad'] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    writeFileSync(badCfg.grantsPath, JSON.stringify({ schemaVersion: 1, grants: [{ workspaceRoot: '' }] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_GRANT_STORE' })

    // Malformed revocations.json and malformed grant fields
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, {
      catalogLabel: undefined,
      outcome: undefined,
      failureClass: undefined,
      visibleOn: undefined,
      allowedContext: 'not-array',
      assertionRef: 'not-object',
      authorization: 'not-object',
      workspaceScope: 123,
      repoSnapshot: 123,
      goal: 123,
    })
    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'Wrong', grants: [] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'RevocationList.v1', grants: ['bad'] }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({
      schema: 'RevocationList.v1',
      grants: [{ grant_id: 'bad', revoked_at: CLOCK, reason: 'x', effect: 'replay-forbidden' }],
    }))
    await expect(exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).rejects.toMatchObject({ code: 'INVALID_REVOCATION_LIST' })

    writeFileSync(badCfg.revocationsPath, JSON.stringify({ schema: 'RevocationList.v1', grants: [] }))
    expect(await exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).toMatchObject({ status: 'rejected' })

    // Default fresh/absent fallback chain in rawGrantToCandidate + audit reason redaction
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, {
      catalogLabel: undefined,
      outcome: undefined,
      failureClass: undefined,
      visibleOn: undefined,
    })
    const exportedDefault = await exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })
    expect(exportedDefault).toMatchObject({
      status: 'exported',
      evidence: {
        failure_class: 'none',
        redacted_result: { outcome: 'not-reproduced', catalog_label: 'absent' },
      },
    })
    // Also cover grant with catalogLabel='initial' defaulting outcome/failureClass
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, {
      catalogLabel: 'initial',
      outcome: undefined,
      failureClass: undefined,
    })
    const exportedInitial = await exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'aborted',
      exitCode: 130,
      nowUtc: CLOCK,
    })
    expect(exportedInitial).toMatchObject({
      status: 'exported',
      evidence: {
        failure_class: 'refresh-observation-order',
        redacted_result: { outcome: 'reproduced', catalog_label: 'initial' },
      },
    })
    // Audit reason sanitization when a sensitive string appears in rejection reason (e.g., unknown-field:sk-ant-bad)
    writeGrantRegistry(badCfg.grantsPath, badWorkspace, {
      authorization: {
        state: 'granted',
        grant_id: 'grant_sk-ant-bad_1234',
        scope: 'export-replay',
        not_before: '2026-12-16T00:00:00Z',
        not_after: '2027-12-16T00:00:00Z',
        approver: 'local-user',
      },
    })
    expect(await exportTaskEvidence(badCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).toEqual({ status: 'rejected', reason: 'secret-pattern' })
    // Verify deep nested path creation under non-existent evidenceRoot
    const deepCfg = parseTaskEvidenceConfig({
      enabled: true,
      evidenceRoot: join(badMetaRoot, 'nested', 'deep', 'ev'),
      grantsPath: badCfg.grantsPath,
    })
    writeGrantRegistry(badCfg.grantsPath, badWorkspace)
    expect(await exportTaskEvidence(deepCfg, {
      workspaceRoot: badWorkspace,
      turnEndKind: 'completed',
      exitCode: 0,
      nowUtc: CLOCK,
    })).toMatchObject({ status: 'exported' })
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
