/** Checkpoint gates and delivery evidence through the shipped Headless CLI. */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { deriveReplayScript, parseSessionLog } from '@redspark/rsh-llm-replay'
import { captureExpectedWorkspaceSnapshot, captureWorkspaceSnapshot, formatSystemPromptSnapshot, formatToolSchemasSnapshot,
  normalizeSessionSnapshot, normalizedSystemPrompts, normalizedToolSchemas, redactSessionSnapshotIds,
  reexportPackage } from '@redspark/rsh-session-snapshot'
import { textResponse, toolCallResponse } from '../../rsh/Tests/test-support/llm-replay/tests/mock-adapter.ts'
import { ensureShippedNativeProfile, shippedNativeProfileComposition } from '../../rsh/Programs/CLI/src/native-profile-template.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const scene = join(root, 'snapshots/native-headless/checkpoint-evidence')
const filename = 'session.v3.jsonl'
const fixture = join(scene, filename)
const selected = new Set(['app', 'agents', 'tools', 'model-execution', 'prompt', 'storage', 'sandbox-policy',
  'fs', 'policy', 'approval', 'file-tools', 'subprocess', 'sandbox', 'code-runtime'])
const checkpoint = { id: 'schedule-review', instruction: 'Check the scheduling table and its machine-readable companion.',
  evidence: [
    { id: 'jobs-json', kind: 'json', path: 'schedule.json', requiredKeys: ['jobs'] },
    { id: 'slots-csv', kind: 'csv', path: 'schedule.csv', requiredColumns: ['job', 'slot'] },
  ] }

function writePlugin(modules: string, name: string, files: Record<string, string>): void {
  const directory = join(modules, name)
  mkdirSync(directory, { recursive: true })
  for (const [file, data] of Object.entries(files)) writeFileSync(join(directory, file), data)
}

function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

type Mode = 'success' | 'missing' | 'symlink' | 'unknown-tool' | 'invalid-dependency' | 'all-gated' | 'cwd-swap'
  | 'repair' | 'repair-mixed' | 'repair-exhausted' | 'repair-infra' | 'repair-blocked'

