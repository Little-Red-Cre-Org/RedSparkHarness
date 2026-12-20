import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { MockAdapter, textResponse } from '../../../../Tests/test-support/llm-replay/tests/mock-adapter.ts'
import { createNativeHeadlessApplication, NativeHeadlessApplication, plugin as appPlugin } from '../src/native.ts'

const SNAPSHOT_SHA = '581feaa62c4f55bab1ec9da7fac3b0d46821d0df'
const ORACLE_SHA = createHash('sha256').update('{"catalog":"initial"}\n').digest('hex')

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeGrant(grantsPath: string, workspaceRoot: string): void {
  mkdirSync(join(grantsPath, '..'), { recursive: true })
  writeFileSync(grantsPath, JSON.stringify({
    schemaVersion: 1,
    grants: [{
      workspaceRoot,
      workspaceScope: 'ws_p2fixture01',
      repoSnapshot: SNAPSHOT_SHA,
      goal: 'refresh-observation-order',
      allowedContext: ['exit-code', 'turn-end-kind', 'visible-state-label'],
      assertionRef: { name: 'original-session-before-reselect', version: ORACLE_SHA },
      visibleOn: 'original-session',
      catalogLabel: 'initial',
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
}

describe('native-headless post-task TaskEvidence export', () => {
  it('exports on completed, aborted, and failed turns while isolating export boundary errors', async () => {
    const root = makeTempDir('nh-task-evidence-')
    const workspace = join(root, 'workspace')
    const rshHome = join(root, 'rsh-home')
    mkdirSync(workspace, { recursive: true })
    writeGrant(join(rshHome, 'rsi', 'evidence', 'grants.json'), workspace)

    const scope = new NativeScope()
    const model = new MockAdapter([
      textResponse('headless done'),
      () => { throw new Error('model stream broke') },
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
      { plugin: appPlugin, scope, config: { cwd: workspace, provider: 'mock', model: 'parent', systemPrompt: 'Test.', maxSteps: 2 } },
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
      expect(await app!.run(['complete task'], new AbortController().signal)).toBe(0)
      const samplesDir = join(rshHome, 'rsi', 'evidence', 'samples')
      const files1 = readdirSync(samplesDir)
      expect(files1).toHaveLength(1)
      expect(JSON.parse(readFileSync(join(samplesDir, files1[0]!), 'utf8'))).toMatchObject({
        redacted_result: { turn_end_kind: 'completed', exit_code: 0 },
      })

      // Pre-aborted signal hits 'cause' in settled with signal.aborted = true -> exit_code 130
      const abortedCtrl = new AbortController()
      abortedCtrl.abort({ kind: 'user' })
      await expect(app!.run(['aborted task'], abortedCtrl.signal)).rejects.toThrow()
      const files2 = readdirSync(samplesDir)
      expect(files2).toHaveLength(2)

      // Model error hits 'cause' in settled with signal.aborted = false -> exit_code 1
      await expect(app!.run(['failing task'], new AbortController().signal)).rejects.toThrow('model stream broke')
      const files3 = readdirSync(samplesDir)
      expect(files3).toHaveLength(3)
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
