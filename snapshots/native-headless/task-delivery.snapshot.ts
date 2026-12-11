/** One-shot delivery through the shipped Headless profile and its real sandbox providers. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { probeSupervision } from '@redspark/node-addon-system/landlock-run'
import { parseSessionLog } from '@redspark/rsh-llm-replay'
import { SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import { formatSystemPromptSnapshot, formatToolSchemasSnapshot, normalizedSystemPrompts, normalizedToolSchemas,
  normalizeSessionSnapshot, redactSessionSnapshotIds, reexportPackage, sessionFixtureName } from '@redspark/rsh-session-snapshot'
import { ensureShippedNativeProfile, shippedNativeProfileComposition } from '../../rsh/Programs/CLI/src/native-profile-template.ts'
import { assertWorkspaceOutsideTemp, outsideTempWorkspaceParent } from '../../rsh/Scripts/snapshots/snapshot-workspace-parent.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const scene = join(root, 'snapshots/native-headless/task-delivery')
const filename = sessionFixtureName(0, SESSION_FORMAT_VERSION)
const fixture = join(scene, filename)
const selected = new Set(['app', 'agents', 'tools', 'model-execution', 'prompt', 'storage', 'sandbox-policy',
  'fs', 'policy', 'approval', 'file-tools', 'subprocess', 'sandbox', 'shell-env', 'bash', 'bash-tool', 'jobs', 'tool-jobs'])
const supported = process.platform === 'linux'

function writePlugin(modules: string, name: string, files: Record<string, string>): void {
  const directory = join(modules, name)
  mkdirSync(directory, { recursive: true })
  for (const [file, content] of Object.entries(files)) writeFileSync(join(directory, file), content)
}

type Refusal = 'local-shell' | 'workspace-root' | 'temp-root' | 'overlap' | 'symlink-root' | 'missing-root' | 'file-root' | 'persistent'

const refused: Readonly<Record<Refusal, string>> = {
  'local-shell': 'require a confined foreground bash tool',
  'workspace-root': 'must be disjoint',
  'temp-root': 'must be disjoint',
  overlap: 'must be disjoint',
  'symlink-root': 'requires an existing canonical directory',
  'missing-root': 'additionalWritableRoots cannot resolve',
  'file-root': 'requires an existing canonical directory',
  persistent: 'require a confined foreground bash tool',
}

async function exercise(approve: boolean, enabled = true, refusal?: Refusal, landlock = false,
  endpoint?: 'drain-false' | 'drain-reject' | 'cancel-drain' | 'sigterm' | 'resume'): Promise<void> {
  const base = mkdtempSync(join(realpathSync.native(outsideTempWorkspaceParent()), '.dsh-delivery-'))
  try {
    assertWorkspaceOutsideTemp(base)
    const home = join(base, 'home')
    const workspace = join(base, 'work')
    const delivery = join(base, 'delivery')
    const outside = join(base, 'outside')
    for (const dir of [workspace, delivery, outside]) mkdirSync(dir)
    symlinkSync(outside, join(delivery, 'escape'), 'dir')
    writeFileSync(join(outside, 'existing.txt'), 'outside\n')
    const extra = join(delivery, 'nested')
    mkdirSync(extra)
    const writable = {
      'workspace-root': [workspace], 'temp-root': [realpathSync.native(tmpdir())], overlap: [delivery, extra],
      'symlink-root': [join(delivery, 'escape')], 'missing-root': [join(delivery, 'nonexistent')],
      'file-root': [join(outside, 'existing.txt')], 'local-shell': [delivery], persistent: [delivery],
    }
    ensureShippedNativeProfile('native-headless', home)
    const modules = join(home, 'profiles/native-headless/node_modules')
    const replay = reexportPackage('delivery-replay', pathToFileURL(join(root, 'rsh/Tests/test-support/llm-replay/lib/native.js')).href)
    writePlugin(modules, replay.name, replay.files)
    const answerer = 'delivery-fixture-approval'
    const drainFault = endpoint === 'drain-false' || endpoint === 'drain-reject' || endpoint === 'cancel-drain'
    const interrupt = endpoint === 'sigterm'
    if (drainFault || interrupt) {
      const local = pathToFileURL(join(root, 'rsh/Core/subprocess/subprocess-local/lib/native.js')).href
      const manifest = { apiVersion: 1, targets: ['host'], requires: [], optional: [], provides: ['subprocess', 'childConnection'] }
      writePlugin(modules, 'delivery-fixture-drain', {
        'package.json': JSON.stringify({ name: 'delivery-fixture-drain', version: '0.0.0', type: 'module',
          exports: { './native': './native.mjs', './package.json': './package.json' }, dsh: { native: { ...manifest, entry: './native' } } }),
        'native.mjs': `import { plugin as local } from ${JSON.stringify(local)};
          export const plugin = { ...local, name: 'delivery-fixture-drain',
            resolve: input => context => local.resolve(input)({ ...context, provide(key, service) {
              context.provide(key, key === 'subprocess' ? {
                resolveExecutable: service.resolveExecutable.bind(service),
                spawnTerminal: service.spawnTerminal.bind(service),
                spawn(spec) {
                  const handle = service.spawn(${interrupt ? `{
                    ...spec, stdio: { ...spec.stdio, stdout: { ...spec.stdio.stdout, onData(chunk) {
                      if (chunk.toString().includes('writes confined')) process.kill(process.pid, 'SIGTERM')
                    } } }
                  }` : 'spec'})
                  ${interrupt ? 'return handle' : ''}
                  return { ...handle, async waitForExit(signal) {
                    await handle.waitForExit(signal)
                    ${endpoint === 'cancel-drain' ? "process.kill(process.pid, 'SIGINT'); await new Promise(resolve => setImmediate(resolve));" : ''}
                    ${endpoint === 'drain-reject' ? "throw new Error('fixture drain rejected')" : 'return false'}
                  } }
                }
              } : service)
            } })
          }`,
      })
    }
    if (approve) {
      writePlugin(modules, answerer, {
        'package.json': JSON.stringify({ name: answerer, version: '0.0.0', type: 'module',
          exports: { './native': './native.mjs', './package.json': './package.json' },
          dsh: { native: { apiVersion: 1, entry: './native', targets: ['host'], requires: ['approval'], optional: [], provides: [] } } }),
        'native.mjs': `export const plugin = { apiVersion: 1, name: '${answerer}', targets: ['host'], requires: ['approval'], provides: [],
          resolve: () => context => {
            context.effect(context.require('approval').registerAnswerer(() => 'allowed-once'))
          }
        }`,
      })
    }
    const appConfig = { cwd: workspace, provider: 'fixture', model: 'delivery', systemPrompt: 'Execute the delivery task.', maxSteps: 4 }
    const shellFile = join(delivery, 'shell.txt')
    const fsFile = join(delivery, 'file.txt')
    const missing = join(delivery, 'missing.txt')
    const alias = join(delivery, 'escape/existing.txt')
    const patch = join(base, 'delivery.patch.json')
    const path = join(base, 'bin')
    if (landlock) {
      mkdirSync(path)
      writeFileSync(join(path, 'bwrap'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    }
    const minimal = refusal === 'persistent' ? new Set(['agent-presets', 'preset-minimal', 'persona-minimal',
      'minimal-terminals', 'minimal-terminal-bash', 'minimal-persistent-bash']) : new Set<string>()
    const overlay = {
      formatVersion: 1,
      installations: [
        ...shippedNativeProfileComposition(home, 'native-headless').installations
          .filter(row => !selected.has(row.id) && !minimal.has(row.id)).map(row => ({ id: row.id, disabled: true })),
        ...refusal === 'local-shell' ? [
          { id: 'bash', disabled: true },
          { id: 'local-shell', plugin: '@redspark/rsh-bash-local', scope: 'root' },
        ] : [],
        ...refusal === 'persistent' ? [
          { id: 'preset-minimal', config: { id: 'delivery-persistent', name: 'Delivery persistent', allowedTools: ['bash'], compaction: false } },
        ] : [],
        ...drainFault || interrupt ? [
          { id: 'subprocess', disabled: true },
          { id: 'drain-fault', plugin: 'delivery-fixture-drain', scope: 'root' },
        ] : [],
        ...endpoint === 'resume' ? [
          { id: 'suppress-context', plugin: '@redspark/rsh-native-persona', scope: 'root',
            config: { prefix: appConfig.systemPrompt, suffix: '', complete: true, includeRuntimeContext: false } },
        ] : [],
        { id: 'tools', config: { mode: 'native' } },
        { id: 'app', config: {
          ...appConfig,
          ...drainFault ? { reportRunResult: true } : {},
          ...enabled ? { additionalWritableRoots: refusal === undefined ? [delivery] : writable[refusal],
            requiredOutputPaths: approve ? [shellFile, fsFile] : [shellFile, fsFile, missing, alias, delivery] } : {},
        } },
        { id: 'replay', plugin: replay.name, scope: 'root', config: { file: fixture } },
        ...approve ? [{ id: 'fixture-approval', plugin: answerer, scope: 'root' }] : [],
      ],
    }
    writeFileSync(patch, JSON.stringify(overlay))
    const recorded = parseSessionLog(readFileSync(fixture, 'utf8'))
    const input = recorded.find(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (input?.type !== 'user/message' || input.data.content[0]?.type !== 'text') throw new Error('task-delivery: missing recorded task')
    const launch = (args: readonly string[]) => execa(process.execPath, [
      '--import', pathToFileURL(join(root, 'rsh/Programs/CLI/tests/fixtures/deny-cordis-import.mjs')).href,
      join(root, 'rsh/Programs/CLI/lib/bin.js'), '--profile', 'native-headless', '--patch', patch,
      ...args,
    ], {
      env: { RSH_HOME: home, ...landlock ? { PATH: path + delimiter + (process.env.PATH ?? '') } : {} },
      reject: false, timeout: 30_000,
    })
    const child = await launch([...refusal === 'persistent' ? ['--preset', 'delivery-persistent'] : [], input.data.content[0].text])
    expect(child.signal, child.stderr).toBeUndefined()
    if (refusal !== undefined) {
      expect(child.exitCode).toBe(1)
      expect(child.stdout).toBe('')
      expect(child.stderr).toContain(refused[refusal])
      expect(existsSync(shellFile)).toBe(false)
      const sessions = join(home, 'sessions')
      if (existsSync(sessions)) {
        for (const name of readdirSync(sessions, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith(filename))) {
          expect(readFileSync(join(sessions, name), 'utf8')).not.toContain('"type":"request/header"')
        }
      }
      return
    }
    if (drainFault) {
      expect(child.exitCode, child.stderr).toBeGreaterThan(0)
      expect(child.stdout).toBe('')
      expect(child.stderr).toContain('HEADLESS_PROCESS_DRAIN_FAILED')
      expect(child.stderr).not.toContain('HEADLESS_DELIVERY_INCOMPLETE')
      const report = child.stderr.split('\n').find(line => line.startsWith('{"code":"HEADLESS_RUN_RESULT"'))
      expect(report === undefined ? undefined : JSON.parse(report)).toMatchObject({
        exitCode: child.exitCode, cleanup: { additionalRootProcesses: 'failed' }, requiredOutputs: { status: 'skipped' },
      })
      expect(existsSync(shellFile)).toBe(true)
      return
    }
    if (interrupt) {
      expect(child.exitCode, child.stderr).toBe(143)
      expect(child.stdout).toBe('')
      expect(child.stderr).not.toContain('HEADLESS_DELIVERY_INCOMPLETE')
      return
    }
    expect(child.exitCode, child.stderr).toBe(enabled && !approve ? 1 : 0)
    expect(child.stdout).toBe('Delivery attempt finished.')
    if (enabled) expect(readFileSync(shellFile, 'utf8')).toBe(readFileSync(join(scene, 'delivery.expected/shell.txt'), 'utf8'))
    else expect(existsSync(shellFile)).toBe(false)
    if (enabled) expect(readFileSync(fsFile, 'utf8')).toBe(readFileSync(join(scene, 'delivery.expected/file.txt'), 'utf8'))
    else expect(existsSync(fsFile)).toBe(false)
    expect(readdirSync(outside)).toEqual(['existing.txt'])
    expect(readFileSync(join(outside, 'existing.txt'), 'utf8')).toBe('outside\n')
    expect(existsSync(join(delivery, 'background.txt'))).toBe(false)
    const diagnostics = child.stderr.split('\n').filter(line => line.startsWith('{"code":"HEADLESS_')).map(line => JSON.parse(line) as unknown)
    expect(diagnostics).toEqual(enabled && !approve ? [
      { code: 'HEADLESS_APPROVAL_UNAVAILABLE', count: 2 },
      { code: 'HEADLESS_DELIVERY_INCOMPLETE', outputs: [
        { path: missing, reason: 'missing' },
        { path: alias, reason: 'non-canonical' }, { path: delivery, reason: 'not-regular-file' },
      ] },
    ] : [])

    const sessions = join(home, 'sessions')
    const stored = readdirSync(sessions, { recursive: true, encoding: 'utf8' }).find(name => name.endsWith(filename))
    if (stored === undefined) throw new Error('task-delivery: no settled Session')
    const raw = readFileSync(join(sessions, stored), 'utf8')
    if (endpoint === 'resume') {
      expect(raw).toContain('sandbox:one-shot-writable-roots')
      const { id } = JSON.parse(raw.slice(0, raw.indexOf('\n'))) as { id: string }
      writeFileSync(patch, JSON.stringify({ ...overlay, installations: overlay.installations.map(row =>
        row.id === 'app' ? { id: 'app', config: appConfig } : row) }))
      const resumed = await launch(['--resume', id, 'Resume delivery.'])
      expect(resumed.exitCode, resumed.stderr).toBe(1)
      expect(resumed.stdout).toBe('')
      expect(resumed.stderr).toContain('expired one-shot writable roots cannot be resumed')
      expect(readFileSync(join(sessions, stored), 'utf8')).toBe(raw)
      return
    }
    const events = parseSessionLog(raw)
    const results = events.filter(event => event.type === 'tool/result')
    expect(results).toHaveLength(7)
    if (enabled) expect(JSON.stringify(results[0])).toContain('writes confined')
    if (enabled) {
      expect(results[1]?.data.message.content[0]).toMatchObject({ isError: false })
      expect(JSON.stringify(results[4])).toContain('background jobs are unavailable with one-shot writable roots')
      expect(results[5]?.data.message.content[0]).toMatchObject({ isError: false })
    }
    expect(JSON.stringify(results[6])).toContain('FS_SANDBOX_DENIED')
    if (approve) {
      if (!enabled) expect(JSON.stringify(results[1])).toContain('FS_SANDBOX_DENIED')
      for (const failed of results.slice(2, 4)) expect(JSON.stringify(failed)).toContain('FS_SANDBOX_DENIED')
    }
    if (!enabled || approve || landlock) return
    const context = { cwd: base, sessionIds: [] }
    const [prompt, ...otherPrompts] = normalizedSystemPrompts(raw, context)
    const [schemas, ...otherSchemas] = normalizedToolSchemas(raw, context)
    if (prompt === undefined || schemas === undefined) throw new Error('task-delivery: missing model header')
    const projected = redactSessionSnapshotIds([raw])[0] ?? raw
    const outputs = {
      [fixture]: normalizeSessionSnapshot(projected, context, { identityMode: 'preserve' }),
      [join(scene, 'system-prompt.expected.md')]: formatSystemPromptSnapshot(prompt, otherPrompts),
      [join(scene, 'tool-schemas.expected.json')]: formatToolSchemasSnapshot(schemas, otherSchemas),
    }
    for (const [path, value] of Object.entries(outputs)) {
      if (process.env.RSH_SNAPSHOT === 'refresh') writeFileSync(path, value)
      else expect(value).toBe(readFileSync(path, 'utf8'))
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

it.skipIf(!supported)('reports missing Headless delivery and unavailable approval while preserving the answer', async () => {
  await exercise(false)
})

it.skipIf(!supported)('matches filesystem and shell grants and denies outside and symlink writes through dsh', async () => {
  await exercise(true)
})

it.skipIf(!supported)('uses the previous CLI exit and denies the extra path without a delivery patch', async () => {
  await exercise(true, false)
})

it.skipIf(!supported).each(Object.keys(refused) as Refusal[])('refuses %s before admitting a model request', async (kind) => {
  await exercise(false, true, kind)
})

it.skipIf(!supported || !probeSupervision())('enforces one-shot delivery with the live supervised Landlock fallback', async () => {
  await exercise(false, true, undefined, true)
})

it.skipIf(!supported || !probeSupervision())('exits nonzero on SIGTERM during supervised Landlock delivery', async () => {
  await exercise(false, true, undefined, true, 'sigterm')
})

it.skipIf(!supported).each(['drain-false', 'drain-reject', 'cancel-drain'] as const)('fails CLI delivery on %s before printing output results', async (fault) => {
  await exercise(false, true, undefined, false, fault)
})

it.skipIf(!supported)('records grants despite prompt suppression and refuses a cold resume without them', async () => {
  await exercise(false, true, undefined, false, 'resume')
})
