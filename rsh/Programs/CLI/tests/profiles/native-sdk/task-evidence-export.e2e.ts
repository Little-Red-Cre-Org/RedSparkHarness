/**
 * Real-entry E2E tests for Stage-2 post-task minimal redacted `TaskEvidence.v1`
 * export through shipped `dsh --profile native-headless` and `dsh --profile native-sdk`
 * subprocesses against a local HTTP OpenAI-completions mock, paired with Python
 * clean-environment isolated replay verification and revocation.
 */
import { execFileSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parseTaskEvidenceConfig,
  readTaskEvidenceAuditLog,
  recordPinnedTaskObservation,
  revokeTaskEvidenceGrant,
  type TaskRunObservation,
} from '@redspark/rsh-task-evidence'

const REPO_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url))
const SRC_BIN = fileURLToPath(new URL('../../../src/bin.ts', import.meta.url))
const TSX_CLI = join(dirname(fileURLToPath(import.meta.resolve('tsx/package.json'))), 'dist/cli.mjs')
const TSX_CONFIG = join(REPO_ROOT, 'tsconfig.json')
const BUILT_BIN = process.env.RSH_BUILT_BIN

const P2_FIXTURE_ROOT = join(REPO_ROOT, 'rsi', 'tests', 'fixtures', 'task-evidence-v1')
const P2_CANDIDATE_REPO = join(P2_FIXTURE_ROOT, 'fixtures', 'candidate-repo')
const P2_ORACLE_PATH = join(P2_FIXTURE_ROOT, 'fixtures', 'oracle', 'expect.json')
const P2_VOCAB_PATH = join(P2_FIXTURE_ROOT, 'closed-vocab.json')
const P2_REVOCATIONS_PATH = join(P2_FIXTURE_ROOT, 'audit', 'revocations.json')
const P2_SCORER_KEY_PATH = join(REPO_ROOT, 'rsi', 'tests', 'task_evidence_scorer', 'receipt.key')
const LARGE_CANDIDATE_TEXT = 'offline fixture\n'.repeat(75_000)

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function buildDshArgs(args: string[]): string[] {
  return BUILT_BIN ? [BUILT_BIN, ...args] : [TSX_CLI, '--tsconfig', TSX_CONFIG, SRC_BIN, ...args]
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function initCandidateGitRepo(workspace: string): string {
  cpSync(P2_CANDIDATE_REPO, workspace, { recursive: true })
  writeFileSync(join(workspace, 'candidate.txt'), LARGE_CANDIDATE_TEXT)
  execFileSync('git', ['init', '-b', 'main'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['add', '.'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init-synthetic-415'], { cwd: workspace, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()
}

function commitWorkspaceDrift(workspace: string, file: string, content: string): string {
  writeFileSync(join(workspace, file), content, 'utf8')
  execFileSync('git', ['add', file], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'drift-commit'], { cwd: workspace, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()
}

interface HttpCapture {
  readonly rawBody: string
}

interface MockReplyAction {
  readonly content: string
  readonly delayMs?: number
  readonly tool?: { readonly id: string; readonly name: string; readonly arguments: string }
}

async function startMockOpenAiServer(onRequest?: (capture: HttpCapture) => Promise<MockReplyAction>) {
  const captures: HttpCapture[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let rawBody = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { rawBody += chunk })
    req.on('end', () => {
      void (async () => {
        const capture: HttpCapture = { rawBody }
        captures.push(capture)
        const reply = onRequest === undefined ? { content: 'mock-ok' } : await onRequest(capture)
        if (reply.delayMs !== undefined && reply.delayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, reply.delayMs))
        }
        if (res.destroyed || res.writableEnded) return
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":null},"finish_reason":null}]}\n\n')
        if (reply.tool !== undefined) {
          res.write(`data: ${JSON.stringify({
            choices: [{
              index: 0,
              delta: {
                tool_calls: [{
                  index: 0,
                  id: reply.tool.id,
                  type: 'function',
                  function: { name: reply.tool.name, arguments: reply.tool.arguments },
                }],
              },
              finish_reason: null,
            }],
          })}\n\n`)
          res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":4}}\n\n')
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: reply.content }, finish_reason: null }] })}\n\n`)
          res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4}}\n\n')
        }
        res.end('data: [DONE]\n\n')
      })()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('mock server failed to bind')
  return {
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    captures,
    close: () => new Promise<void>((resolve) => { server.close(() => { resolve() }) }),
  }
}

function readExportedSamples(evidenceRoot: string): { path: string; doc: Record<string, unknown> }[] {
  const samplesDir = join(evidenceRoot, 'samples')
  try {
    return readdirSync(samplesDir)
      .filter(name => name.endsWith('.json'))
      .map((name) => {
        const full = join(samplesDir, name)
        return { path: full, doc: JSON.parse(readFileSync(full, 'utf8')) as Record<string, unknown> }
      })
  } catch {
    return []
  }
}

function writeWorkspaceGrant(
  grantsPath: string,
  workspaceRoot: string,
  repoSnapshot: string,
  oracleSha: string,
  overrides: Record<string, unknown> = {},
): void {
  writeJson(grantsPath, {
    schemaVersion: 1,
    grants: [{
      workspaceRoot,
      workspaceScope: 'ws_p2fixture01',
      repoSnapshot,
      goal: 'refresh-observation-order',
      allowedContext: ['exit-code', 'turn-end-kind', 'visible-state-label'],
      assertionRef: {
        name: 'original-session-before-reselect',
        version: oracleSha,
      },
      authorization: {
        state: 'granted',
        grant_id: 'grant_p2_fixture_live',
        scope: 'export-replay',
        not_before: '2020-01-01T00:00:00Z',
        not_after: '2099-12-31T23:59:59Z',
        approver: 'local-user',
      },
      ...overrides,
    }],
  })
}

function writeTrustedAssertion(evidenceRoot: string, oracleBody: string): string {
  const path = join(evidenceRoot, 'assertions', 'original-session-before-reselect.json')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, oracleBody, 'utf8')
  return createHash('sha256').update(oracleBody).digest('hex')
}

interface TurnObservationPlan {
  readonly outcome: 'reproduced' | 'not-reproduced'
  readonly omitExecutionId?: boolean
  readonly blockConsume?: boolean
  readonly dirtyMidTurn?: 'worktree' | 'index'
  readonly workspaceScope?: string
  readonly observeContent?: 'pinned' | 'live'
}

function evaluateSyntheticBehavior(bytes: Buffer, assertion: Readonly<Record<string, unknown>>): TaskRunObservation {
  const code = [
    'import json, sys',
    'scope = {}',
    'exec(compile(sys.stdin.buffer.read(), "<candidate>", "exec"), scope)',
    'json.dump(scope["run_original_session"](), sys.stdout)',
  ].join('\n')
  const raw = execFileSync('python3', ['-I', '-c', code], {
    input: bytes,
    env: { PATH: process.env.PATH ?? '' },
    encoding: 'utf8',
    timeout: 5_000,
  })
  const snapshot = JSON.parse(raw) as Record<string, unknown>
  expect(snapshot.observed).toBe('original-session')
  if (snapshot.catalog === 'initial') {
    expect(snapshot).toEqual(assertion)
    return { outcome: 'reproduced', failure_class: 'refresh-observation-order', catalog_label: 'initial', visible_on: 'original-session' }
  }
  expect(snapshot).toEqual({ ...assertion, catalog: 'fresh', pending: false })
  return { outcome: 'not-reproduced', failure_class: 'none', catalog_label: 'fresh', visible_on: 'original-session' }
}

/**
 * The model request holds the turn open while the external observer runs.
 * Transport and I/O fault controls inject records directly at the parser.
 */
function createTurnObservationBinder(options: {
  readonly evidenceRoot: string
  readonly workspace: string
  readonly repoSnapshot: string
  readonly oracleSha: string
}) {
  const queued = new Map<string, TurnObservationPlan>()
  const applied = new Set<string>()
  return {
    queue(promptNeedle: string, plan: TurnObservationPlan): void {
      queued.set(promptNeedle, plan)
    },
    async apply(rawBody: string): Promise<void> {
      let needle: string | undefined
      for (const key of queued.keys()) {
        if (rawBody.includes(key) && (needle === undefined || key.length > needle.length)) needle = key
      }
      if (needle === undefined) return
      const activePath = join(options.evidenceRoot, 'runs', '.active', 'ws_p2fixture01.json')
      const active = JSON.parse(readFileSync(activePath, 'utf8')) as { execution_id?: unknown; grant_digest: string }
      if (typeof active.execution_id !== 'string' || !/^tex_[0-9a-f]{16}$/.test(active.execution_id)) {
        throw new Error('active execution marker missing during turn')
      }
      if (applied.has(active.execution_id)) return
      applied.add(active.execution_id)
      const plan = queued.get(needle)!
      queued.delete(needle)
      if (plan.observeContent !== undefined) {
        const behaviorPath = join(options.workspace, 'behavior.py')
        const original = readFileSync(behaviorPath)
        const changed = original.toString('utf8').replace('AUTO_REFRESH = False', 'AUTO_REFRESH = True')
        expect(changed).not.toBe(original.toString('utf8'))
        const oracle = JSON.parse(readFileSync(P2_ORACLE_PATH, 'utf8')) as Record<string, unknown>
        writeFileSync(behaviorPath, changed)
        try {
          const live = evaluateSyntheticBehavior(readFileSync(behaviorPath), oracle)
          expect(live.outcome).toBe('not-reproduced')
          if (plan.observeContent === 'pinned') {
            const config = parseTaskEvidenceConfig({ enabled: true, evidenceRoot: options.evidenceRoot })
            await recordPinnedTaskObservation(config, {
              workspaceRoot: options.workspace,
              executionId: active.execution_id,
              candidatePaths: ['behavior.py', 'candidate.txt'],
              observe([file, largeFile], assertion) {
                expect(readFileSync(behaviorPath, 'utf8')).toBe(changed)
                expect(largeFile?.equals(Buffer.from(LARGE_CANDIDATE_TEXT))).toBe(true)
                const observed = evaluateSyntheticBehavior(file!, assertion)
                expect(observed.outcome).toBe('reproduced')
                return observed
              },
            })
          } else {
            writeJson(join(options.evidenceRoot, 'runs', `${active.execution_id}.json`), {
              schema: 'TaskRunVerification.v1',
              execution_id: active.execution_id,
              workspace_scope: 'ws_p2fixture01',
              repo_snapshot: options.repoSnapshot,
              assertion_ref: { name: 'original-session-before-reselect', version: options.oracleSha },
              ...live,
            })
          }
        } finally {
          writeFileSync(behaviorPath, original)
        }
        const git = (...args: string[]) => execFileSync('git', args, { cwd: options.workspace, encoding: 'utf8' }).trim()
        expect(git('rev-parse', 'HEAD')).toBe(options.repoSnapshot)
        expect(git('status', '--porcelain', '--untracked-files=no')).toBe('')
        return
      }
      const record: Record<string, unknown> = {
        schema: 'TaskRunVerification.v1',
        workspace_scope: plan.workspaceScope ?? 'ws_p2fixture01',
        repo_snapshot: options.repoSnapshot,
        assertion_ref: { name: 'original-session-before-reselect', version: options.oracleSha },
        outcome: plan.outcome,
        failure_class: plan.outcome === 'reproduced' ? 'refresh-observation-order' : 'none',
        catalog_label: plan.outcome === 'reproduced' ? 'initial' : 'absent',
        visible_on: 'original-session',
      }
      if (plan.omitExecutionId !== true) {
        record.execution_id = active.execution_id
        record.schema = 'TaskRunVerification.v2'
        record.grant_digest = active.grant_digest
      }
      writeJson(join(options.evidenceRoot, 'runs', 'ws_p2fixture01.json'), record)
      if (plan.blockConsume === true) {
        // The run record is readable, but its directory is not writable, so the
        // post-sample rename into .consumed fails after the sample is visible.
        chmodSync(join(options.evidenceRoot, 'runs'), 0o555)
      }
      if (plan.dirtyMidTurn === 'worktree' || plan.dirtyMidTurn === 'index') {
        writeFileSync(join(options.workspace, 'behavior.py'), 'AUTO_REFRESH = True  # mid-turn-dirty\n', 'utf8')
      }
      if (plan.dirtyMidTurn === 'index') {
        execFileSync('git', ['add', '--', 'behavior.py'], { cwd: options.workspace, stdio: 'ignore' })
      }
    },
  }
}

function restoreWorkspace(workspace: string, snapshot: string): void {
  execFileSync('git', ['reset', '--hard', snapshot], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['clean', '-fd'], { cwd: workspace, stdio: 'ignore' })
}

function spawnSdkProcess(opts: {
  cwd: string
  home: string
  rshHome: string
  patchPath: string
}) {
  const child = execa(process.execPath, buildDshArgs(['--profile', 'native-sdk', '--patch', opts.patchPath]), {
    cwd: opts.cwd,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: opts.home,
      RSH_HOME: opts.rshHome,
      DEEPSEEK_API_KEY: 'fixture-isolated-key',
      RSH_TELEMETRY_DISABLED: '1',
    },
    reject: false,
    timeout: 60_000,
    killSignal: 'SIGKILL',
  })

  let stderr = ''
  let exited = false
  let buffer = ''
  const frames: Record<string, unknown>[] = []
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) frames.push(JSON.parse(line) as Record<string, unknown>)
  })
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  void child.then(() => { exited = true }, () => { exited = true })

  let nextId = 1
  const receive = async (predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + 25_000
    for (;;) {
      const index = frames.findIndex(predicate)
      if (index >= 0) return frames.splice(index, 1)[0]!
      if (exited) throw new Error(`native-sdk exited prematurely: ${stderr}`)
      if (Date.now() > deadline) throw new Error(`native-sdk response timed out: ${stderr}`)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }

  const rpc = async (method: string, params?: Record<string, unknown>) => {
    const id = nextId++
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`)
    return await receive(frame => frame.id === id)
  }

  const waitForIdle = async (sessionId: string) => {
    for (;;) {
      const frame = await receive(candidate =>
        candidate.method === 'session.status'
        && (candidate.params as { sessionId?: string; status?: string }).sessionId === sessionId
        && (candidate.params as { status?: string }).status === 'idle')
      if (frame.method === 'session.status') break
    }
  }

  const close = async () => {
    if (!exited) {
      await rpc('shutdown')
      await child
    }
  }

  return { rpc, waitForIdle, close }
}

