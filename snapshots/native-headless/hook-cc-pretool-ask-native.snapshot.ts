/** Recorded hook-cc-pretool-ask scenario replayed through a Native profile. */
import { existsSync, readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { deriveReplayScript, parseSessionLog } from '@redspark/rsh-llm-replay'
import { JsonlSessionBackend } from '@redspark/rsh-session-persistence-jsonl'
import { assembleNativeScenario, reexportPackage } from '@redspark/rsh-session-snapshot'

const root = fileURLToPath(new URL('../../', import.meta.url))
const scene = join(root, 'snapshots/session/hook-cc-pretool-ask')
// This scenario tracks the current writer, so its committed generation is both the
// replay input and the expected output.
const fixture = join(scene, 'session.v3.jsonl')

it('replays the recorded hook-cc-pretool-ask session through a Native profile', async () => {
  const recorded = parseSessionLog(readFileSync(fixture, 'utf8'))
  const expected = recorded.map(event => event.type).filter(type => type !== 'session')
  const input = recorded.find(event => event.type === 'user/message' && event.data.source.kind === 'user')
  if (input?.type !== 'user/message' || input.data.content[0]?.type !== 'text') throw new Error('hook-cc-pretool-ask: no recorded task')

  const scenario = assembleNativeScenario({
    root,
    scene,
    // The recorded run carried a hooks.json that denies every bash call, so the hook — not
    // the tool body — produces the model-visible refusal.
    workspaceFiles: { 'workspace/hooks.json': 'hooks.json' },
    modules: [
      { name: 'rsh-permission-presets', path: 'rsh/Modules/Official/interaction/permission-presets' },
      { name: 'rsh-session-title', path: 'rsh/Engine/session/session-title' },
      { name: 'rsh-native-approval', path: 'rsh/Modules/Official/interaction/native-approval' },
      { name: 'rsh-native-sandbox-policy', path: 'rsh/Modules/Official/sandbox/native-sandbox-policy' },
      { name: 'rsh-native-session-execution', path: 'rsh/Engine/core/native-session-execution' },
      { name: 'rsh-native-prompt', path: 'rsh/Engine/core/native-prompt' },
      { name: 'rsh-tool-fs', path: 'rsh/Modules/Official/fs/tool-fs' },

      { name: 'rsh-llm-replay', path: 'rsh/Tests/test-support/llm-replay' },
      // The recorded hook is a POSIX shell command, so the shell service must run one.
      { name: 'rsh-bash-local', path: 'rsh/Modules/Official/shell/bash-local' },
      { name: 'rsh-shell-env', path: 'rsh/Modules/Official/shell/shell-env' },
      { name: 'rsh-tool-bash', path: 'rsh/Modules/Official/shell/tool-bash' },
      { name: 'rsh-subprocess', path: 'rsh/Core/subprocess/subprocess' },
      { name: 'rsh-subprocess-local', path: 'rsh/Core/subprocess/subprocess-local' },
    ],
    localPackages: [
      reexportPackage('rsh-llm-replay-native', '@redspark/rsh-llm-replay/native'),
    // The recorded run refused the hook's escalation, so the answerer denies.
    {
      name: 'native-hook-cc-pretool-ask-answerer',
      files: {
        'package.json': JSON.stringify({
          name: 'native-hook-cc-pretool-ask-answerer', version: '0.0.0', type: 'module',
          exports: { './native': './native.mjs', './package.json': './package.json' },
          dsh: { native: { apiVersion: 1, entry: './native', targets: ['host'], requires: ['approval'], optional: [], provides: [] } },
        }),
        'native.mjs': [
          'export const plugin = {',
          "  apiVersion: 1, name: 'native-hook-cc-pretool-ask-answerer', targets: ['host'],",
          "  requires: ['approval'], provides: [],",
          '  resolve: () => context => {',
          "    const approval = context.require('approval')",
          "    context.effect(approval.registerAnswerer(() => 'rejected'))",
          '  },',
          '}',
        ].join('\n'),
      },
    },
      // The loader resolves the exact package name a row declares and requires the manifest
      // name to match it, so the bridge is materialized under its published scoped name.
      {
        name: '@redspark/rsh-hooks-claude-code',
        files: {
          'package.json': JSON.stringify({
            name: '@redspark/rsh-hooks-claude-code', version: '1.0.0', type: 'module',
            exports: { './native': './native.mjs', './package.json': './package.json' },
            dsh: { native: { apiVersion: 1, entry: './native', targets: ['host'], requires: ['shell'],
              optional: ['tools', 'requestContexts', 'activeSessions', 'subagents'], provides: [] } },
          }),
          'native.mjs': "export { plugin } from '@redspark/rsh-hooks-claude-code/native'\n",
        },
      },
    ],
    composeRow: (row, paths) => {
      if (row.id === 'app') {
        return { ...row, config: { cwd: paths.workspace, provider: 'deepseek-official', model: 'deepseek-v4-flash',
          systemPrompt: 'Answer the request.', maxSteps: 3 } }
      }
      if (['code-runtime', 'time-context', 'jobs', 'tool-jobs'].includes(row.id)) return { ...row, disabled: true }
      return row
    },
    model: { plugin: 'rsh-llm-replay-native', config: { file: fixture, script: deriveReplayScript(recorded) } },
    extraRows: (paths) => [
      { id: 'session-execution', plugin: '@redspark/rsh-native-session-execution', scope: 'root' },
      { id: 'permission-presets', plugin: '@redspark/rsh-permission-presets', scope: 'root' },
      { id: 'sandbox-policy', plugin: '@redspark/rsh-native-sandbox-policy', scope: 'root',
        config: { mode: 'danger-full-access', workspaceRoot: paths.workspace } },
      { id: 'session-title', plugin: '@redspark/rsh-session-title', scope: 'root',
        config: { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80 } },
      // The hook asks, so an answerer must exist to refuse it.
      { id: 'approval', plugin: '@redspark/rsh-native-approval', scope: 'root', config: { policy: 'ask' } },
      { id: 'approval-answerer', plugin: 'native-hook-cc-pretool-ask-answerer', scope: 'root' },
      { id: 'files', plugin: '@redspark/rsh-tool-fs', scope: 'root' },
      // The scenario's subject: a config that cannot be parsed registers nothing, so the
      // turn completes with no hook invocation recorded.
      // The recorded hook is a POSIX shell command, so the shell service runs one.
      { id: 'bash-local', plugin: '@redspark/rsh-bash-local', scope: 'root' },
      { id: 'subprocess-local', plugin: '@redspark/rsh-subprocess-local', scope: 'root' },
      // The recorded call names the bash tool; the hook refuses it before any body runs, so
      // no POSIX shell is needed to exercise the refusal.
      { id: 'shell-env', plugin: '@redspark/rsh-shell-env', scope: 'root' },
      { id: 'tool-bash', plugin: '@redspark/rsh-tool-bash', scope: 'root' },
      { id: 'hooks-claude-code', plugin: '@redspark/rsh-hooks-claude-code', scope: 'root',
        config: { configPath: join(paths.workspace, 'hooks.json') } },
    ],
  })
  try {
    await scenario.run(input.data.content[0].text)
    const storage = new JsonlSessionBackend({ root: scenario.paths.sessions, compression: 'none' })
    try {
      const id = (await storage.list())[0]?.header.id
      if (id === undefined) throw new Error('hook-cc-pretool-ask: no persisted Session')
      const reader = await storage.open(id, 'read')
      try {
        const events = (await reader.read()).events
        // The hook escalated the call to approval, and the answerer refused it.
        expect(events.filter(event => event.type === 'hook/invoked')).toMatchObject([
          { data: { point: 'PreToolUse', dialect: 'claude-code', matcher: 'bash' } },
        ])
        expect(events.filter(event => event.type === 'hook/result'))
          .toMatchObject([{ data: { point: 'PreToolUse', decision: 'ask' } }])
        // Native names its approval records under its own event family; the compatibility
        // loop writes approval/asked and approval/decided.
        expect(events.filter(event => event.type === 'native-approval/asked')).toHaveLength(1)
        expect(events.filter(event => event.type === 'native-approval/decided')).toHaveLength(1)
        const results = events.filter(event => event.type === 'tool/result')
        expect(results).toHaveLength(1)
        expect(JSON.stringify(results[0])).toContain('the user rejected tool')

      } finally { await reader.close() }
    } finally { await storage.close() }
  } finally { scenario.dispose() }
})
