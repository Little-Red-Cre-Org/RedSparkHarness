/** Shipped Headless checks and repair under the original Session owner. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { delimiter, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { probeSupervision } from '@redspark/node-addon-system/landlock-run'
import { parseSessionLog } from '@redspark/rsh-llm-replay'
import { captureExpectedWorkspaceSnapshot, captureWorkspaceSnapshot, formatSystemPromptSnapshot, formatToolSchemasSnapshot,
  normalizeSessionSnapshot, normalizedSystemPrompts, normalizedToolSchemas, redactSessionSnapshotIds, reexportPackage } from '@redspark/rsh-session-snapshot'
import { ensureShippedNativeProfile, shippedNativeProfileComposition } from '../../rsh/Programs/CLI/src/native-profile-template.ts'
import { outsideTempWorkspaceParent } from '../../rsh/Scripts/snapshots/snapshot-workspace-parent.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const scene = join(root, 'snapshots/native-headless/delivery-checks')
const filename = 'session.v3.jsonl'
const fixture = join(scene, filename)
const selected = new Set(['app', 'agents', 'tools', 'model-execution', 'prompt', 'storage', 'sandbox-policy',
  'fs', 'policy', 'approval', 'subprocess', 'sandbox', 'bash', 'file-tools'])
const supported = process.platform === 'linux' && probeSupervision()
const bwrapSupported = process.platform === 'linux' && spawnSync('bwrap',
  ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent', '--', 'true'],
  { timeout: 5_000, stdio: 'ignore' }).status === 0
const cases = ['repair', 'exhausted', 'checker-error', 'grant', 'still-failed', 'preset', 'cwd-swap', 'write-root-swap', 'materialized-root'] as const

async function exercise(mode: typeof cases[number] | 'bwrap-timeout'): Promise<void> {
  const base = mkdtempSync(join(realpathSync.native(outsideTempWorkspaceParent()), '.dsh-checks-'))
  try {
    const home = join(base, 'home')
    const workspace = join(base, 'work')
    const grant = join(base, 'grant')
    const bin = join(base, 'bin')
    const writeAlias = join(base, 'write-root')
    const artifacts = mode === 'materialized-root' ? 'artifacts/' : ''
    for (const path of [workspace, grant, bin]) mkdirSync(path)
    if (mode !== 'bwrap-timeout') writeFileSync(join(bin, 'bwrap'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    ensureShippedNativeProfile('native-headless', home)
    const replay = reexportPackage('delivery-checks-replay',
      pathToFileURL(join(root, 'rsh/Tests/test-support/llm-replay/lib/native.js')).href)
    const mod = join(home, 'profiles/native-headless/node_modules', replay.name)
    mkdirSync(mod, { recursive: true })
    for (const [name, data] of Object.entries(replay.files)) writeFileSync(join(mod, name), data)
    const swap = mode === 'cwd-swap' || mode === 'write-root-swap'
    const swapPlugin = 'delivery-checks-fixture-swap'
    if (swap) {
      if (mode === 'write-root-swap') symlinkSync(workspace, writeAlias, 'dir')
      const swapsWriteRoot = mode === 'write-root-swap'
      const manifest = { apiVersion: 1, targets: ['host'], requires: swapsWriteRoot ? ['subprocess', 'sandbox', 'sandboxPolicy'] : [],
        optional: [], provides: swapsWriteRoot ? ['shell'] : [] }
      const directory = join(home, 'profiles/native-headless/node_modules', swapPlugin)
      mkdirSync(directory)
      writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: swapPlugin, version: '0.0.0', type: 'module',
        exports: { './native': './native.mjs', './package.json': './package.json' }, dsh: { native: { ...manifest, entry: './native' } } }))
      const bash = pathToFileURL(join(root, 'rsh/Modules/Official/shell/bash-sandbox/lib/native.js')).href
      const source = swapsWriteRoot ? `import { symlinkSync, unlinkSync } from 'node:fs'
        import { plugin as sandbox } from ${JSON.stringify(bash)}
        export const plugin = { ...sandbox, name: '${swapPlugin}', resolve: input => context =>
          sandbox.resolve(input)({ ...context, provide(key, shell) {
            context.provide(key, {
              sandboxMode: shell.sandboxMode,
              resolve: shell.resolve.bind(shell),
              async run(spec) {
                const result = await shell.run(spec)
                unlinkSync(${JSON.stringify(writeAlias)})
                symlinkSync(${JSON.stringify(grant)}, ${JSON.stringify(writeAlias)}, 'dir')
                return result
              },
            })
          } })
        }
      ` : `import { mkdirSync, renameSync } from 'node:fs'
        export const plugin = { ...${JSON.stringify(manifest)}, name: '${swapPlugin}',
          resolve: () => context => {
            context.on('turn/stopping', () => {
              renameSync(${JSON.stringify(workspace)}, ${JSON.stringify(join(base, 'moved'))})
              mkdirSync(${JSON.stringify(workspace)})
            })
          }
        }
      `
      writeFileSync(join(directory, 'native.mjs'), source)
    }
    const command = mode === 'bwrap-timeout' ? 'sleep 10 & wait'
      : mode === 'checker-error' ? 'exit 2' : mode === 'still-failed' ? 'exit 1'
      : "test -z \"${DSH_FIXTURE_NOTE-}\" || exit 2; test -f " + artifacts + "result.json || { printf 'Create the inventory JSON'; exit 1; }"
    const patch = join(base, 'app.patch.json')
    const log = readFileSync(fixture, 'utf8')
    let replayPath = fixture
    if (artifacts.length > 0) {
      replayPath = join(base, filename)
      writeFileSync(replayPath, log.replaceAll(/invalid\.txt|result\.json|items\.csv/g, name => artifacts + name))
    }
    if (mode === 'grant') {
      type ReplayRow = {
        type: string; data?: { turn?: number; step?: number; message?: { content: unknown[] };
          stream?: { type: string; time: number; chunk: object }[] }
      }
      const events = log.trimEnd().split('\n').map(line => JSON.parse(line) as ReplayRow)
      const repair = events.find(event => event.type === 'assistant/message' && event.data?.turn === 2 && event.data.step === 1)?.data
      if (repair?.message === undefined || repair.stream === undefined) throw new Error('delivery-checks: missing repair tool calls')
      const block = { type: 'tool-call', id: 'check_fixture_granted', name: 'write',
        arguments: JSON.stringify({ file_path: '../grant/repair.txt', content: 'Written in the repair turn.' }) }
      const index = repair.message.content.length
      repair.message.content.push(block)
      repair.stream.splice(-1, 0,
        { type: 'chunk', time: 0, chunk: { type: 'block-start', index, blockType: 'tool-call' } },
        { type: 'chunk', time: 0, chunk: { type: 'block-end', index, block } })
      const end = events.findIndex(event => event.type === 'step/end' && event.data?.turn === 2 && event.data.step === 1)
      const call = { type: 'tool/call', data: { turn: 2, step: 1, callId: block.id, name: block.name, arguments: block.arguments } }
      const result = { type: 'tool/result', surfaceOp: 'append', data: { turn: 2, step: 1, message: {
        id: '{{message:99}}', role: 'user', source: { kind: 'tool', callId: block.id },
        content: [{ type: 'tool-result', toolCallId: block.id, content: [{ type: 'text', text: 'Written.' }], isError: false }],
      } } }
      events.splice(end, 0, call, result)
      replayPath = join(base, filename)
      writeFileSync(replayPath, events.map(event => JSON.stringify(event)).join('\n') + '\n')
    }
    const input = parseSessionLog(log).find(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (input?.type !== 'user/message' || input.data.content[0]?.type !== 'text') throw new Error('delivery-checks: missing task')
    writeFileSync(patch, JSON.stringify({
      formatVersion: 1,
      installations: [
        ...shippedNativeProfileComposition(home, 'native-headless').installations
          .filter(row => mode === 'write-root-swap' && row.id === 'bash'
            || !selected.has(row.id) && !(mode === 'cwd-swap' && row.id === 'session-execution')
              && !(mode === 'preset' && ['agent-presets', 'preset-standard', 'preset-creation'].includes(row.id)))
          .map(row => ({ id: row.id, disabled: true })),
        { id: 'app', config: { cwd: workspace, provider: 'fixture', model: 'delivery', systemPrompt: 'Produce the requested artifacts.',
          maxSteps: mode === 'exhausted' ? 2 : 4, allowWorkspaceFileMutations: true, reportRunResult: true,
          ...mode === 'write-root-swap' ? { workspaceWriteRoot: writeAlias } : {},
          ...mode === 'materialized-root' ? { workspaceWriteRoot: join(workspace, 'artifacts') } : {},
          ...mode === 'grant' ? { additionalWritableRoots: [grant] } : {},
          deliveryChecks: [
            { id: 'inventory', kind: 'json', path: artifacts + 'result.json', requiredKeys: ['items'] },
            { id: 'rows', kind: 'csv', path: artifacts + 'items.csv', requiredColumns: ['name', 'quantity'] },
            { id: 'contract', kind: 'command', command, timeoutMs: mode === 'bwrap-timeout' ? 250 : 5_000 },
          ] } },
        { id: 'tools', config: { mode: 'native' } },
        { id: 'approval', config: { policy: 'ask' } },
        { id: 'replay', plugin: replay.name, scope: 'root', config: { file: replayPath } },
        ...swap ? [{ id: 'swap', plugin: swapPlugin, scope: 'root' }] : [],
      ],
    }))
    const child = await execa(process.execPath, [
      '--import', pathToFileURL(join(root, 'rsh/Programs/CLI/tests/fixtures/deny-cordis-import.mjs')).href,
      join(root, 'rsh/Programs/CLI/lib/bin.js'), '--profile', 'native-headless', '--patch', patch,
      ...mode === 'preset' ? ['--preset', 'creation'] : [], input.data.content[0].text,
    ], { env: { RSH_HOME: home, PATH: bin + delimiter + (process.env.PATH ?? ''), DSH_FIXTURE_NOTE: 'fixture-private' },
      reject: false, timeout: 30_000 })
    if (swap) {
      expect(child.exitCode, child.stderr).toBe(1)
      expect(child.stderr).toContain(`delivery ${mode === 'cwd-swap' ? 'workspace' : 'workspaceWriteRoot'} changed during the invocation`)
      const sessions = join(home, 'sessions')
      const stored = readdirSync(sessions, { recursive: true, encoding: 'utf8' }).find(name => name.endsWith(filename))
      if (stored === undefined) throw new Error('delivery-checks: missing interrupted Session')
      const events = parseSessionLog(readFileSync(join(sessions, stored), 'utf8'))
      expect(events.filter(event => event.type === 'assistant/message' && event.data.turn === 2)).toEqual([])
      expect(existsSync(join(workspace, 'result.json'))).toBe(false)
      return
    }
    const repaired = mode === 'repair' || mode === 'grant' || mode === 'still-failed' || mode === 'preset' || mode === 'materialized-root'
    expect(child.exitCode, child.stderr).toBe(repaired && mode !== 'still-failed' ? 0 : 1)
    const result = child.stderr.split('\n').find(line => line.startsWith('{"code":"HEADLESS_RUN_RESULT"'))
    expect(result).toBeDefined()
    expect(JSON.parse(result ?? '')).toMatchObject({ deliveryChecks: {
      repairCount: repaired ? 1 : 0,
      attempts: [expect.objectContaining({ attempt: 1, id: 'inventory', status: 'failed' }),
        expect.objectContaining({ attempt: 1, id: 'rows', status: 'failed' }),
        expect.objectContaining({ attempt: 1, id: 'contract',
          status: mode === 'checker-error' || mode === 'bwrap-timeout' ? 'error' : 'failed',
          ...mode === 'bwrap-timeout' ? { reason: 'timeout' } : {} }),
        ...repaired ? ['inventory', 'rows', 'contract'].map(id => expect.objectContaining({
          attempt: 2, id, status: id === 'contract' && mode === 'still-failed' ? 'failed' : 'passed',
        })) : []],
      agentEnds: repaired ? [{ turn: 1, reason: 'completed' }, { turn: 2, reason: 'completed' }] : [{ turn: 1, reason: 'completed' }],
    } })
    expect(result).not.toContain('Create the inventory JSON')
    expect(result).not.toContain('fixture-private')
    const sessions = join(home, 'sessions')
    const stored = readdirSync(sessions, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith(filename))
    expect(stored).toHaveLength(1)
    const raw = readFileSync(join(sessions, stored[0] ?? ''), 'utf8')
    if (!repaired) {
      expect(raw).not.toContain('Delivery checks requested a repair')
      expect(existsSync(join(workspace, 'result.json'))).toBe(false)
      return
    }
    expect(raw).toContain('Delivery checks requested a repair')
    if (mode !== 'still-failed') expect(raw).toContain('Create the inventory JSON')
    const expected = await captureExpectedWorkspaceSnapshot(join(scene, 'workspace.expected'))
    expect(await captureWorkspaceSnapshot(workspace)).toEqual(expected.map(entry => ({ ...entry, path: artifacts + entry.path })))
    if (mode === 'grant') {
      expect(raw).toContain('sandbox:one-shot-writable-roots')
      expect(readFileSync(join(grant, 'repair.txt'), 'utf8')).toBe('Written in the repair turn.')
      return
    }
    if (mode === 'still-failed' || mode === 'materialized-root') return
    if (mode === 'preset') {
      expect(JSON.parse(raw.slice(0, raw.indexOf('\n')))).toMatchObject({ agentPreset: 'creation' })
      return
    }
    const context = { cwd: base, sessionIds: [] }
    const [prompt, ...otherPrompts] = normalizedSystemPrompts(raw, context)
    const [schemas, ...otherSchemas] = normalizedToolSchemas(raw, context)
    if (prompt === undefined || schemas === undefined) throw new Error('delivery-checks: missing model header')
    const projected = redactSessionSnapshotIds([raw])[0] ?? raw
    const outputs = {
      [fixture]: normalizeSessionSnapshot(projected, context, { identityMode: 'preserve' }),
      [join(scene, 'system-prompt.expected.md')]: formatSystemPromptSnapshot(prompt, otherPrompts),
      [join(scene, 'tool-schemas.expected.json')]: formatToolSchemasSnapshot(schemas, otherSchemas),
    }
    for (const [name, contents] of Object.entries(outputs)) {
      if (process.env.RSH_SNAPSHOT === 'refresh') writeFileSync(name, contents)
      else expect(contents).toBe(readFileSync(name, 'utf8'))
    }
  } finally { rmSync(base, { recursive: true, force: true }) }
}

it.skipIf(!supported).each(cases)('runs Headless delivery checks and handles %s', exercise)
it.skipIf(!bwrapSupported)('reports a real Bubblewrap checker deadline as a timeout', () => exercise('bwrap-timeout'))