describe('Real-entry Headless & SDK TaskEvidence.v1 export and Python isolated replay E2E', () => {
  it('enforces honest outcome classification, snapshot/assertion verification, and audit consistency on native-headless', async () => {
    const sandbox = makeTempDir('p2-headless-e2e-')
    const isolatedHome = join(sandbox, 'home')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    const nonGitWs = join(sandbox, 'non-git-workspace')
    mkdirSync(isolatedHome, { recursive: true })
    mkdirSync(nonGitWs, { recursive: true })

    const snapshotA = initCandidateGitRepo(workspace)
    const oracleBody = readFileSync(P2_ORACLE_PATH, 'utf8')
    const evidenceRoot = join(rshHome, 'rsi', 'evidence')
    const oracleSha = createHash('sha256').update(oracleBody).digest('hex')

    // Rogue repo-local grants file inside workspace/.rsi must never authorize export
    writeWorkspaceGrant(join(workspace, '.rsi', 'evidence', 'grants.json'), workspace, snapshotA, oracleSha)

    const bindObservation = createTurnObservationBinder({
      evidenceRoot,
      workspace,
      repoSnapshot: snapshotA,
      oracleSha,
    })
    const server = await startMockOpenAiServer(async (capture) => {
      await bindObservation.apply(capture.rawBody)
      if (capture.rawBody.includes('run synthetic coding check') && !capture.rawBody.includes('"role":"tool"')) {
        return {
          content: '',
          tool: {
            id: 'call_probe_415',
            name: 'read_file',
            arguments: JSON.stringify({ path: 'missing_probe_marker.txt' }),
          },
        }
      }
      return { content: 'mock-done' }
    })

    try {
      const piAiPatch = {
        id: 'pi-ai',
        config: {
          providers: {
            deepseek: {
              apiKeyEnv: 'DEEPSEEK_API_KEY',
              api: 'openai-completions',
              baseURL: server.baseURL,
              models: [{ id: 'deepseek-flash' }],
            },
          },
        },
      }
      const patchOff = join(sandbox, 'patch-off.json')
      writeJson(patchOff, { formatVersion: 1, installations: [piAiPatch] })
      const patchOn = join(sandbox, 'patch-on.json')
      writeJson(patchOn, {
        formatVersion: 1,
        installations: [piAiPatch, { id: 'task-evidence', config: { enabled: true } }],
      })

      const runHeadless = (patchPath: string, promptText: string, cwd = workspace) => execa(
        process.execPath,
        buildDshArgs(['--profile', 'native-headless', '--patch', patchPath, promptText]),
        {
          cwd,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: isolatedHome,
            RSH_HOME: rshHome,
            DEEPSEEK_API_KEY: 'headless-p2-key',
            RSH_TELEMETRY_DISABLED: '1',
          },
          timeout: 60_000,
          reject: false,
        },
      )

      // 1. Default OFF & Rogue repo-local grant -> nothing exported
      expect((await runHeadless(patchOff, 'headless default off')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
      expect((await runHeadless(patchOn, 'headless ungranted')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

      // 2. Missing assertion & missing run record -> nothing exported even with grant
      writeWorkspaceGrant(join(evidenceRoot, 'grants.json'), workspace, snapshotA, oracleSha)
      expect((await runHeadless(patchOn, 'headless missing assertion')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

      writeTrustedAssertion(evidenceRoot, oracleBody)
      expect((await runHeadless(patchOn, 'headless missing run record')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

      // 3. A contradictory observation for this execution is rejected.
      // The next turn has no matching observation and must not borrow it.
      bindObservation.queue('ordinary clean task secret-prompt-check', { outcome: 'reproduced' })
      expect((await runHeadless(patchOn, 'ordinary clean task secret-prompt-check')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
      expect((await runHeadless(patchOn, 'no-observation-after-contradict')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

      // Missing execution_id is rejected. A later matching observation remains the positive case.
      bindObservation.queue('missing-execution-id-clean', { outcome: 'not-reproduced', omitExecutionId: true })
      expect((await runHeadless(patchOn, 'missing-execution-id-clean')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

      // HEAD unchanged, tracked worktree or index dirty at start -> dirty-worktree, no snapshot stamped.
      writeFileSync(join(workspace, 'behavior.py'), 'AUTO_REFRESH = True  # start-worktree\n', 'utf8')
      bindObservation.queue('dirty-worktree-start', { outcome: 'not-reproduced' })
      expect((await runHeadless(patchOn, 'dirty-worktree-start')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
      restoreWorkspace(workspace, snapshotA)
      writeFileSync(join(workspace, 'behavior.py'), 'AUTO_REFRESH = True  # start-index\n', 'utf8')
      execFileSync('git', ['add', '--', 'behavior.py'], { cwd: workspace, stdio: 'ignore' })
      bindObservation.queue('dirty-index-start', { outcome: 'not-reproduced' })
      expect((await runHeadless(patchOn, 'dirty-index-start')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
      restoreWorkspace(workspace, snapshotA)

      // Same HEAD, tracked file or index changes during the turn -> do not export the original snapshot.
      bindObservation.queue('mid-turn-worktree', { outcome: 'not-reproduced', dirtyMidTurn: 'worktree' })
      expect((await runHeadless(patchOn, 'mid-turn-worktree')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
      restoreWorkspace(workspace, snapshotA)
      bindObservation.queue('mid-turn-index', { outcome: 'not-reproduced', dirtyMidTurn: 'index' })
      expect((await runHeadless(patchOn, 'mid-turn-index')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
      restoreWorkspace(workspace, snapshotA)

      // 4. Ordinary successful task with an observation bound to this execution -> not-reproduced / none
      bindObservation.queue('ordinary clean success', { outcome: 'not-reproduced' })
      expect((await runHeadless(patchOn, 'ordinary clean success')).exitCode).toBe(0)
      const samplesAfterSuccess = readExportedSamples(evidenceRoot)
      expect(samplesAfterSuccess).toHaveLength(1)
      expect(samplesAfterSuccess[0]!.doc).toMatchObject({
        failure_class: 'none',
        repo_snapshot: snapshotA,
        redacted_result: { outcome: 'not-reproduced', catalog_label: 'absent', turn_end_kind: 'completed', exit_code: 0 },
      })

      // After the sample is visible, run-record consumption fails.
      // Roll back that sample and audit line, keep prior data, retry once, and refuse a duplicate.
      const headlessAuditPath = join(evidenceRoot, 'audit.jsonl')
      const auditBeforeConsume = readFileSync(headlessAuditPath, 'utf8')
      bindObservation.queue('consume-record-io-fail', { outcome: 'not-reproduced', blockConsume: true })
      expect((await runHeadless(patchOn, 'consume-record-io-fail')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(1)
      expect(readFileSync(headlessAuditPath, 'utf8')).toBe(auditBeforeConsume)
      expect(existsSync(join(evidenceRoot, 'runs', 'ws_p2fixture01.json'))).toBe(true)
      chmodSync(join(evidenceRoot, 'runs'), 0o700)
      bindObservation.queue('consume-record-io-retry', { outcome: 'not-reproduced' })
      expect((await runHeadless(patchOn, 'consume-record-io-retry')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(2)
      expect((await runHeadless(patchOn, 'consume-record-io-nodup')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(2)

      bindObservation.queue('headless restored live observation', { outcome: 'not-reproduced', observeContent: 'live' })
      expect((await runHeadless(patchOn, 'headless restored live observation')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(2)
      expect(readTaskEvidenceAuditLog(parseTaskEvidenceConfig({ enabled: true, rshHome })).at(-1)?.reason)
        .toBe('unverified-observation-content')

      // The in-flight observer runs A while the checked-out file has the opposite behavior.
      bindObservation.queue('run synthetic coding check secret-prompt-check', { outcome: 'reproduced', observeContent: 'pinned' })
      expect((await runHeadless(patchOn, 'run synthetic coding check secret-prompt-check')).exitCode).toBe(0)
      const samplesAfterFailure = readExportedSamples(evidenceRoot)
      expect(samplesAfterFailure).toHaveLength(3)
      const reproSample = samplesAfterFailure.find(s => s.doc.failure_class === 'refresh-observation-order')
      expect(reproSample).toBeDefined()
      expect(reproSample!.doc).toMatchObject({
        schema: 'TaskEvidence.v1',
        workspace_scope: 'ws_p2fixture01',
        repo_snapshot: snapshotA,
        goal: 'refresh-observation-order',
        failure_class: 'refresh-observation-order',
        redacted_result: {
          outcome: 'reproduced',
          turn_end_kind: 'completed',
          exit_code: 0,
          visible_on: 'original-session',
          catalog_label: 'initial',
        },
        assertion_ref: { name: 'original-session-before-reselect', version: oracleSha },
      })

      // Verify prompts/workspace paths/secrets never entered HTTP captures or exported samples
      for (const cap of server.captures) {
        expect(cap.rawBody).not.toContain('TaskEvidence.v1')
        expect(cap.rawBody).not.toContain('ws_p2fixture01')
        expect(cap.rawBody).not.toContain('grant_p2_fixture_live')
      }
      const rawRepro = readFileSync(reproSample!.path, 'utf8')
      expect(rawRepro).not.toContain('secret-prompt-check')
      expect(rawRepro).not.toContain(workspace)

      // 5b. Consecutive Turn 2 fails WITHOUT a fresh run record -> must NOT borrow Turn 1's consumed record; failed count stays 1
      expect((await runHeadless(patchOn, 'run synthetic coding check consecutive turn missing run')).exitCode).toBe(0)
      const samplesAfterTurn2Missing = readExportedSamples(evidenceRoot)
      expect(samplesAfterTurn2Missing).toHaveLength(3)
      expect(samplesAfterTurn2Missing.filter(s => s.doc.failure_class === 'refresh-observation-order')).toHaveLength(1)

      // 6. Audit I/O failure (chmod 0o400) leaves NO new visible sample, preserves existing 3, keeps exit 0, and retry succeeds
      bindObservation.queue('run synthetic coding check during ro audit', { outcome: 'reproduced' })
      bindObservation.queue('run synthetic coding check retry after audit', { outcome: 'reproduced' })
      const auditPath = join(evidenceRoot, 'audit.jsonl')
      chmodSync(auditPath, 0o400)
      try {
        expect((await runHeadless(patchOn, 'run synthetic coding check during ro audit')).exitCode).toBe(0)
        expect(readExportedSamples(evidenceRoot)).toHaveLength(3)
      } finally {
        chmodSync(auditPath, 0o600)
      }
      expect((await runHeadless(patchOn, 'run synthetic coding check retry after audit')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(4)

      // 7. Drifted assertion hash & drifted Git snapshot B -> rejected, never stamp A onto B
      writeTrustedAssertion(evidenceRoot, '{"catalog":"drifted"}\n')
      expect((await runHeadless(patchOn, 'run synthetic coding check drifted oracle')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(4)
      writeTrustedAssertion(evidenceRoot, oracleBody)

      const snapshotB = commitWorkspaceDrift(workspace, 'notes.txt', 'commit-B-after-A-grant\n')
      expect(snapshotB).not.toBe(snapshotA)
      expect((await runHeadless(patchOn, 'run synthetic coding check in B after grant A')).exitCode).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(4)

      // Non-git workspace with its own RSH_HOME (so shipped profile binds nonGitWs cwd) -> missing-snapshot -> rejected
      const nonGitRshHome = join(sandbox, 'rsh-home-nongit')
      const nonGitEvRoot = join(nonGitRshHome, 'rsi', 'evidence')
      writeWorkspaceGrant(join(nonGitEvRoot, 'grants.json'), nonGitWs, snapshotA, oracleSha)
      const nonGitRes = await execa(
        process.execPath,
        buildDshArgs(['--profile', 'native-headless', '--patch', patchOn, 'run synthetic coding check non-git']),
        {
          cwd: nonGitWs,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: isolatedHome,
            RSH_HOME: nonGitRshHome,
            DEEPSEEK_API_KEY: 'headless-p2-key',
            RSH_TELEMETRY_DISABLED: '1',
          },
          timeout: 60_000,
          reject: false,
        },
      )
      expect(nonGitRes.exitCode, nonGitRes.stderr).toBe(0)
      expect(readExportedSamples(nonGitEvRoot)).toHaveLength(0)

      const cfg = parseTaskEvidenceConfig({ enabled: true, rshHome })
      const audit = readTaskEvidenceAuditLog(cfg)
      const nonGitAudit = readTaskEvidenceAuditLog(parseTaskEvidenceConfig({ enabled: true, rshHome: nonGitRshHome }))
      expect(audit.some(entry => entry.reason === 'contradictory-success-outcome')).toBe(true)
      expect(audit.some(entry => entry.reason === 'unmatched-run-execution')).toBe(true)
      expect(audit.some(entry => entry.reason === 'dirty-worktree')).toBe(true)
      expect(audit.some(entry => entry.reason === 'snapshot-drifted-during-turn')).toBe(true)
      expect(audit.some(entry => entry.reason === 'assertion-mismatch')).toBe(true)
      expect(audit.some(entry => entry.reason === 'unpinned-snapshot')).toBe(true)
      expect(nonGitAudit.some(entry => entry.reason === 'missing-snapshot')).toBe(true)

      // 8. Symlink evidenceRoot failure must NOT change the user task exit code (0)
      const realBadDir = join(sandbox, 'real-bad-ev')
      mkdirSync(realBadDir, { recursive: true })
      const symBadDir = join(sandbox, 'sym-bad-ev')
      symlinkSync(realBadDir, symBadDir)
      const patchBadEv = join(sandbox, 'patch-bad-ev.json')
      writeJson(patchBadEv, {
        formatVersion: 1,
        installations: [piAiPatch, { id: 'task-evidence', config: { enabled: true, evidenceRoot: symBadDir } }],
      })
      expect((await runHeadless(patchBadEv, 'headless symlink evidence root')).exitCode).toBe(0)
    } finally {
      await server.close()
    }
  })

  it('enforces honest SDK classification, drift/missing refusal, confined Python replay, and post-export revocation', async () => {
    const sandbox = makeTempDir('p2-sdk-e2e-')
    const isolatedHome = join(sandbox, 'home')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    mkdirSync(isolatedHome, { recursive: true })

    const snapshotA = initCandidateGitRepo(workspace)
    const oracleBody = readFileSync(P2_ORACLE_PATH, 'utf8')
    const oracleSha = createHash('sha256').update(oracleBody).digest('hex')
    const behaviorSha = sha256File(join(workspace, 'behavior.py'))
    const evidenceRoot = join(rshHome, 'rsi', 'evidence')

    const grantsPath = join(evidenceRoot, 'grants.json')
    const revocationsPath = join(evidenceRoot, 'revocations.json')
    writeJson(revocationsPath, JSON.parse(readFileSync(P2_REVOCATIONS_PATH, 'utf8')))
    writeWorkspaceGrant(grantsPath, workspace, snapshotA, oracleSha)
    writeTrustedAssertion(evidenceRoot, oracleBody)

    const releaseSlowReplies: (() => void)[] = []
    let onSlowStarted: (() => void) | undefined
    const awaitNextSlowStart = () => new Promise<void>((resolve) => { onSlowStarted = resolve })
    let slowStartedPromise = awaitNextSlowStart()
    const bindObservation = createTurnObservationBinder({
      evidenceRoot,
      workspace,
      repoSnapshot: snapshotA,
      oracleSha,
    })
    const server = await startMockOpenAiServer(async (capture) => {
      await bindObservation.apply(capture.rawBody)
      if (capture.rawBody.includes('sdk cancel mid turn')) {
        onSlowStarted?.()
        onSlowStarted = undefined
        await new Promise<void>((resolve) => { releaseSlowReplies.push(resolve) })
        return { content: 'never-reached' }
      }
      return { content: 'sdk-ok' }
    })

    try {
      const patchOn = join(sandbox, 'sdk-patch-on.json')
      writeJson(patchOn, {
        formatVersion: 1,
        installations: [
          {
            id: 'pi-ai',
            config: {
              providers: {
                'deepseek-official': {
                  apiKeyEnv: 'DEEPSEEK_API_KEY',
                  api: 'openai-completions',
                  baseURL: server.baseURL,
                  models: [{ id: 'sdk-p2-fixture' }],
                },
              },
            },
          },
          { id: 'task-evidence', config: { enabled: true } },
        ],
      })

      const sdk = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOn })
      try {
        const initRes = await sdk.rpc('initialize', {
          cwd: workspace,
          provider: 'deepseek-official',
          model: 'sdk-p2-fixture',
        })
        expect(initRes.error).toBeUndefined()

        // Contradictory observation bound to this execution is rejected. The next turn has no matching observation and must not borrow it.
        bindObservation.queue('sdk clean contradictory', { outcome: 'reproduced' })
        const pBad = await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-session-contradict',
          contentBlocks: [{ type: 'text', text: 'sdk clean contradictory' }],
        })
        expect(pBad.error).toBeUndefined()
        await sdk.waitForIdle('sdk-p2-session-contradict')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
        const pNoBorrow = await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-session-no-borrow',
          contentBlocks: [{ type: 'text', text: 'sdk no observation after contradict' }],
        })
        expect(pNoBorrow.error).toBeUndefined()
        await sdk.waitForIdle('sdk-p2-session-no-borrow')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

        bindObservation.queue('sdk missing execution id', { outcome: 'not-reproduced', omitExecutionId: true })
        const pMissingId = await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-missing-id',
          contentBlocks: [{ type: 'text', text: 'sdk missing execution id' }],
        })
        expect(pMissingId.error).toBeUndefined()
        await sdk.waitForIdle('sdk-p2-missing-id')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

        writeFileSync(join(workspace, 'behavior.py'), 'AUTO_REFRESH = True  # sdk-start-worktree\n', 'utf8')
        bindObservation.queue('sdk dirty worktree start', { outcome: 'not-reproduced' })
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-dirty-worktree',
          contentBlocks: [{ type: 'text', text: 'sdk dirty worktree start' }],
        })
        await sdk.waitForIdle('sdk-p2-dirty-worktree')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
        restoreWorkspace(workspace, snapshotA)
        writeFileSync(join(workspace, 'behavior.py'), 'AUTO_REFRESH = True  # sdk-start-index\n', 'utf8')
        execFileSync('git', ['add', '--', 'behavior.py'], { cwd: workspace, stdio: 'ignore' })
        bindObservation.queue('sdk dirty index start', { outcome: 'not-reproduced' })
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-dirty-index',
          contentBlocks: [{ type: 'text', text: 'sdk dirty index start' }],
        })
        await sdk.waitForIdle('sdk-p2-dirty-index')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
        restoreWorkspace(workspace, snapshotA)
        bindObservation.queue('sdk mid worktree', { outcome: 'not-reproduced', dirtyMidTurn: 'worktree' })
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-mid-worktree',
          contentBlocks: [{ type: 'text', text: 'sdk mid worktree' }],
        })
        await sdk.waitForIdle('sdk-p2-mid-worktree')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
        restoreWorkspace(workspace, snapshotA)
        bindObservation.queue('sdk mid index', { outcome: 'not-reproduced', dirtyMidTurn: 'index' })
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-mid-index',
          contentBlocks: [{ type: 'text', text: 'sdk mid index' }],
        })
        await sdk.waitForIdle('sdk-p2-mid-index')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(0)
        restoreWorkspace(workspace, snapshotA)

        // 1. Ordinary completed turn with an observation bound to this execution -> not-reproduced / none
        bindObservation.queue('sdk ordinary success', { outcome: 'not-reproduced' })
        const p1 = await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-session-1',
          contentBlocks: [{ type: 'text', text: 'sdk ordinary success' }],
        })
        expect(p1.error).toBeUndefined()
        await sdk.waitForIdle('sdk-p2-session-1')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(1)

        const sdkAuditPathEarly = join(evidenceRoot, 'audit.jsonl')
        const sdkAuditBeforeConsume = readFileSync(sdkAuditPathEarly, 'utf8')
        bindObservation.queue('sdk consume io fail', { outcome: 'not-reproduced', blockConsume: true })
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-consume-fail',
          contentBlocks: [{ type: 'text', text: 'sdk consume io fail' }],
        })
        await sdk.waitForIdle('sdk-p2-consume-fail')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(1)
        expect(readFileSync(sdkAuditPathEarly, 'utf8')).toBe(sdkAuditBeforeConsume)
        expect(existsSync(join(evidenceRoot, 'runs', 'ws_p2fixture01.json'))).toBe(true)
        chmodSync(join(evidenceRoot, 'runs'), 0o700)
        bindObservation.queue('sdk consume io retry', { outcome: 'not-reproduced' })
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-consume-retry',
          contentBlocks: [{ type: 'text', text: 'sdk consume io retry' }],
        })
        await sdk.waitForIdle('sdk-p2-consume-retry')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(2)
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-consume-nodup',
          contentBlocks: [{ type: 'text', text: 'sdk consume io nodup' }],
        })
        await sdk.waitForIdle('sdk-p2-consume-nodup')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(2)

        bindObservation.queue('sdk restored live observation', { outcome: 'not-reproduced', observeContent: 'live' })
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-restored-live',
          contentBlocks: [{ type: 'text', text: 'sdk restored live observation' }],
        })
        await sdk.waitForIdle('sdk-restored-live')
        expect(readExportedSamples(evidenceRoot)).toHaveLength(2)
        expect(readTaskEvidenceAuditLog(parseTaskEvidenceConfig({ enabled: true, rshHome })).at(-1)?.reason)
          .toBe('unverified-observation-content')

        // The product cancellation follows the in-flight observation of A and worktree restoration.
        bindObservation.queue('sdk cancel mid turn', { outcome: 'reproduced', observeContent: 'pinned' })
        const p2 = await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-session-2',
          contentBlocks: [{ type: 'text', text: 'sdk cancel mid turn' }],
        })
        expect(p2.error).toBeUndefined()
        await slowStartedPromise
        const cancelRes = await sdk.rpc('session/cancel', { sessionId: 'sdk-p2-session-2' })
        expect(cancelRes.result).toEqual({ cancelled: true })
        await sdk.waitForIdle('sdk-p2-session-2')
        for (const fn of releaseSlowReplies.splice(0)) fn()

        // 3b. Consecutive Turn 2 fails WITHOUT refreshing run record -> must NOT borrow Turn 1's consumed record; failed count stays 1
        slowStartedPromise = awaitNextSlowStart()
        const p2b = await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-session-2b',
          contentBlocks: [{ type: 'text', text: 'sdk cancel mid turn missing run' }],
        })
        expect(p2b.error).toBeUndefined()
        await slowStartedPromise
        const cancelRes2 = await sdk.rpc('session/cancel', { sessionId: 'sdk-p2-session-2b' })
        expect(cancelRes2.result).toEqual({ cancelled: true })
        await sdk.waitForIdle('sdk-p2-session-2b')
        for (const fn of releaseSlowReplies.splice(0)) fn()
        const sdkSamplesAfterConsec = readExportedSamples(evidenceRoot)
        expect(sdkSamplesAfterConsec).toHaveLength(3)
        expect(sdkSamplesAfterConsec.filter(s => s.doc.failure_class === 'refresh-observation-order')).toHaveLength(1)

        // 4. Missing assertion & drifted assertion & cross-workspace run record on SDK -> all refused cleanly
        rmSync(join(evidenceRoot, 'assertions', 'original-session-before-reselect.json'))
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-missing-assert',
          contentBlocks: [{ type: 'text', text: 'sdk missing assertion' }],
        })
        await sdk.waitForIdle('sdk-p2-missing-assert')

        writeTrustedAssertion(evidenceRoot, '{"catalog":"drifted"}\n')
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-drift-assert',
          contentBlocks: [{ type: 'text', text: 'sdk drifted assertion' }],
        })
        await sdk.waitForIdle('sdk-p2-drift-assert')
        writeTrustedAssertion(evidenceRoot, oracleBody)

        bindObservation.queue('sdk cross scope', { outcome: 'not-reproduced', workspaceScope: 'ws_other0001' })
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-cross-ws',
          contentBlocks: [{ type: 'text', text: 'sdk cross scope' }],
        })
        await sdk.waitForIdle('sdk-p2-cross-ws')

        // 5. Audit I/O failure on SDK leaves existing 3 samples intact, keeps idle settlement, and retry exports #4
        bindObservation.queue('sdk ro audit', { outcome: 'not-reproduced' })
        bindObservation.queue('sdk retry after audit', { outcome: 'not-reproduced' })
        const sdkAuditPath = join(evidenceRoot, 'audit.jsonl')
        chmodSync(sdkAuditPath, 0o400)
        try {
          await sdk.rpc('session/prompt', {
            sessionId: 'sdk-p2-audit-ro',
            contentBlocks: [{ type: 'text', text: 'sdk ro audit' }],
          })
          await sdk.waitForIdle('sdk-p2-audit-ro')
          expect(readExportedSamples(evidenceRoot)).toHaveLength(3)
        } finally {
          chmodSync(sdkAuditPath, 0o600)
        }
        await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-audit-retry',
          contentBlocks: [{ type: 'text', text: 'sdk retry after audit' }],
        })
        await sdk.waitForIdle('sdk-p2-audit-retry')
      } finally {
        await sdk.close()
      }

      const samples = readExportedSamples(evidenceRoot)
      expect(samples).toHaveLength(4)
      const sdkAuditPreReplay = readTaskEvidenceAuditLog(parseTaskEvidenceConfig({ enabled: true, rshHome }))
      expect(sdkAuditPreReplay.some(entry => entry.reason === 'contradictory-success-outcome')).toBe(true)
      expect(sdkAuditPreReplay.some(entry => entry.reason === 'unmatched-run-execution')).toBe(true)
      expect(sdkAuditPreReplay.some(entry => entry.reason === 'dirty-worktree')).toBe(true)
      expect(sdkAuditPreReplay.some(entry => entry.reason === 'snapshot-drifted-during-turn')).toBe(true)
      expect(sdkAuditPreReplay.some(entry => entry.reason === 'missing-assertion')).toBe(true)
      expect(sdkAuditPreReplay.some(entry => entry.reason === 'assertion-mismatch')).toBe(true)
      expect(sdkAuditPreReplay.some(entry => entry.reason === 'cross-workspace')).toBe(true)
      const cleanSample = samples.find(sample => (sample.doc.redacted_result as { outcome?: string }).outcome === 'not-reproduced')
      const abortedSample = samples.find(sample => (sample.doc.redacted_result as { turn_end_kind?: string }).turn_end_kind === 'aborted')
      expect(cleanSample).toBeDefined()
      expect(cleanSample!.doc.failure_class).toBe('none')
      expect(abortedSample).toBeDefined()
      expect(abortedSample!.doc.repo_snapshot).toBe(snapshotA)
      expect((abortedSample!.doc.redacted_result as { exit_code: number; turn_end_kind: string })).toMatchObject({
        exit_code: 130,
        turn_end_kind: 'aborted',
      })
      expect(abortedSample!.doc.evidence_id).not.toBe('sdk-p2-session-2')

      // Snapshot drift A -> B on SDK refuses export (no B-as-A stamping)
      const snapshotB = commitWorkspaceDrift(workspace, 'drift.txt', 'sdk-drift-B\n')
      expect(snapshotB).not.toBe(snapshotA)
      const sdkDrift = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOn })
      try {
        await sdkDrift.rpc('initialize', { cwd: workspace, provider: 'deepseek-official', model: 'sdk-p2-fixture' })
        await sdkDrift.rpc('session/prompt', {
          sessionId: 'sdk-p2-drift-b',
          contentBlocks: [{ type: 'text', text: 'sdk ordinary after drift' }],
        })
        await sdkDrift.waitForIdle('sdk-p2-drift-b')
      } finally {
        await sdkDrift.close()
      }
      expect(readExportedSamples(evidenceRoot)).toHaveLength(4)

      // Reset workspace back to A for Python confined isolated replay
      execFileSync('git', ['reset', '--hard', snapshotA], { cwd: workspace, stdio: 'ignore' })

      // 4. Hand SDK-exported reproduced sample to Python clean-environment isolated replay
      const keyBytes = Buffer.from(readFileSync(P2_SCORER_KEY_PATH, 'utf8').trim(), 'utf8')
      const receiptUnsigned = {
        behavior_sha256: behaviorSha,
        evidence_id: abortedSample!.doc.evidence_id as string,
        evidence_sha256: sha256File(abortedSample!.path),
        oracle_sha256: oracleSha,
        schema: 'ReplayReceipt.v1',
        signer: 'offline-scorer',
        trial_id: 'trial_sdk_e2e_cancel_01',
        workspace_scope: 'ws_p2fixture01',
      }
      const signedPayload = JSON.stringify(receiptUnsigned, Object.keys(receiptUnsigned).sort())
      const receipt = {
        ...receiptUnsigned,
        hmac_sha256: createHmac('sha256', keyBytes).update(signedPayload, 'utf8').digest('hex'),
      }
      const receiptPath = join(sandbox, 'sdk-replay-receipt.json')
      writeJson(receiptPath, receipt)

      const auditPath = join(evidenceRoot, 'audit.jsonl')
      const pyScript = [
        'import json, sys',
        'from pathlib import Path',
        'from rsi.task_evidence import TaskEvidenceError, verify_and_replay_evidence',
        'try:',
        '    outcome = verify_and_replay_evidence(',
        '        evidence_path=Path(sys.argv[1]),',
        '        receipt_path=Path(sys.argv[2]),',
        '        behavior_path=Path(sys.argv[3]),',
        '        oracle_path=Path(sys.argv[4]),',
        '        scorer_key_path=Path(sys.argv[5]),',
        '        grants_path=Path(sys.argv[6]),',
        '        revocations_path=Path(sys.argv[7]),',
        '        workspace_root=Path(sys.argv[8]),',
        '        pinned_repo_snapshot=sys.argv[9],',
        '        pinned_workspace_scope="ws_p2fixture01",',
        '        live_grant_id="grant_p2_fixture_live",',
        '        vocab=json.loads(Path(sys.argv[10]).read_text(encoding="utf-8")),',
        '        now_utc="2026-12-16T12:00:00Z",',
        '        audit_log_path=Path(sys.argv[11]),',
        '    )',
        '    print(json.dumps({"evidence_id": outcome.evidence_id, "catalog": outcome.snapshot["catalog"], "observed": outcome.snapshot["observed"]}))',
        'except TaskEvidenceError as exc:',
        '    print(json.dumps({"error": exc.code}))',
        '    raise SystemExit(2)',
      ].join('\n')

      const runPyReplay = () => execa('python3', [
        '-c', pyScript,
        abortedSample!.path,
        receiptPath,
        join(workspace, 'behavior.py'),
        P2_ORACLE_PATH,
        P2_SCORER_KEY_PATH,
        grantsPath,
        revocationsPath,
        workspace,
        snapshotA,
        P2_VOCAB_PATH,
        auditPath,
      ], {
        env: {
          PATH: process.env.PATH ?? '',
          PYTHONPATH: join(REPO_ROOT, 'rsi', 'src'),
          PYTHONDONTWRITEBYTECODE: '1',
        },
        reject: false,
      })

      const pyRes = await runPyReplay()
      expect(pyRes.exitCode, pyRes.stderr).toBe(0)
      expect(JSON.parse(pyRes.stdout)).toEqual({
        evidence_id: abortedSample!.doc.evidence_id,
        catalog: 'initial',
        observed: 'original-session',
      })

      // 5. Post-export revocation MUST block subsequent Python replay immediately
      await revokeTaskEvidenceGrant(parseTaskEvidenceConfig({ enabled: true, rshHome }), 'grant_p2_fixture_live', 'post-export-revoke', '2026-12-16T12:05:00Z')
      const revokedPyRes = await runPyReplay()
      expect(revokedPyRes.exitCode).toBe(2)
      expect(JSON.parse(revokedPyRes.stdout)).toEqual({ error: 'revoked-grant' })

      const audit = readTaskEvidenceAuditLog(parseTaskEvidenceConfig({ enabled: true, rshHome }))
      expect(audit.filter(e => e.action === 'export')).toHaveLength(4)
      expect(audit.some(e => e.action === 'replay')).toBe(true)
      expect(audit.some(e => e.action === 'revoke' && e.reason === 'revoked')).toBe(true)
      expect(audit.some(e => e.action === 'reject' && e.reason === 'revoked-grant')).toBe(true)
    } finally {
      for (const fn of releaseSlowReplies.splice(0)) fn()
      await server.close()
    }
  })
})
