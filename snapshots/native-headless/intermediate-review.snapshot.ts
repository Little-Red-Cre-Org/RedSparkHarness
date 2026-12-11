/** Intermediate review through the shipped Headless profile and its recorded Session. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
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
const scene = join(root, 'snapshots/native-headless/intermediate-review')
const filename = sessionFixtureName(0, SESSION_FORMAT_VERSION)
const fixture = join(scene, filename)
const selected = new Set(['app', 'agents', 'tools', 'model-execution', 'prompt', 'storage', 'sandbox-policy', 'fs', 'policy', 'approval'])
const review = { reportPath: 'review.json', checkpoints: [
  { id: 'method', instruction: 'Evaluate the processing method against a plausible alternative.', requireComparison: true },
  { id: 'format', instruction: 'Verify that a sample conforms to the requested format.', requireComparison: false },
] }
const failures = {
  missing: { reason: 'missing' },
  malformed: { reason: 'malformed-json' },
  oversized: { reason: 'too-large' },
  incomplete: { reason: 'missing-checkpoint', checkpoint: 'format' },
  extra: { reason: 'unexpected-checkpoint' },
  evidence: { reason: 'invalid-checkpoint', checkpoint: 'method' },
  comparison: { reason: 'comparison-required', checkpoint: 'format' },
} as const

type Mode = 'success' | 'default' | 'stale' | 'link' | 'invalid' | 'invalid-flag' | 'impossible'
  | 'resume' | 'sigterm' | 'report-signal' | 'cleanup' | 'forced-cleanup' | 'repeated-term' | 'closed-stderr' | 'reload' | 'exception' | 'outputs'
  | keyof typeof failures
const approvalReady = 'Fixture approval reached after model admission.'
const cleanupReady = 'Fixture cleanup started after run settlement.'

function writePlugin(modules: string, name: string, files: Record<string, string>): void {
  const destination = join(modules, name)
  mkdirSync(destination, { recursive: true })
  for (const [file, content] of Object.entries(files)) writeFileSync(join(destination, file), content)
}

async function exercise(mode: Mode): Promise<void> {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), 'dsh-intermediate-review-'))
  try {
    const forcedCleanup = mode === 'forced-cleanup' || mode === 'repeated-term'
    const workspace = join(base, 'work')
    const home = join(base, 'home')
    mkdirSync(workspace)
    const output = join(workspace, review.reportPath)
    const expected = readFileSync(join(scene, 'workspace.expected', review.reportPath), 'utf8')
    if (mode === 'stale') writeFileSync(output, expected)
    if (mode === 'link') symlinkSync(join(base, 'outside.json'), output, 'file')
    const log = readFileSync(fixture, 'utf8')
    const input = parseSessionLog(log).find(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (input?.type !== 'user/message' || input.data.content[0]?.type !== 'text') throw new Error('intermediate-review: missing recorded input')
    const report = JSON.parse(expected) as { checkpoints: Record<string, { evidence: string }> }
    const { method } = report.checkpoints
    const replacements = {
      malformed: '{',
      oversized: ' '.repeat(64 * 1024 + 1),
      incomplete: JSON.stringify({ checkpoints: { method } }),
      extra: JSON.stringify({ checkpoints: { ...report.checkpoints, unrequested: method } }),
      evidence: JSON.stringify({ checkpoints: { ...report.checkpoints, method: { ...method, evidence: ' ' } } }),
    }
    const replacement = mode in replacements ? replacements[mode as keyof typeof replacements] : undefined
    const replayFile = join(base, filename)
    const argumentsString = (content: string) => JSON.stringify(JSON.stringify({ path: review.reportPath, content }))
    writeFileSync(replayFile, replacement === undefined ? log : log.replaceAll(argumentsString(expected), argumentsString(replacement)))
    ensureShippedNativeProfile('native-headless', home)
    const modules = join(home, 'profiles/native-headless/node_modules')
    const replay = reexportPackage('intermediate-review-replay',
      pathToFileURL(join(root, 'rsh/Tests/test-support/llm-replay/lib/native.js')).href)
    writePlugin(modules, replay.name, replay.files)
    const answerer = 'intermediate-review-fixture-answerer'
    if (mode !== 'missing') {
      const manifest = { apiVersion: 1, targets: ['host'], requires: ['approval'], optional: [], provides: [] }
      const cleanup = mode === 'cleanup' ? "context.own(() => { throw new Error('private fixture cleanup detail') })"
        : forcedCleanup ? `context.own(() => new Promise(() => {
          process.stderr.write(${JSON.stringify(cleanupReady + '\n')})
          process.stderr.write(${JSON.stringify('ordered diagnostic\n')}.repeat(8192))
        }))` : ''
      const waitForSignal = `({ signal }) => new Promise(resolve => {
        const pending = setInterval(() => {}, 1000)
        signal.addEventListener('abort', () => {
          clearInterval(pending)
          resolve('cancelled')
        }, { once: true })
        process.${mode === 'closed-stderr' ? 'stdout' : 'stderr'}.write(${JSON.stringify(approvalReady + '\n')})
      })`
      const answer = mode === 'reload' ? `input.hold ? (${waitForSignal}) : () => 'allowed-once'`
        : mode === 'sigterm' || mode === 'report-signal' || mode === 'repeated-term' || mode === 'closed-stderr'
          ? waitForSignal : "() => 'allowed-once'"
      writePlugin(modules, answerer, {
        'package.json': JSON.stringify({ name: answerer, version: '0.0.0', type: 'module',
          exports: { './native': './native.mjs', './package.json': './package.json' }, dsh: { native: { ...manifest, entry: './native' } } }),
        'native.mjs': `export const plugin = { ...${JSON.stringify(manifest)}, name: '${answerer}',
          resolve: input => context => {
            context.effect(context.require('approval').registerAnswerer(${answer}))
            ${cleanup}
          }
        }`,
      })
    }
    const systemPrompt = 'Review the method and record the evidence.'
    const minimumReportBytes = Buffer.byteLength(JSON.stringify({
      checkpoints: { a: { method: 'x', evidence: 'x', comparison: { status: 'compared', alternative: 'x', result: 'x' } } },
    }))
    const checkpoints = mode === 'invalid' ? [review.checkpoints[0], review.checkpoints[0]]
      : mode === 'impossible' ? [{
        id: 'a'.repeat(64 * 1024 - minimumReportBytes + 2), instruction: 'Compare plausible methods.', requireComparison: true,
      }]
      : review.checkpoints.map(checkpoint => ({
        ...checkpoint,
        requireComparison: mode === 'invalid-flag' ? 'true' : mode === 'comparison' || checkpoint.requireComparison,
      }))
    const patch = join(base, 'review.patch.json')
    const overlay = {
      formatVersion: 1,
      installations: [
        ...shippedNativeProfileComposition(home, 'native-headless').installations
          .filter(row => !selected.has(row.id)).map(row => ({ id: row.id, disabled: true })),
        { id: 'app', config: { cwd: workspace, provider: 'fixture', model: 'delivery', systemPrompt,
          ...mode === 'default' || mode === 'report-signal' ? {} : { intermediateReview: { ...review, checkpoints } },
          ...mode === 'outputs' ? { requiredOutputPaths: [output, join(workspace, 'absent.txt')] } : {},
          ...mode === 'default' || mode === 'sigterm' ? {} : { reportRunResult: true } } },
        { id: 'tools', config: { mode: 'native' } },
        { id: 'approval', config: { policy: 'ask' } },
        { id: 'suppress-context', plugin: '@redspark/rsh-native-persona', scope: 'root',
          config: { prefix: systemPrompt, suffix: '', complete: true, includeRuntimeContext: false } },
        { id: 'replay', plugin: replay.name, scope: 'root', config: { file: replayFile } },
        ...mode === 'missing' ? [] : [{ id: 'answerer', plugin: answerer, scope: 'root', config: { hold: true } }],
      ],
    }
    writeFileSync(patch, JSON.stringify(overlay))
    if (mode === 'reload') {
      const manifestPath = join(home, 'profiles/native-headless/package.json')
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      manifest.dsh.profile.configReload = 'live'
      writeFileSync(manifestPath, JSON.stringify(manifest))
    }
    const cliArgs = (args: readonly string[]) => [
      '--import', pathToFileURL(join(root, 'rsh/Programs/CLI/tests/fixtures/deny-cordis-import.mjs')).href,
      join(root, 'rsh/Programs/CLI/lib/bin.js'), '--profile', 'native-headless', '--patch', patch, ...args,
    ]
    if (mode === 'closed-stderr') {
      const child = spawn(process.execPath, cliArgs([input.data.content[0].text]), {
        env: { ...process.env, RSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
      })
      const settled = once(child, 'close')
      let stdout = ''
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
        if (stdout.includes(approvalReady) && !child.stderr.destroyed) {
          child.stderr.destroy()
          child.kill('SIGTERM')
        }
      })
      await expect(settled).resolves.toEqual([143, null])
      expect(stdout).toContain(approvalReady)
      expect(existsSync(output)).toBe(false)
      return
    }
    const launch = (args: readonly string[]) => execa(process.execPath, cliArgs(args),
      { env: { RSH_HOME: home }, reject: false, timeout: 30_000 })
    const invocation = launch(mode === 'exception' ? ['--resume'] : [input.data.content[0].text])
    if (mode === 'reload') {
      let stderr = ''
      const reload = (chunk: Buffer) => {
        stderr += chunk.toString()
        if (!stderr.includes(approvalReady)) return
        invocation.stderr?.off('data', reload)
        writeFileSync(patch, JSON.stringify({ ...overlay, installations: overlay.installations.map(row =>
          row.id === 'answerer' ? { ...row, config: { hold: false } }
            : row.id === 'replay' ? { ...row, config: { file: replayFile, paceMs: 1 } } : row) }))
      }
      invocation.stderr?.on('data', reload)
    }
    if (mode === 'sigterm' || mode === 'report-signal' || forcedCleanup) {
      const pid = invocation.pid
      const signal = mode === 'forced-cleanup' ? 'SIGINT' : 'SIGTERM'
      const readiness = mode === 'forced-cleanup' ? [cleanupReady]
        : mode === 'repeated-term' ? [approvalReady, cleanupReady] : [approvalReady]
      let stage = 0
      let stderr = ''
      const interrupt = (chunk: Buffer) => {
        stderr += chunk.toString()
        const marker = readiness[stage]
        if (marker === undefined || !stderr.includes(marker)) return
        stage++
        if (stage === readiness.length) invocation.stderr?.off('data', interrupt)
        if (pid !== undefined) process.kill(pid, signal)
      }
      invocation.stderr?.on('data', interrupt)
    }
    const child = await invocation
    const sessions = join(home, 'sessions')
    const paths = () => existsSync(sessions) ? readdirSync(sessions, { recursive: true, encoding: 'utf8' }) : []
    const diagnostics = child.stderr.split('\n').filter(line => line.startsWith('{"code":"HEADLESS_INTERMEDIATE_REVIEW_FAILED"'))
      .map(line => JSON.parse(line) as unknown)
    const reports = child.stderr.split('\n').filter(line => line.startsWith('{"code":"HEADLESS_RUN_RESULT"'))
      .map(line => JSON.parse(line) as Record<string, unknown>)
    const [result] = reports
    if (mode === 'default' || mode === 'sigterm' || mode.startsWith('invalid') || mode === 'impossible') {
      expect(reports).toEqual([])
    } else {
      expect(reports).toHaveLength(1)
      expect(result).toMatchObject({ code: 'HEADLESS_RUN_RESULT', version: 1, exitCode: child.exitCode,
        cleanup: { host: mode === 'cleanup' ? 'failed' : forcedCleanup ? 'unconfirmed' : 'completed' },
        timingMs: { run: expect.any(Number), total: expect.any(Number), shutdown: expect.any(Number) } })
    }
    if (mode === 'exception') {
      expect(child.exitCode).toBe(1)
      expect(result).toMatchObject({ outcome: 'failure', exception: true, intermediateReview: { status: 'skipped' } })
      expect(result).not.toHaveProperty('sessionId')
      expect(result).not.toHaveProperty('agentExitCode')
      expect(JSON.stringify(result)).not.toContain('needs a Session id')
      return
    }
    if (mode === 'stale' || mode === 'link' || mode === 'invalid' || mode === 'invalid-flag' || mode === 'impossible') {
      expect(child.exitCode, child.stderr).toBe(1)
      expect(child.stdout).toBe('')
      expect(paths().some(path => path.endsWith(filename))).toBe(false)
      if (mode === 'invalid') expect(child.stderr).toContain('duplicate intermediateReview checkpoint id')
      else if (mode === 'invalid-flag') expect(child.stderr).toContain('intermediateReview checkpoint requireComparison must be a boolean')
      else if (mode === 'impossible') expect(child.stderr).toContain('the smallest valid intermediateReview report exceeds 65536 bytes')
      else expect(diagnostics).toEqual([{ code: 'HEADLESS_INTERMEDIATE_REVIEW_FAILED', phase: 'preflight',
        path: review.reportPath, reason: mode === 'stale' ? 'preexisting' : 'non-canonical' }])
      if (mode === 'stale') expect(readFileSync(output, 'utf8')).toBe(expected)
      if (mode === 'stale' || mode === 'link') {
        expect(result).toMatchObject({ outcome: 'failure', intermediateReview: { status: 'failed', phase: 'preflight', path: review.reportPath } })
        expect(result).not.toHaveProperty('sessionId')
        expect(result).not.toHaveProperty('agentEnd')
      }
      return
    }
    if (mode === 'reload') {
      expect(child.exitCode, child.stderr).toBe(0)
      expect(child.stdout).toBe('Review complete.')
      const logs = paths().filter(name => name.endsWith(filename)).map(name => readFileSync(join(sessions, name), 'utf8'))
      expect(logs).toHaveLength(2)
      const terminal = logs.map(log => ({
        id: (JSON.parse(log.slice(0, log.indexOf('\n'))) as { id: string }).id,
        reason: parseSessionLog(log).findLast(event => event.type === 'turn/end')?.data.reason.kind,
      }))
      expect(terminal.map(turn => turn.reason).sort()).toEqual(['aborted', 'completed'])
      expect(result).toMatchObject({
        sessionId: terminal.find(turn => turn.reason === 'completed')?.id, agentEnd: { turn: 1, reason: 'completed' },
      })
      return
    }
    const sessionPath = paths().find(name => name.endsWith(filename))
    if (sessionPath === undefined) throw new Error('intermediate-review: no settled Session')
    const stored = join(sessions, sessionPath)
    const raw = readFileSync(stored, 'utf8')
    const events = parseSessionLog(raw)
    if (forcedCleanup) {
      const repeated = mode === 'repeated-term'
      expect(child.exitCode, child.stderr).toBe(repeated ? 143 : 130)
      expect(child.signal).toBeUndefined()
      expect(child.stdout).toBe(repeated ? '' : 'Review complete.')
      expect(child.stderr).toContain(cleanupReady)
      expect(child.stderr.lastIndexOf('ordered diagnostic')).toBeLessThan(child.stderr.indexOf('{"code":"HEADLESS_RUN_RESULT"'))
      expect(child.stderr.match(/^ordered diagnostic$/gm)).toHaveLength(8192)
      expect(result).toMatchObject({
        outcome: 'interrupted', signal: repeated ? 'SIGTERM' : 'SIGINT', agentEnd: { turn: 1, reason: repeated ? 'aborted' : 'completed' },
        intermediateReview: { status: repeated ? 'skipped' : 'passed' },
      })
      if (repeated) expect(existsSync(output)).toBe(false)
      else expect(result).toMatchObject({ agentExitCode: 0 })
      return
    }
    if (mode === 'sigterm' || mode === 'report-signal') {
      expect(child.exitCode, child.stderr).toBe(143)
      expect(child.signal).toBeUndefined()
      expect(child.stdout).toBe('')
      expect(child.stderr).toContain(approvalReady)
      expect(existsSync(output)).toBe(false)
      expect(events.map(event => event.type)).toEqual(expect.arrayContaining([
        'request/header', 'assistant/message', 'native-approval/asked', 'turn/end',
      ]))
      if (mode === 'report-signal') {
        expect(result).toMatchObject({ outcome: 'interrupted', signal: 'SIGTERM', agentEnd: { turn: 1, reason: 'aborted' } })
        expect(result).not.toHaveProperty('intermediateReview')
      }
      return
    }
    const failed = Object.hasOwn(failures, mode)
    expect(child.exitCode, child.stderr).toBe(failed || mode === 'cleanup' || mode === 'outputs' ? 1 : 0)
    expect(child.stdout).toBe('Review complete.')
    expect(diagnostics).toEqual(failed ? [{ code: 'HEADLESS_INTERMEDIATE_REVIEW_FAILED', phase: 'delivery',
      path: review.reportPath, ...failures[mode as keyof typeof failures] }] : [])
    if (mode === 'missing') expect(child.stderr).toContain('{"code":"HEADLESS_APPROVAL_UNAVAILABLE","count":1}')
    if (mode === 'default') {
      expect(raw).not.toContain('"name":"delivery:intermediate-review"')
      return
    }
    const { id } = JSON.parse(raw.slice(0, raw.indexOf('\n'))) as { id: string }
    expect(result).toMatchObject({
      outcome: child.exitCode === 0 ? 'success' : 'failure', sessionId: id, agentEnd: { turn: 1, reason: 'completed' }, agentExitCode: 0,
      intermediateReview: failed ? { status: 'failed', phase: 'delivery', ...failures[mode as keyof typeof failures] } : { status: 'passed' },
    })
    if (mode === 'cleanup') expect(JSON.stringify(result)).not.toContain('private fixture cleanup detail')
    if (mode === 'outputs') {
      expect(result).toMatchObject({ requiredOutputs: { status: 'failed', paths: [output, join(workspace, 'absent.txt')],
        failures: [{ path: join(workspace, 'absent.txt'), reason: 'missing' }] } })
      expect(child.stderr).toContain('HEADLESS_DELIVERY_INCOMPLETE')
    }
    const section = events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'plugin'
      && event.data.source.form === 'snapshot' ? event.data.source.sections : [])
      .find(section => section.name === 'delivery:intermediate-review')
    expect(section?.text).toContain(checkpoints.map(checkpoint =>
      `- ${checkpoint?.id}: ${checkpoint?.instruction}${checkpoint?.requireComparison ? ' (Comparison required.)' : ''}`).join('\n'))
    expect(section?.text).toContain('Save the entry before starting work that depends on that checkpoint')
    if (mode === 'resume') {
      writeFileSync(output, 'Preexisting file outside the resumed turn.')
      const resumed = await launch(['--resume', id, 'Continue.'])
      expect(resumed.exitCode, resumed.stderr).toBe(0)
      expect(resumed.stdout).toBe('Review complete.')
      expect(resumed.stderr).not.toContain('HEADLESS_INTERMEDIATE_REVIEW_FAILED')
      expect(readFileSync(output, 'utf8')).toBe('Preexisting file outside the resumed turn.')
      const appended = readFileSync(stored, 'utf8').slice(raw.length)
      expect(appended).toContain('delivery:expired-intermediate-review')
      expect(appended).not.toContain('"name":"delivery:intermediate-review"')
      return
    }
    if (mode !== 'success') return
    expect(await captureWorkspaceSnapshot(workspace)).toEqual(await captureExpectedWorkspaceSnapshot(join(scene, 'workspace.expected')))
    expect(raw).toContain('The trial runs kept the input order.')
    const context = { cwd: base, sessionIds: [] }
    const [prompt, ...otherPrompts] = normalizedSystemPrompts(raw, context)
    const [schemas, ...otherSchemas] = normalizedToolSchemas(raw, context)
    if (prompt === undefined || schemas === undefined) throw new Error('intermediate-review: missing model header')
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

const modes: readonly Mode[] = [
  'success', 'missing', 'malformed', 'oversized', 'incomplete', 'extra', 'evidence', 'comparison', 'stale', 'invalid', 'invalid-flag',
  'impossible', 'default', 'resume',
  'cleanup', 'reload', 'exception', 'outputs',
]
it.each(modes)(
  'checks the %s Headless review invocation', exercise,
)
it.skipIf(process.platform === 'win32')('rejects a symlink at the report path before sampling', () => exercise('link'))
it.skipIf(process.platform === 'win32')('exits 143 on SIGTERM after model admission with review still pending', () => exercise('sigterm'))
it.skipIf(process.platform === 'win32')('reports SIGTERM after model admission with only run reporting enabled', () => exercise('report-signal'))
it.skipIf(process.platform === 'win32')('reports unconfirmed cleanup when SIGINT forces shutdown', () => exercise('forced-cleanup'))
it.skipIf(process.platform === 'win32')('flushes one result after repeated SIGTERM during owned cleanup', () => exercise('repeated-term'))
it.skipIf(process.platform === 'win32')('preserves exit 143 when the terminal report hits a closed stderr pipe', () => exercise('closed-stderr'))