async function exercise(mode: Mode): Promise<void> {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), 'dsh-checkpoint-evidence-'))
  try {
    const workspace = join(base, 'work')
    const home = join(base, 'home')
    mkdirSync(workspace)
    const alias = join(base, 'workspace-alias')
    const otherWorkspace = join(base, 'other-workspace')
    if (mode === 'cwd-swap') {
      mkdirSync(otherWorkspace)
      symlinkSync(workspace, alias, 'dir')
    }
    if (mode === 'symlink') {
      const target = join(base, 'outside.json')
      writeFileSync(target, '{"jobs":[]}')
      symlinkSync(target, join(workspace, 'extra.json'))
    }
    ensureShippedNativeProfile('native-headless', home)
    const modules = join(home, 'profiles/native-headless/node_modules')
    const replay = reexportPackage('checkpoint-evidence-replay',
      pathToFileURL(join(root, 'rsh/Tests/test-support/llm-replay/lib/native.js')).href)
    writePlugin(modules, replay.name, replay.files)
    const answerer = 'checkpoint-evidence-answerer'
    const manifest = { apiVersion: 1, targets: ['host'], requires: ['approval'], optional: [], provides: [] }
    writePlugin(modules, answerer, {
      'package.json': JSON.stringify({ name: answerer, version: '0.0.0', type: 'module',
        exports: { './native': './native.mjs', './package.json': './package.json' }, dsh: { native: { ...manifest, entry: './native' } } }),
      'native.mjs': `export const plugin = { ...${JSON.stringify(manifest)}, name: '${answerer}',
        resolve: () => context => context.effect(context.require('approval').registerAnswerer(() => 'allowed-once')) }`,
    })
    const swapper = 'checkpoint-evidence-swapper'
    if (mode === 'cwd-swap') {
      const swapManifest = { apiVersion: 1, targets: ['host'], requires: ['agents'], optional: [], provides: [] }
      writePlugin(modules, swapper, {
        'package.json': JSON.stringify({ name: swapper, version: '0.0.0', type: 'module',
          exports: { './native': './native.mjs', './package.json': './package.json' },
          dsh: { native: { ...swapManifest, entry: './native' } } }),
        'native.mjs': `import { symlinkSync, unlinkSync } from 'node:fs'
          export const plugin = { ...${JSON.stringify(swapManifest)}, name: '${swapper}',
            resolve: () => context => context.on('agent/created', () => {
              unlinkSync(${JSON.stringify(alias)})
              symlinkSync(${JSON.stringify(otherWorkspace)}, ${JSON.stringify(alias)}, 'dir')
            }) }`,
      })
      expect(realpathSync(alias)).toBe(workspace)
    }
    const blocked = mode === 'repair-blocked'
    const blocker = 'checkpoint-evidence-blocker'
    if (blocked) {
      const blockManifest = { apiVersion: 1, targets: ['host'], requires: ['activeSessions'], optional: [], provides: [] }
      writePlugin(modules, blocker, {
        'package.json': JSON.stringify({ name: blocker, version: '0.0.0', type: 'module',
          exports: { './native': './native.mjs', './package.json': './package.json' },
          dsh: { native: { ...blockManifest, entry: './native' } } }),
        'native.mjs': `export const plugin = { ...${JSON.stringify(blockManifest)}, name: '${blocker}',
          resolve: () => context => context.effect(context.require('activeSessions').onAttached(owner => {
            owner.beforeStep(async ({ turn, step }, next) =>
              turn === 2 && step === 5 ? { kind: 'reject', discard: [] } : next(), 0)
          })) }`,
      })
    }
    const toolCodeRuntime = '@redspark/rsh-tool-code-runtime'
    mkdirSync(join(modules, '@redspark'), { recursive: true })
    symlinkSync(join(root, 'rsh/Modules/Official/code-runtime/tool-code-runtime'), join(modules, toolCodeRuntime), 'junction')
    const extra = mode === 'missing' || mode === 'symlink'
    const repairing = mode === 'repair' || mode === 'repair-mixed' || blocked
    const missingEntry = mode.startsWith('repair')
    const release = { id: 'release', kind: 'json', path: 'release.json', requiredKeys: ['jobs'] }
    const initialRelease = '{"jobs":["pack"]}'
    if (blocked) writeFileSync(join(workspace, release.path), initialRelease)
    const handoff = { id: 'handoff', instruction: 'Verify the release copy has the scheduling information.',
      ...mode === 'repair-mixed' ? { evidence: [release] } : {} }
    const intermediateReview = { reportPath: 'review.json', checkpoints: [extra ? {
      ...checkpoint, evidence: [...checkpoint.evidence, { id: 'extra-json', kind: 'json', path: 'extra.json', requiredKeys: ['jobs'] }],
    } : checkpoint, ...missingEntry ? [handoff] : []], beforeTools: { read_file: [mode === 'invalid-dependency' ? 'unknown' : checkpoint.id],
      ...mode === 'all-gated' ? {} : { read: [checkpoint.id] },
      ...mode === 'unknown-tool' ? { publish_schedule: [checkpoint.id] } : {} } }
    const recorded = parseSessionLog(readFileSync(fixture, 'utf8'))
    const input = recorded.find(event => event.type === 'user/message' && event.data.source.kind === 'user')
    const overrideFile = join(base, 'repair.override.json')
    if (repairing) {
      const existing = readFileSync(join(scene, 'workspace.expected/review.json'), 'utf8')
      const complete = JSON.parse(existing) as { checkpoints: Record<string, unknown> }
      complete.checkpoints[handoff.id] = { method: 'Read the release copy.', evidence: 'The listed slot matches the scheduling table.',
        comparison: { status: 'not-applicable', reason: 'There is one release copy.' } }
      const responses = [
        toolCallResponse('read_report_for_repair', 'read', { file_path: 'review.json' }),
        toolCallResponse('repair_review', 'edit', {
          file_path: 'review.json', old_string: existing, new_string: JSON.stringify(complete) + '\n',
        }),
        ...mode === 'repair-mixed' ? [toolCallResponse('repair_artifact', 'write_file', {
          path: 'release.json', content: '{"jobs":["pack"]}',
        })] : [],
        ...blocked ? [
          toolCallResponse('read_release_before_change', 'read', { file_path: release.path }),
          toolCallResponse('change_previously_checked_release', 'edit', {
            file_path: release.path, old_string: initialRelease, new_string: '{"broken":true}',
          }),
        ] : [textResponse('Review delivery complete.')],
      ]
      writeFileSync(overrideFile, JSON.stringify([...deriveReplayScript(recorded),
        ...responses.map(chunks => ({ kind: 'chunks', chunks })),
      ]))
    }
    if (input?.data.content[0]?.type !== 'text') throw new Error('checkpoint-evidence: missing recorded input')
    const patch = join(base, 'evidence.patch.json')
    writeFileSync(patch, JSON.stringify({ formatVersion: 1, installations: [
      ...shippedNativeProfileComposition(home, 'native-headless').installations
        .filter(row => !selected.has(row.id) && !(blocked && row.id === 'session-execution')).map(row => ({ id: row.id, disabled: true })),
      { id: 'app', config: { cwd: mode === 'cwd-swap' ? alias : workspace, provider: 'fixture', model: 'schedule',
        maxSteps: blocked ? 14 : repairing ? 13 : extra || mode === 'repair-exhausted' ? 9 : 10,
        ...mode === 'repair-mixed' || blocked ? { deliveryChecks: [release] } : {},
        ...mode === 'repair-infra' ? { deliveryChecks: [{ id: 'command', kind: 'command', command: 'exit 0', timeoutMs: 1000 }] } : {},
        systemPrompt: 'Prepare the scheduling evidence.', intermediateReview, reportRunResult: true,
        ...mode === 'all-gated' ? { allowedTools: ['read_file'] } : {} } },
      { id: 'tools', config: { mode: 'both' } },
      { id: 'approval', config: { policy: 'ask' } },
      { id: 'code-tool', plugin: toolCodeRuntime, scope: 'root', config: {} },
      { id: 'replay', plugin: replay.name, scope: 'root', config: { file: fixture, ...repairing ? { overrideFile } : {} } },
      { id: 'answerer', plugin: answerer, scope: 'root' },
      ...mode === 'cwd-swap' ? [{ id: 'swapper', plugin: swapper, scope: 'root' }] : [],
      ...blocked ? [{ id: 'blocker', plugin: blocker, scope: 'root' }] : [],
    ] }))
    const child = await execa(process.execPath, [
      '--import', pathToFileURL(join(root, 'rsh/Programs/CLI/tests/fixtures/deny-cordis-import.mjs')).href,
      join(root, 'rsh/Programs/CLI/lib/bin.js'), '--profile', 'native-headless', '--patch', patch, input.data.content[0].text,
    ], { env: { RSH_HOME: home }, reject: false, timeout: 30_000 })
    expect(child.exitCode, child.stderr).toBe(mode === 'success' || repairing && !blocked ? 0 : 1)
    if (mode === 'cwd-swap') {
      expect(realpathSync(alias)).toBe(otherWorkspace)
      expect(child.stdout).toBe('')
      expect(child.stderr).toContain('intermediateReview workspace differs from the admitted workspace')
      expect(readdirSync(workspace)).toEqual([])
      expect(readdirSync(otherWorkspace)).toEqual([])
      return
    }
    if (mode === 'unknown-tool' || mode === 'invalid-dependency' || mode === 'all-gated') {
      expect(child.stdout).toBe('')
      expect(child.stderr).toContain(mode === 'unknown-tool' ? 'names unavailable tool "publish_schedule"'
        : mode === 'all-gated' ? 'leaves no tool available before the report is written'
          : 'requires distinct evidence checkpoints for "read_file"')
      return
    }
    expect(child.stdout).toBe(blocked ? '' : repairing ? 'Review delivery complete.' : 'Schedule review complete.')
    const sessions = join(home, 'sessions')
    const session = readdirSync(sessions, { recursive: true, encoding: 'utf8' }).find(name => name.endsWith(filename))
    if (session === undefined) throw new Error('checkpoint-evidence: no persisted Session')
    const raw = readFileSync(join(sessions, session), 'utf8')
    const events = parseSessionLog(raw)
    const facts = events.filter(event => event.type === 'headless/review-evidence')
    expect(facts.every(event => event.ignorable === true)).toBe(true)
    const final = facts.findLast(event => event.data.phase === 'delivery')
    expect(final?.data).toMatchObject({ phase: 'delivery' })
    const runResult = child.stderr.split('\n').find(line => line.startsWith('{"code":"HEADLESS_RUN_RESULT"'))
    if (blocked) {
      expect(facts.filter(event => event.data.phase === 'delivery')).toHaveLength(1)
      expect(readFileSync(join(workspace, release.path), 'utf8')).toBe('{"broken":true}')
      expect(Object.keys(JSON.parse(readFileSync(join(workspace, 'review.json'), 'utf8')).checkpoints)).toContain(handoff.id)
      expect(events.filter(event => event.type === 'turn/end').map(event => event.data.reason), JSON.stringify(events.findLast(event => event.type === 'turn/end')?.data))
        .toMatchObject([{ kind: 'completed' }, { kind: 'blocked' }])
      expect(child.stderr).toContain('{"code":"HEADLESS_DELIVERY_CHECKS_FAILED","reason":"turn-not-completed"}')
      expect(child.stderr).toContain('"path":"review.json","reason":"turn-not-completed"')
      const terminal: unknown = JSON.parse(runResult ?? '{}')
      expect(terminal).toMatchObject({
        exitCode: 1, agentExitCode: 0, agentEnd: { turn: 2, reason: 'blocked' },
        deliveryChecks: { repairCount: 1, attempts: [{ attempt: 1, id: release.id, status: 'passed' }] },
        intermediateReview: { status: 'failed', phase: 'delivery', reason: 'turn-not-completed', repairCount: 1,
          attempts: [{ attempt: 1, reportFailure: { reason: 'missing-checkpoint', checkpoint: handoff.id } }] },
      })
      expect(terminal).not.toHaveProperty('intermediateReview.evidence')
      return
    }
    if (missingEntry) {
      const attempts = facts.filter(event => event.data.phase === 'delivery').map(event => event.data)
      const reportFailure = { reason: 'missing-checkpoint', checkpoint: handoff.id }
      expect(attempts).toHaveLength(repairing ? 2 : 1)
      expect(attempts[0]).toMatchObject({ attempt: 1, reportFailure, observations: [
        { status: 'passed', sha256: expect.any(String) }, { status: 'passed', sha256: expect.any(String) },
        ...mode === 'repair-mixed' ? [{ id: 'release', status: 'failed', reason: 'missing' }] : [],
      ] })
      const terminal: unknown = JSON.parse(runResult ?? '{}')
      expect(terminal).toMatchObject({ intermediateReview: {
        status: repairing ? 'passed' : 'failed', attempts, repairCount: repairing ? 1 : 0,
      } })
      expect(readdirSync(sessions, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith(filename))).toHaveLength(1)
      const notices = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'plugin'
        && event.data.source.form === 'notice' && event.data.source.summary === 'Delivery checks requested a repair.')
      expect(notices).toHaveLength(repairing ? 1 : 0)
      if (repairing) {
        expect(attempts[1]).toMatchObject({ attempt: 2 })
        expect(attempts[1]).not.toHaveProperty('reportFailure')
        expect(attempts[1]?.observations.slice(0, 2)).toEqual(attempts[0]?.observations.slice(0, 2))
        expect(notices[0]?.data).toMatchObject({ content: [{ text: expect.stringContaining(
          `Intermediate review checks failed: {"report":${JSON.stringify({ path: 'review.json', ...reportFailure })}`,
        ) }] })
        expect(child.stderr).not.toContain('HEADLESS_INTERMEDIATE_REVIEW_FAILED')
        expect(events.filter(event => event.type === 'turn/end').map(event => event.data.turn)).toEqual([1, 2])
      } else {
        expect(child.stderr).toContain('HEADLESS_INTERMEDIATE_REVIEW_FAILED')
      }
      if (mode === 'repair-mixed') {
        expect(notices[0]?.data).toMatchObject({ content: [{ text: expect.stringContaining(
          '"evidence":{"checkpoint":"handoff","checkId":"release","path":"release.json","reason":"missing"}',
        ) }] })
        expect(attempts[1]?.observations.at(-1)).toMatchObject({ id: 'release', status: 'passed' })
        expect(terminal).toMatchObject({ deliveryChecks: { repairCount: 1, attempts: [
          { status: 'failed', attempt: 1 }, { status: 'passed', attempt: 2 },
        ] } })
      }
      if (mode === 'repair-infra') {
        expect(terminal).toMatchObject({ deliveryChecks: { repairCount: 0, attempts: [
          { status: 'error', attempt: 1, reason: 'checker-unavailable' },
        ] } })
      }
      return
    }
    expect(JSON.parse(runResult ?? '{}')).toMatchObject({ intermediateReview: {
      status: extra ? 'failed' : 'passed', evidence: final?.data.observations,
    } })

    if (extra) {
      expect(child.stderr).toContain('"reason":"evidence-failed","checkpoint":"schedule-review","checkId":"extra-json"')
      expect(final?.data.observations.at(-1)).toMatchObject({ id: 'extra-json', status: 'failed',
        reason: mode === 'symlink' ? 'invalid-artifact' : 'missing' })
      return
    }
    const csv = (status: string, hash?: string) => expect.objectContaining({
      id: 'slots-csv', status, ...hash === undefined ? {} : { sha256: hash },
    })
    const expectedCsv = readFileSync(join(scene, 'workspace.expected/schedule.csv'))
    const allowed = csv('passed', sha256(expectedCsv))
    expect(facts.map(event => event.data)).toMatchObject([
      { phase: 'tool', tool: 'read_file', callId: 'before_builtin', reportFailure: { reason: 'missing' },
        observations: [expect.anything(), csv('failed')] },
      { phase: 'tool', tool: 'read', callId: 'before_worker:ptc:1', reportFailure: { reason: 'missing' },
        observations: [expect.anything(), csv('failed')] },
      { phase: 'tool', tool: 'read_file', callId: 'after_builtin', observations: [expect.anything(), allowed] },
      { phase: 'tool', tool: 'read', callId: 'after_registry', observations: [expect.anything(), allowed] },
      { phase: 'tool', tool: 'read', callId: 'after_worker:ptc:1', observations: [expect.anything(), allowed] },
      { phase: 'tool', tool: 'read', callId: 'changed_registry', observations: [expect.anything(), csv('failed', sha256('job\npack\n'))] },
      { phase: 'delivery', observations: [
        { id: 'jobs-json', status: 'passed', sha256: sha256(readFileSync(join(scene, 'workspace.expected/schedule.json'))) }, allowed,
      ] },
    ])
    const results = new Map(events.flatMap(event => event.type === 'tool/result' && event.data.message.source.kind === 'tool'
      ? [[event.data.message.source.callId, event.data.error?.code ?? 'passed']] : []))
    expect(results.get('before_builtin')).toBe('HEADLESS_EVIDENCE_REQUIRED')
    expect(results.get('changed_registry')).toBe('HEADLESS_EVIDENCE_REQUIRED')
    expect(results.get('after_builtin')).toBe('passed')
    expect(results.get('after_registry')).toBe('passed')
    expect(events.filter(event => event.type === 'tool/ptc-dispatch').map(event => event.data))
      .toMatchObject([{ name: 'read', isError: true }, { name: 'read', isError: false }])
    expect(raw).toContain('requires valid report entries and evidence for')
    expect(await captureWorkspaceSnapshot(workspace)).toEqual(await captureExpectedWorkspaceSnapshot(join(scene, 'workspace.expected')))
    const context = { cwd: base, sessionIds: [] }
    const [prompt, ...otherPrompts] = normalizedSystemPrompts(raw, context)
    const [schemas, ...otherSchemas] = normalizedToolSchemas(raw, context)
    if (prompt === undefined || schemas === undefined) throw new Error('checkpoint-evidence: missing model header')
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

it.each(['success', 'missing', 'unknown-tool', 'invalid-dependency', 'all-gated',
  'repair', 'repair-mixed', 'repair-exhausted', 'repair-infra', 'repair-blocked'] as const)(
  'checks the %s Headless evidence invocation', exercise,
)
it.skipIf(process.platform === 'win32')('rejects symlinked evidence', () => exercise('symlink'))
it.skipIf(process.platform === 'win32')('rejects a cwd alias retargeted between preflight and admission', () => exercise('cwd-swap'))
