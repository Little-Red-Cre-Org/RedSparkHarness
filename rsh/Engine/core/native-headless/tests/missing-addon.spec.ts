/** A fresh Rust Session must fail before its prompt is admitted when the addon cannot load. */
import { readdir } from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as storagePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import { plugin as agentPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as executionPlugin } from '@redspark/rsh-native-session-execution/native'
import { plugin as modelExecutionPlugin } from '@redspark/rsh-native-model-execution/native'
import { plugin as meterPlugin } from '@redspark/rsh-token-meter/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { MockAdapter, textResponse } from '../../../../Tests/test-support/llm-replay/tests/mock-adapter.ts'
import { NativeHeadlessApplication, plugin as appPlugin } from '../src/native.ts'

vi.mock('../src/turn-executor.ts', async () => {
  const actual = await vi.importActual<typeof import('../src/turn-executor.ts')>('../src/turn-executor.ts')
  return {
    ...actual,
    openSelectedTurnController: () => {
      throw new Error('native-headless: Rust turn controller addon is not built')
    },
  }
})

async function sessionLogs(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true, recursive: true })
  return entries.filter(entry => entry.isFile() && entry.name === 'session.v3.jsonl').map(entry => join(entry.parentPath, entry.name))
}

it('refuses a fresh Session before admitting input when the Rust addon is absent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsh-missing-addon-'))
  const scope = new NativeScope()
  const model = new MockAdapter([textResponse('should not run')])
  let app: NativeHeadlessApplication | undefined
  let storage: NativeSessionPersistenceOperations | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'missing-addon-capture', targets: ['host'],
    requires: ['application', 'sessionPersistence'], provides: [],
    resolve: () => (context) => {
      const application = context.require('application')
      if (!(application instanceof NativeHeadlessApplication)) throw new Error('missing native headless')
      app = application
      storage = context.require('sessionPersistence')
    },
  }
  const modelProvider: NativePlugin = {
    apiVersion: 1, name: 'missing-addon-model', targets: ['host'],
    requires: [], provides: ['model'], resolve: () => (context) => { context.provide('model', model) },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: capture, scope, config: undefined },
    { plugin: appPlugin, scope, config: { cwd: root, provider: 'mock', model: 'parent', systemPrompt: 'Parent.', maxSteps: 2 } },
    { plugin: executionPlugin, scope, config: undefined },
    { plugin: agentPlugin, scope, config: undefined },
    { plugin: toolsPlugin, scope, config: undefined },
    { plugin: modelExecutionPlugin, scope, config: undefined },
    { plugin: meterPlugin, scope, config: undefined },
    { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
    { plugin: storagePlugin, scope, config: { root: join(root, 'sessions'), compression: 'none' } },
    { plugin: modelProvider, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (app === undefined || storage === undefined) throw new Error('missing fixture services')
  const prompt = 'MISSING_ADDON_PROMPT_SHOULD_NOT_BE_ADMITTED'
  try {
    await expect(app.run([prompt], new AbortController().signal)).rejects.toThrow(/Rust turn controller addon is not built/u)
    expect(model.requests).toHaveLength(0)
    const logs = await sessionLogs(join(root, 'sessions'))
    const { readFile } = await import('node:fs/promises')
    for (const log of logs) {
      const raw = await readFile(log, 'utf8')
      expect(raw).not.toContain(prompt)
      expect(raw).not.toContain('agent/inbox/spliced')
      expect(raw).not.toContain('turn/start')
      expect(raw).not.toContain('native-turn/executor')
      expect(raw).not.toContain('turn/end')
    }
  } finally {
    await host.stop()
    await rm(root, { recursive: true, force: true })
  }
})
