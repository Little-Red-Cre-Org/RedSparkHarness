import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativeContext, type NativePlugin } from '@redspark/rsh-native-runtime'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as storagePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import { plugin as agentPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as executionPlugin } from '@redspark/rsh-native-session-execution/native'
import { plugin as modelExecutionPlugin } from '@redspark/rsh-native-model-execution/native'
import { plugin as meterPlugin } from '@redspark/rsh-token-meter/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { plugin as taskEvidencePlugin } from '@redspark/rsh-task-evidence/native'
import { MockAdapter, textResponse, toolCallResponse } from '../../../../Tests/test-support/llm-replay/tests/mock-adapter.ts'
import { createNativeHeadlessApplication, NativeHeadlessApplication, plugin as appPlugin } from '../src/native.ts'

const ORACLE_BODY = '{"catalog":"initial"}\n'
const ORACLE_SHA = createHash('sha256').update(ORACLE_BODY).digest('hex')

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitWorkspace(workspace: string): string {
  mkdirSync(workspace, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: workspace, stdio: 'ignore' })
  writeFileSync(join(workspace, 'behavior.py'), 'AUTO_REFRESH = False\n', 'utf8')
  execFileSync('git', ['add', 'behavior.py'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: workspace, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()
}

function setupTrustedStore(
  evidenceRoot: string,
  workspaceRoot: string,
  snapshotSha: string,
  outcome: 'reproduced' | 'not-reproduced',
): void {
  mkdirSync(join(evidenceRoot, 'assertions'), { recursive: true })
  mkdirSync(join(evidenceRoot, 'runs'), { recursive: true })
  writeFileSync(join(evidenceRoot, 'assertions', 'original-session-before-reselect.json'), ORACLE_BODY, 'utf8')
  writeFileSync(join(evidenceRoot, 'grants.json'), JSON.stringify({
    schemaVersion: 1,
    grants: [{
      workspaceRoot,
      workspaceScope: 'ws_p2fixture01',
      repoSnapshot: snapshotSha,
      goal: 'refresh-observation-order',
      allowedContext: ['exit-code', 'turn-end-kind', 'visible-state-label'],
      assertionRef: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      authorization: {
        state: 'granted',
        grant_id: 'grant_p2_fixture_live',
        scope: 'export-replay',
        not_before: '2020-01-01T00:00:00Z',
        not_after: '2099-12-31T23:59:59Z',
        approver: 'local-user',
      },
    }],
  }, null, 2))
  writeFileSync(join(evidenceRoot, 'runs', 'ws_p2fixture01.json'), JSON.stringify({
    schema: 'TaskRunVerification.v1',
    workspace_scope: 'ws_p2fixture01',
    repo_snapshot: snapshotSha,
    assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
    outcome,
    failure_class: outcome === 'reproduced' ? 'refresh-observation-order' : 'none',
    catalog_label: outcome === 'reproduced' ? 'initial' : 'absent',
    visible_on: 'original-session',
  }, null, 2))
}

describe('native-headless post-task TaskEvidence export', () => {
  it('classifies ordinary success vs real failures while isolating export boundary errors', async () => {
    const root = makeTempDir('nh-task-evidence-')
    const workspace = join(root, 'workspace')
    const rshHome = join(root, 'rsh-home')
    const snapshotSha = initGitWorkspace(workspace)
    const evidenceRoot = join(rshHome, 'rsi', 'evidence')
    setupTrustedStore(evidenceRoot, workspace, snapshotSha, 'not-reproduced')

    const scope = new NativeScope()
    let abortDuringTurn: AbortController | undefined
    const bindObserved = (outcome: 'reproduced' | 'not-reproduced', omitExecutionId = false) => {
      const active = JSON.parse(readFileSync(join(evidenceRoot, 'runs', '.active', 'ws_p2fixture01.json'), 'utf8')) as {
        execution_id?: unknown
        grant_digest: string
      }
      if (typeof active.execution_id !== 'string') throw new Error('active execution marker missing')
      const record: Record<string, unknown> = {
        schema: 'TaskRunVerification.v1',
        workspace_scope: 'ws_p2fixture01',
        repo_snapshot: snapshotSha,
        assertion_ref: { name: 'original-session-before-reselect', version: ORACLE_SHA },
        outcome,
        failure_class: outcome === 'reproduced' ? 'refresh-observation-order' : 'none',
        catalog_label: outcome === 'reproduced' ? 'initial' : 'absent',
        visible_on: 'original-session',
      }
      if (!omitExecutionId) {
        record.execution_id = active.execution_id
        record.schema = 'TaskRunVerification.v2'
        record.grant_digest = active.grant_digest
      }
      writeFileSync(join(evidenceRoot, 'runs', 'ws_p2fixture01.json'), JSON.stringify(record, null, 2))
    }
    const model = new MockAdapter([
      () => { bindObserved('not-reproduced'); return textResponse('headless done') },
      () => { bindObserved('reproduced'); return textResponse('contradictory clean') },
      textResponse('second round without observation'),
      () => { bindObserved('not-reproduced', true); return textResponse('missing execution id') },
      () => { bindObserved('reproduced'); return toolCallResponse('call_fail_1', 'missing_tool', {}) },
      textResponse('recovered after tool fail'),
      toolCallResponse('call_fail_2', 'missing_tool', {}),
      textResponse('recovered without new run record'),
      () => {
        bindObserved('reproduced')
        abortDuringTurn?.abort({ kind: 'user' })
        return textResponse('abort after observation')
      },
      () => { bindObserved('reproduced'); throw new Error('model stream broke') },
      () => { bindObserved('reproduced'); return toolCallResponse('call_fail_3', 'missing_tool', {}) },
      textResponse('ok despite export error'),
    ])
    let app: NativeHeadlessApplication | undefined
    const capture: NativePlugin = {
      apiVersion: 1, name: 'te-capture', targets: ['host'],
      requires: ['application'], provides: [],
      resolve: () => (context) => { app = context.require('application') as NativeHeadlessApplication },
    }
    const modelProvider: NativePlugin = {
      apiVersion: 1, name: 'te-model', targets: ['host'],
      requires: [], provides: ['model'], resolve: () => (context) => { context.provide('model', model) },
    }

    const host = new NativeHost(resolveInstallation([
      { plugin: capture, scope, config: undefined },
      { plugin: appPlugin, scope, config: { cwd: workspace, provider: 'mock', model: 'parent', systemPrompt: 'Test.', maxSteps: 3 } },
      { plugin: executionPlugin, scope, config: undefined },
      { plugin: agentPlugin, scope, config: undefined },
      { plugin: toolsPlugin, scope, config: undefined },
      { plugin: modelExecutionPlugin, scope, config: undefined },
      { plugin: meterPlugin, scope, config: undefined },
      { plugin: localFilesystemPlugin, scope, config: { cwd: workspace } },
      { plugin: storagePlugin, scope, config: { root: join(rshHome, 'sessions'), compression: 'none' } },
      { plugin: taskEvidencePlugin, scope, config: { enabled: true, rshHome } },
      { plugin: modelProvider, scope, config: undefined },
    ], 'host'))
    await host.start()
    try {
      // 1. Ordinary successful turn -> not-reproduced / none
      expect(await app!.run(['complete task'], new AbortController().signal)).toBe(0)
      const samplesDir = join(evidenceRoot, 'samples')
      const files1 = readdirSync(samplesDir)
      expect(files1).toHaveLength(1)
      expect(JSON.parse(readFileSync(join(samplesDir, files1[0]!), 'utf8'))).toMatchObject({
        failure_class: 'none',
        repo_snapshot: snapshotSha,
        redacted_result: { outcome: 'not-reproduced', turn_end_kind: 'completed', exit_code: 0 },
      })

      // Contradictory observation for this execution is rejected. The next turn has no matching observation and must not borrow it.
      expect(await app!.run(['contradictory clean success'], new AbortController().signal)).toBe(0)
      expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toHaveLength(1)
      expect(await app!.run(['no matching observation'], new AbortController().signal)).toBe(0)
      expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toHaveLength(1)
      expect(await app!.run(['missing execution id'], new AbortController().signal)).toBe(0)
      expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toHaveLength(1)
      const hostAudit = readFileSync(join(evidenceRoot, 'audit.jsonl'), 'utf8')
      expect(hostAudit).toContain('contradictory-success-outcome')
      expect(hostAudit).toContain('unmatched-run-execution')

      // 2. Turn with real failing tool call (isError tool/result) -> hadExecutionFailure=true -> reproduced allowed
      setupTrustedStore(evidenceRoot, workspace, snapshotSha, 'reproduced')
      expect(await app!.run(['tool failure task'], new AbortController().signal)).toBe(0)
      expect(readdirSync(samplesDir)).toHaveLength(2)

      // 3. Tool failure when Turn 2's single-use run record was consumed and NOT refreshed -> must not borrow Turn 1
      expect(await app!.run(['missing run record after previous fail'], new AbortController().signal)).toBe(0)
      expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toHaveLength(2)

      // 4. Observation is bound, then the caller aborts before any assistant text is emitted -> exit_code 130
      setupTrustedStore(evidenceRoot, workspace, snapshotSha, 'reproduced')
      const abortedCtrl = new AbortController()
      abortDuringTurn = abortedCtrl
      await expect(app!.run(['aborted task'], abortedCtrl.signal)).rejects.toThrow()
      abortDuringTurn = undefined
      expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toHaveLength(3)

      // 5. Model error hits 'cause' in settled with signal.aborted = false -> exit_code 1
      setupTrustedStore(evidenceRoot, workspace, snapshotSha, 'reproduced')
      await expect(app!.run(['failing task'], new AbortController().signal)).rejects.toThrow('model stream broke')
      expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toHaveLength(4)

      // 6. Export-stage failure (read-only audit.jsonl) after valid beginTurnExecution must not change exit code
      setupTrustedStore(evidenceRoot, workspace, snapshotSha, 'reproduced')
      chmodSync(join(evidenceRoot, 'audit.jsonl'), 0o400)
      expect(await app!.run(['export stage fails safely'], new AbortController().signal)).toBe(0)
      chmodSync(join(evidenceRoot, 'audit.jsonl'), 0o600)
      expect(readdirSync(samplesDir).filter(name => !name.startsWith('.'))).toHaveLength(4)
    } finally {
      await host.stop()
    }

    // Export boundary failure (symlink evidenceRoot) must not change user task exit code (0)
    const realEv = join(root, 'real-ev')
    const symEv = join(root, 'sym-ev')
    mkdirSync(realEv, { recursive: true })
    symlinkSync(realEv, symEv)
    const scope2 = new NativeScope()
    const model2 = new MockAdapter([textResponse('ok despite symlink')])
    let app2: NativeHeadlessApplication | undefined
    const host2 = new NativeHost(resolveInstallation([
      { plugin: {
        apiVersion: 1, name: 'te-capture-2', targets: ['host'],
        requires: ['application'], provides: [],
        resolve: () => (context) => { app2 = context.require('application') as NativeHeadlessApplication },
      }, scope: scope2, config: undefined },
      { plugin: appPlugin, scope: scope2, config: { cwd: workspace, provider: 'mock', model: 'parent', systemPrompt: 'Test.', maxSteps: 2 } },
      { plugin: executionPlugin, scope: scope2, config: undefined },
      { plugin: agentPlugin, scope: scope2, config: undefined },
      { plugin: toolsPlugin, scope: scope2, config: undefined },
      { plugin: modelExecutionPlugin, scope: scope2, config: undefined },
      { plugin: meterPlugin, scope: scope2, config: undefined },
      { plugin: localFilesystemPlugin, scope: scope2, config: { cwd: workspace } },
      { plugin: storagePlugin, scope: scope2, config: { root: join(rshHome, 'sessions-2'), compression: 'none' } },
      { plugin: taskEvidencePlugin, scope: scope2, config: { enabled: true, evidenceRoot: symEv } },
      { plugin: {
        apiVersion: 1, name: 'te-model-2', targets: ['host'],
        requires: [], provides: ['model'], resolve: () => (context) => { context.provide('model', model2) },
      }, scope: scope2, config: undefined },
    ], 'host'))
    await host2.start()
    try {
      expect(await app2!.run(['task ok'], new AbortController().signal)).toBe(0)
    } finally {
      await host2.stop()
    }

    // Explicitly disabled taskEvidence skips export completely
    const scope3 = new NativeScope()
    let app3: NativeHeadlessApplication | undefined
    const host3 = new NativeHost(resolveInstallation([
      { plugin: {
        apiVersion: 1, name: 'te-capture-3', targets: ['host'],
        requires: ['application'], provides: [],
        resolve: () => (context) => { app3 = context.require('application') as NativeHeadlessApplication },
      }, scope: scope3, config: undefined },
      { plugin: appPlugin, scope: scope3, config: { cwd: workspace, provider: 'mock', model: 'parent', systemPrompt: 'Test.', maxSteps: 2 } },
      { plugin: executionPlugin, scope: scope3, config: undefined },
      { plugin: agentPlugin, scope: scope3, config: undefined },
      { plugin: toolsPlugin, scope: scope3, config: undefined },
      { plugin: modelExecutionPlugin, scope: scope3, config: undefined },
      { plugin: meterPlugin, scope: scope3, config: undefined },
      { plugin: localFilesystemPlugin, scope: scope3, config: { cwd: workspace } },
      { plugin: storagePlugin, scope: scope3, config: { root: join(rshHome, 'sessions-3'), compression: 'none' } },
      { plugin: taskEvidencePlugin, scope: scope3, config: { enabled: false, rshHome: join(root, 'disabled-home') } },
      { plugin: {
        apiVersion: 1, name: 'te-model-3', targets: ['host'],
        requires: [], provides: ['model'],
        resolve: () => (context) => { context.provide('model', new MockAdapter([textResponse('ok disabled')])) },
      }, scope: scope3, config: undefined },
    ], 'host'))
    await host3.start()
    try {
      expect(await app3!.run(['task disabled'], new AbortController().signal)).toBe(0)
    } finally {
      await host3.stop()
    }
  })

  it('rethrows unexpected optional stage service wiring errors', () => {
    const scope = new NativeScope()
    const fakeContext = {
      scope,
      signal: new AbortController().signal,
      require: () => ({}),
      optional(name: string) {
        if (name === 'taskEvidence') throw new Error('unexpected taskEvidence service failure')
        return undefined
      },
      own: () => {},
    } as unknown as NativeContext
    expect(() => createNativeHeadlessApplication(fakeContext, {
      cwd: process.cwd(),
      provider: 'mock',
      model: 'm',
      systemPrompt: 'sys',
      maxSteps: 1,
    })).toThrow('unexpected taskEvidence service failure')

    const undeclaredContext = {
      scope: new NativeScope(),
      signal: new AbortController().signal,
      require: () => ({}),
      optional(name: string) {
        if (name === 'taskEvidence') throw new Error('test-plugin did not declare optional taskEvidence')
        return undefined
      },
      own: () => {},
    } as unknown as NativeContext
    expect(() => createNativeHeadlessApplication(undeclaredContext, {
      cwd: process.cwd(),
      provider: 'mock',
      model: 'm',
      systemPrompt: 'sys',
      maxSteps: 1,
    })).not.toThrow()
  })
})
