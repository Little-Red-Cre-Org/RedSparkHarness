/** Workspace file approval through a trusted patch to the shipped Headless profile. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { parseSessionLog } from '@redspark/rsh-llm-replay'
import { SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import { captureExpectedWorkspaceSnapshot, captureWorkspaceSnapshot, formatSystemPromptSnapshot, formatToolSchemasSnapshot,
  normalizeSessionSnapshot, normalizedSystemPrompts, normalizedToolSchemas, redactSessionSnapshotIds, reexportPackage,
  sessionFixtureName } from '@redspark/rsh-session-snapshot'
import { ensureShippedNativeProfile, shippedNativeProfileComposition } from '../../rsh/Programs/CLI/src/native-profile-template.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const scene = join(root, 'snapshots/native-headless/workspace-file-approval')
const filename = sessionFixtureName(0, SESSION_FORMAT_VERSION)
const fixture = join(scene, filename)
const selected = new Set(['app', 'agents', 'tools', 'model-execution', 'prompt', 'storage', 'sandbox-policy',
  'fs', 'policy', 'approval', 'file-tools'])

async function exercise(mode: 'enabled' | 'narrow' | 'default' | 'never' | 'deny' | 'read-only' | 'resume' | 'invalid' | 'unconfined'): Promise<void> {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), 'dsh-workspace-approval-'))
  try {
    const workspace = join(base, 'work')
    const home = join(base, 'home')
    const outside = join(base, 'outside')
    cpSync(join(scene, 'workspace'), workspace, { recursive: true, verbatimSymlinks: true })
    mkdirSync(outside)
    mkdirSync(join(workspace, '.git'))
    symlinkSync('..', join(workspace, '.git/workspace-link'), 'dir')
    const capture = () => captureWorkspaceSnapshot(workspace, { ignoredRootEntries: ['.git'] })
    const seed = await capture()
    const log = readFileSync(fixture, 'utf8')
    const input = parseSessionLog(log).find(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (input?.type !== 'user/message' || input.data.content[0]?.type !== 'text') throw new Error('workspace-file-approval: missing task')
    const replayFile = join(base, filename)
    writeFileSync(replayFile, log.replaceAll('{{cwd}}', base))
    ensureShippedNativeProfile('native-headless', home)
    const replay = reexportPackage('workspace-approval-replay',
      pathToFileURL(join(root, 'rsh/Tests/test-support/llm-replay/lib/native.js')).href)
    const writePlugin = (name: string, files: Record<string, string>) => {
      const module = join(home, 'profiles/native-headless/node_modules', name)
      mkdirSync(module, { recursive: true })
      for (const [file, contents] of Object.entries(files)) writeFileSync(join(module, file), contents)
    }
    writePlugin(replay.name, replay.files)
    const deny = 'workspace-approval-deny'
    if (mode === 'deny') {
      const manifest = { apiVersion: 1, targets: ['host'], requires: ['tools'], optional: [], provides: [] }
      writePlugin(deny, {
        'package.json': JSON.stringify({ name: deny, version: '0.0.0', type: 'module',
          exports: { './native': './native.mjs', './package.json': './package.json' }, dsh: { native: { ...manifest, entry: './native' } } }),
        'native.mjs': `export const plugin = {
          ...${JSON.stringify(manifest)}, name: '${deny}', resolve: () => context => {
            context.effect(context.require('tools').interceptBeforeCall(async () => ({
              kind: 'deny', reason: 'Workspace writes denied by policy.'
            }), context.scope))
          }
        }`,
      })
    }
    const systemPrompt = 'Use the requested file tools and report the outcome.'
    const patch = join(base, 'workspace-approval.patch.json')
    writeFileSync(patch, JSON.stringify({
      formatVersion: 1,
      installations: [
        ...shippedNativeProfileComposition(home, 'native-headless').installations
          .filter(row => !selected.has(row.id) || mode === 'unconfined' && row.id === 'fs')
          .map(row => ({ id: row.id, disabled: true })),
        { id: 'app', config: { cwd: workspace, provider: 'fixture', model: 'delivery', systemPrompt,
          ...mode === 'narrow' ? { workspaceWriteRoot: join(workspace, 'artifacts') } : {},
          ...mode === 'default' ? {} : { allowWorkspaceFileMutations: mode === 'invalid' ? 'true' : true } } },
        ...mode === 'unconfined' ? [{ id: 'unconfined', plugin: '@redspark/rsh-fs-local', scope: 'root' }] : [],
        { id: 'tools', config: { mode: 'native' } },
        { id: 'sandbox-policy', config: { mode: mode === 'read-only' ? mode : 'workspace-write', workspaceRoot: workspace } },
        { id: 'approval', config: { policy: mode === 'never' ? mode : 'ask' } },
        { id: 'suppress-context', plugin: '@redspark/rsh-native-persona', scope: 'root',
          config: { prefix: systemPrompt, suffix: '', complete: true, includeRuntimeContext: false } },
        { id: 'replay', plugin: replay.name, scope: 'root', config: { file: replayFile } },
        ...mode === 'deny' ? [{ id: 'deny', plugin: deny, scope: 'root' }] : [],
      ],
    }))
    const launch = (args: readonly string[]) => execa(process.execPath, [
      '--import', pathToFileURL(join(root, 'rsh/Programs/CLI/tests/fixtures/deny-cordis-import.mjs')).href,
      join(root, 'rsh/Programs/CLI/lib/bin.js'), '--profile', 'native-headless', '--patch', patch, ...args,
    ], { env: { RSH_HOME: home }, reject: false, timeout: 30_000 })
    const child = await launch([input.data.content[0].text])
    if (mode === 'invalid' || mode === 'unconfined') {
      expect(child.exitCode).toBe(1)
      expect(child.stderr).toContain(mode === 'invalid' ? 'allowWorkspaceFileMutations must be a boolean'
        : 'allowWorkspaceFileMutations requires a confined filesystem with descriptor-bound publication')
      expect(await capture()).toEqual(seed)
      return
    }
    expect(child.exitCode, child.stderr).toBe(0)
    expect(child.stdout).toBe('Workspace file attempts finished.')
    expect(readdirSync(outside)).toEqual([])
    expect(readdirSync(join(workspace, '.git'))).toEqual(['workspace-link'])
    const sessions = join(home, 'sessions')
    const sessionPath = readdirSync(sessions, { recursive: true, encoding: 'utf8' }).find(name => name.endsWith(filename))
    if (sessionPath === undefined) throw new Error('workspace-file-approval: no settled Session')
    const stored = join(sessions, sessionPath)
    const raw = readFileSync(stored, 'utf8')
    const events = parseSessionLog(raw)
    const enabled = mode === 'enabled' || mode === 'resume'
    const narrow = mode === 'narrow'
    const results = events.filter(event => event.type === 'tool/result').map(event => event.data.message.content[0])
    expect(results).toHaveLength(10)
    for (const [index, result] of results.entries()) {
      const allowed = enabled && (index < 3 || index === 9) || narrow && index < 2
      expect(result).toMatchObject({ isError: !allowed })
    }
    const decisions = events.filter(event => event.type === 'native-approval/decided')
    if (enabled || narrow) {
      const requests = enabled ? 6 : 8
      expect(decisions).toHaveLength(requests)
      expect(decisions.every(event => event.data.outcome === 'unavailable')).toBe(true)
      expect(child.stderr).toContain(`{"code":"HEADLESS_APPROVAL_UNAVAILABLE","count":${requests}}`)
      expect(raw).toContain('approval:one-shot-workspace-file-mutations')
      const expected = await captureExpectedWorkspaceSnapshot(join(scene, 'workspace.expected'))
      if (narrow) {
        const section = events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'plugin'
          && event.data.source.form === 'snapshot' ? event.data.source.sections : [])
          .find(section => section.name === 'approval:one-shot-workspace-file-mutations')
        expect(section?.text).toContain(`strictly inside ${JSON.stringify(join(workspace, 'artifacts'))}`)
      }
      expect(await capture()).toEqual(narrow ? expected.filter(entry => !['builtin.txt', 'broad.txt'].includes(entry.path)) : expected)
    } else {
      expect(await capture()).toEqual(seed)
      if (mode === 'deny') {
        expect(decisions).toHaveLength(0)
        expect(results.every(result => JSON.stringify(result).includes('Workspace writes denied by policy.'))).toBe(true)
      } else {
        expect(raw).not.toContain('approval:one-shot-workspace-file-mutations')
      }
      if (mode === 'never') {
        expect(decisions.length).toBeGreaterThan(0)
        expect(decisions.every(event => event.data.outcome === 'rejected')).toBe(true)
      }
      if (mode === 'default') {
        expect(child.stderr).not.toContain('HEADLESS_APPROVAL_UNAVAILABLE')
        expect(decisions).toHaveLength(10)
      }
    }
    if (mode === 'resume') {
      for (const file of ['artifacts', 'builtin.txt', 'broad.txt']) rmSync(join(workspace, file), { recursive: true })
      const { id } = JSON.parse(raw.slice(0, raw.indexOf('\n'))) as { id: string }
      const resumed = await launch(['--resume', id, 'Repeat the file attempts.'])
      expect(resumed.exitCode, resumed.stderr).toBe(0)
      expect(resumed.stderr).not.toContain('HEADLESS_APPROVAL_UNAVAILABLE')
      expect(await capture()).toEqual(seed)
      const resumedEvents = parseSessionLog(readFileSync(stored, 'utf8'))
      const latest = resumedEvents.slice(events.length)
      expect(latest.find(event => event.type === 'user/message' && event.data.source.kind === 'plugin'
        && event.data.source.form === 'snapshot')?.data).toMatchObject({
        source: { sections: [{ name: 'approval:expired-workspace-file-mutations' }] },
      })
      expect(latest.filter(event => event.type === 'native-approval/decided')).toHaveLength(10)
    }
    if (mode !== 'enabled') return
    const context = { cwd: base, sessionIds: [] }
    const [prompt, ...otherPrompts] = normalizedSystemPrompts(raw, context)
    const [schemas, ...otherSchemas] = normalizedToolSchemas(raw, context)
    if (prompt === undefined || schemas === undefined) throw new Error('workspace-file-approval: missing model header')
    const projected = redactSessionSnapshotIds([raw])[0] ?? raw
    const outputs = {
      [fixture]: normalizeSessionSnapshot(projected, context, { identityMode: 'preserve' }),
      [join(scene, 'system-prompt.expected.md')]: formatSystemPromptSnapshot(prompt, otherPrompts),
      [join(scene, 'tool-schemas.expected.json')]: formatToolSchemasSnapshot(schemas, otherSchemas),
    }
    for (const [file, value] of Object.entries(outputs)) {
      if (process.env.RSH_SNAPSHOT === 'refresh') writeFileSync(file, value)
      else expect(value).toBe(readFileSync(file, 'utf8'))
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

it.skipIf(process.platform !== 'linux').each(['enabled', 'narrow', 'default', 'never', 'deny', 'read-only', 'resume', 'invalid', 'unconfined'] as const)(
  'applies Headless workspace file approval in the %s case', exercise,
)
