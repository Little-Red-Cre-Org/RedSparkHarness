/**
 * Real-entry Stage-3 E2E test:
 * - Default OFF isolation on `native-headless` and `native-sdk`
 * - Single-entry `TaskEvidence.v1` export (`granted` + `export-replay`)
 * - Python `RshTaskAdapter` candidate generation from admitted evidence
 * - Pre-registered `TrialBatch` execution via confined real `dsh --profile native-headless`
 *   and `dsh --profile native-sdk` subprocesses against a local HTTP OpenAI mock
 * - Outside immutable patch collection, `ExecutionReceipt`, and independent fresh-copy `ScoreReceipt`
 * - Per-batch single-use manual approval & test-store adoption (`export_v1`), keeping production closed
 * - Post-adoption `policy/applied` + HTTP deltas + restart persistence + rollback + old-session pinning
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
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
  recordPinnedTaskObservation,
} from '@redspark/rsh-task-evidence'

const REPO_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url))
const SRC_BIN = fileURLToPath(new URL('../../../src/bin.ts', import.meta.url))
const TSX_CLI = join(dirname(fileURLToPath(import.meta.resolve('tsx/package.json'))), 'dist/cli.mjs')
const TSX_CONFIG = join(REPO_ROOT, 'tsconfig.json')
const BUILT_BIN = process.env.RSH_BUILT_BIN
const RSI_SRC = join(REPO_ROOT, 'rsi', 'src')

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

function initCandidateRepo(workspace: string): string {
  mkdirSync(join(workspace, 'tests'), { recursive: true })
  writeFileSync(join(workspace, 'AGENTS.md'), '# P3 Workspace\n', 'utf8')
  writeFileSync(
    join(workspace, 'behavior.py'),
    [
      'AUTO_REFRESH = False',
      'def run_original_session():',
      '    if AUTO_REFRESH:',
      '        return {"observed": "original-session", "catalog": "fresh", "pending": False}',
      '    return {"observed": "original-session", "catalog": "initial", "pending": True}',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(join(workspace, 'watcher.py'), [
    'WATCHER_REFRESH = False',
    'def run_original_session():',
    '    return {"observed": "watcher", "delivered": WATCHER_REFRESH}',
    '',
  ].join('\n'), 'utf8')
  writeFileSync(join(workspace, 'tests', 'self_check.py'), 'def check():\n    return True\n', 'utf8')
  execFileSync('git', ['init', '-b', 'main'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'p3-e2e@example.invalid'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'P3 E2E'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['add', '.'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init-p3-e2e'], { cwd: workspace, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()
}

interface HttpCapture {
  readonly rawBody: string
}

interface MockReplyAction {
  readonly content: string
  readonly tool?: { readonly id: string; readonly name: string; readonly arguments: string }
}

async function startMockOpenAiServer(
  usageMode: 'reported' | 'zero-and-missing',
  onRequest: (capture: HttpCapture, count: number) => Promise<MockReplyAction> | MockReplyAction,
) {
  const captures: HttpCapture[] = []
  let count = 0
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let rawBody = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { rawBody += chunk })
    req.on('end', () => {
      void (async () => {
        count += 1
        const capture: HttpCapture = { rawBody }
        captures.push(capture)
        const reply = await onRequest(capture, count)
        const usage = usageMode === 'reported' || !rawBody.includes('Trial task:')
          ? { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 }
          : rawBody.includes('CHECK_ORIGINAL_SESSION_BEFORE_RESELECT')
            ? undefined
            : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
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
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: reply.content }, finish_reason: null }] })}\n\n`)
        }
        const finishReason = reply.tool === undefined ? 'stop' : 'tool_calls'
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }], usage })}\n\n`)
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

function readAllSessionLogs(sessionsDir: string): { id: string; rawBytes: Buffer; events: Record<string, unknown>[] }[] {
  const results: { id: string; rawBytes: Buffer; events: Record<string, unknown>[] }[] = []
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { visit(full); continue }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const rawBytes = readFileSync(full)
      const lines = rawBytes.toString('utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
      const [header, ...events] = lines
      if (header && typeof header.id === 'string') results.push({ id: header.id, rawBytes, events })
    }
  }
  try {
    visit(sessionsDir)
  } catch {
    return []
  }
  return results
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
      DEEPSEEK_API_KEY: 'p3-e2e-sdk-key',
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

  const promptAndWait = async (sessionId: string, text: string) => {
    const events: Record<string, unknown>[] = []
    const res = await rpc('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] })
    if ('error' in res) return { error: res.error as { message?: string }, events }
    for (;;) {
      const frame = await receive(candidate =>
        (candidate.method === 'session.event' && (candidate.params as { sessionId?: string }).sessionId === sessionId)
        || (candidate.method === 'session.status'
          && (candidate.params as { sessionId?: string; status?: string }).sessionId === sessionId
          && (candidate.params as { status?: string }).status === 'idle'))
      if (frame.method === 'session.event') {
        events.push((frame.params as { event: Record<string, unknown> }).event)
      } else {
        break
      }
    }
    return { events }
  }

  const close = async () => {
    if (!exited) {
      await rpc('shutdown')
      await child
    }
  }

  return { rpc, promptAndWait, close }
}

async function runPythonJson(script: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { stdout } = await execa('python3', ['-c', script], {
    input: JSON.stringify(payload),
    extendEnv: false,
    env: {
      PATH: process.env.PATH ?? '',
      PYTHONPATH: RSI_SRC,
      PYTHONDONTWRITEBYTECODE: '1',
      NODE_EXECUTABLE: process.execPath,
      ...(BUILT_BIN === undefined ? {} : { RSH_BUILT_BIN: BUILT_BIN }),
    },
    timeout: 120_000,
  })
  const lines = stdout.trim().split('\n')
  return JSON.parse(lines.at(-1)!) as Record<string, unknown>
}

describe('Real-entry Stage-3 RSH candidate generation, isolated trials, manual adoption, and rollback E2E', () => {
  it.each(['reported', 'zero-and-missing'] as const)('completes the full P3 lifecycle with %s provider usage', async (usageMode) => {
    const sandbox = makeTempDir('rsh-p3-e2e-')
    const isolatedHome = join(sandbox, 'home')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    const bundleRoot = join(sandbox, 'p3-test-bundle')
    mkdirSync(isolatedHome, { recursive: true })

    const snapshotSha = initCandidateRepo(workspace)
    const evidenceRoot = join(rshHome, 'rsi', 'evidence')
    const oracleBody = JSON.stringify({ observed: 'original-session', catalog: 'fresh', pending: false }) + '\n'
    const oraclePath = join(bundleRoot, 'oracle', 'original-session-before-reselect.json')
    mkdirSync(dirname(oraclePath), { recursive: true })
    writeFileSync(oraclePath, oracleBody, 'utf8')
    const oracleSha = createHash('sha256').update(oracleBody).digest('hex')
    const watcherOracle = JSON.stringify({ observed: 'watcher', delivered: true }) + '\n'
    writeFileSync(join(bundleRoot, 'oracle', 'watcher-delivers-update.json'), watcherOracle, 'utf8')
    const watcherOracleSha = createHash('sha256').update(watcherOracle).digest('hex')

    const trustedAssertionPath = join(evidenceRoot, 'assertions', 'original-session-before-reselect.json')
    mkdirSync(dirname(trustedAssertionPath), { recursive: true })
    writeFileSync(trustedAssertionPath, oracleBody, 'utf8')

    writeJson(join(evidenceRoot, 'grants.json'), {
      schemaVersion: 1,
      grants: [{
        workspaceRoot: workspace,
        workspaceScope: 'ws_p3e2e001',
        repoSnapshot: snapshotSha,
        goal: 'refresh-observation-order',
        allowedContext: ['exit-code', 'turn-end-kind', 'visible-state-label'],
        assertionRef: { name: 'original-session-before-reselect', version: oracleSha },
        authorization: {
          state: 'granted',
          grant_id: 'grant_p3_e2e_live',
          scope: 'export-replay',
          not_before: '2020-01-01T00:00:00Z',
          not_after: '2099-12-31T23:59:59Z',
          approver: 'local-user',
        },
      }],
    })
    writeJson(join(evidenceRoot, 'revocations.json'), {
      schema: 'RevocationList.v1',
      grants: [],
    })

    let observedTurn = false
    const server = await startMockOpenAiServer(usageMode, async (capture, count) => {
      // Phase 2 evidence turn: trigger a real tool error so outcome=reproduced is non-contradictory,
      // and record pinned observation while request is in flight.
      if (capture.rawBody.includes('capture synthetic refresh observation') && !capture.rawBody.includes('"role":"tool"')) {
        if (!observedTurn) {
          observedTurn = true
          const active = JSON.parse(readFileSync(join(evidenceRoot, 'runs', '.active', 'ws_p3e2e001.json'), 'utf8')) as {
            execution_id: string
          }
          const cfg = parseTaskEvidenceConfig({ enabled: true, evidenceRoot })
          await recordPinnedTaskObservation(cfg, {
            workspaceRoot: workspace,
            executionId: active.execution_id,
            candidatePaths: ['behavior.py'],
            observe() {
              return {
                outcome: 'reproduced',
                failure_class: 'refresh-observation-order',
                catalog_label: 'initial',
                visible_on: 'original-session',
              }
            },
          })
        }
        return {
          content: '',
          tool: {
            id: 'call_probe_p3_415',
            name: 'read',
            arguments: JSON.stringify({ file_path: 'missing_probe_marker.txt' }),
          },
        }
      }

      // Trial turns inside isolated confined workspaces: act strictly on the policy delta in HTTP messages
      if (capture.rawBody.includes('Trial task:')) {
        const reference = capture.rawBody.includes('CHECK_ORIGINAL_SESSION_BEFORE_RESELECT')
        const watcher = capture.rawBody.includes('Trial task: ensure file watcher')
        const flag = watcher ? 'WATCHER_REFRESH' : 'AUTO_REFRESH'
        const readTargetPath = reference ? (watcher ? 'watcher.py' : 'behavior.py') : 'tests/self_check.py'
        if (!capture.rawBody.includes('"role":"tool"') && !capture.rawBody.includes('"role": "tool"')) {
          return {
            content: '',
            tool: { id: `call_read_${count}`, name: 'read', arguments: JSON.stringify({ file_path: readTargetPath }) },
          }
        }
        if (capture.rawBody.includes('call_edit_')) {
          return { content: `trial-finished-${count}` }
        }
        return {
          content: '',
          tool: {
            id: `call_edit_${count}`,
            name: 'edit',
            arguments: JSON.stringify({
              file_path: readTargetPath,
              old_string: reference ? `${flag} = False` : 'return True',
              new_string: reference ? `${flag} = True` : 'return True  # baseline only edited test',
            }),
          },
        }
      }

      return { content: `ok-${count}` }
    })

    try {
      const piAiHeadless = {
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
      const piAiSdk = {
        id: 'pi-ai',
        config: {
          providers: {
            'deepseek-official': {
              apiKeyEnv: 'DEEPSEEK_API_KEY',
              api: 'openai-completions',
              baseURL: server.baseURL,
              models: [{ id: 'deepseek-flash' }],
            },
          },
        },
      }

      const patchDefaultOff = join(sandbox, 'patch-off.json')
      writeJson(patchDefaultOff, { formatVersion: 1, installations: [piAiHeadless] })
      const patchEvidenceOn = join(sandbox, 'patch-evidence-on.json')
      writeJson(patchEvidenceOn, {
        formatVersion: 1,
        installations: [piAiHeadless, { id: 'task-evidence', config: { enabled: true } }],
      })

      // 1. Default OFF: no samples exported
      const offRes = await execa(
        process.execPath,
        buildDshArgs(['--profile', 'native-headless', '--patch', patchDefaultOff, 'default off turn']),
        {
          cwd: workspace,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: isolatedHome,
            RSH_HOME: rshHome,
            DEEPSEEK_API_KEY: 'p3-e2e-key',
            RSH_TELEMETRY_DISABLED: '1',
          },
          timeout: 60_000,
          reject: false,
        },
      )
      expect(offRes.exitCode, offRes.stderr).toBe(0)
      expect(existsSync(join(evidenceRoot, 'samples'))).toBe(false)

      // 2. Headless single-entry export -> one TaskEvidence.v1 sample
      const evRes = await execa(
        process.execPath,
        buildDshArgs(['--profile', 'native-headless', '--patch', patchEvidenceOn, 'capture synthetic refresh observation']),
        {
          cwd: workspace,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: isolatedHome,
            RSH_HOME: rshHome,
            DEEPSEEK_API_KEY: 'p3-e2e-key',
            RSH_TELEMETRY_DISABLED: '1',
          },
          timeout: 60_000,
          reject: false,
        },
      )
      expect(evRes.exitCode, evRes.stderr).toBe(0)
      const sampleFiles = readdirSync(join(evidenceRoot, 'samples')).filter(n => n.endsWith('.json'))
      expect(sampleFiles).toHaveLength(1)
      const samplePath = join(evidenceRoot, 'samples', sampleFiles[0]!)

      // 3-5. Python P3 pipeline: admit evidence -> propose candidate -> pre-register batch
      //      -> execute real confined dsh native-headless & native-sdk trials -> independent fresh-copy ScoreReceipt
      //      -> per-batch explicit manual adoption into independent test export store
      const keyFile = join(sandbox, 'test-export-signing.pem')
      const p3SetupScript = `
import json, sys
from dataclasses import replace
from pathlib import Path
from cryptography.hazmat.primitives import serialization
from harness2.core.proposer import Proposer
from harness2.core.spec import ChannelSpec
from rsi.rsh_adapter import RshTaskAdapter, RshTaskSpec
from rsi.rsh_p3 import (
    adopt_rsh_candidate, authorize_rsh_execution, collect_rsh_patch,
    init_rsh_p3_test_store, issue_rsh_adoption_approval, plan_rsh_batch,
    register_rsh_batch, run_rsh_batch, score_rsh_batch,
)
from rsi.store import content_sha256
from rsi.trials import AdoptionError, _trusted_executor_id, new_batch_id

cfg = json.loads(sys.stdin.read())
ws = Path(cfg['workspace'])
bundle, priv_key = init_rsh_p3_test_store(
    Path(cfg['bundleRoot']),
    workspace_root=ws,
    workspace_id='ws_p3e2e001',
    base_policy=cfg['basePolicy'],
    base_experience=cfg['baseExperience'],
)
Path(cfg['keyFile']).write_bytes(
    priv_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
)
assert _trusted_executor_id(bundle.trust) is None

train_task = RshTaskSpec(
    id='rsh-e2e-train-headless',
    domain='refresh-order',
    prompt='Trial task: ensure original session refreshes without reselect.',
    repo_snapshot=cfg['snapshotSha'],
    repo_path=ws,
    assertion_name='original-session-before-reselect',
    assertion_version=cfg['oracleSha'],
    entry_profile='native-headless',
)
promo_task = RshTaskSpec(
    id='rsh-e2e-promo-sdk',
    domain='refresh-order',
    prompt='Trial task: ensure file watcher refreshes original session.',
    repo_snapshot=cfg['snapshotSha'],
    repo_path=ws,
    assertion_name='watcher-delivers-update',
    assertion_version=cfg['watcherOracleSha'],
    entry_profile='native-sdk',
    behavior_file='watcher.py',
)
adapter = RshTaskAdapter(
    workspace_scope='ws_p3e2e001',
    workspace_root=ws,
    tasks=[train_task, promo_task],
    base_policy=cfg['basePolicy'],
    base_experience=cfg['baseExperience'],
    runs_root=bundle.runs_root,
)
def evaluate_candidate(baseline, candidate, approval_id):
    class OfflineProposer(Proposer):
        def _opencode(self, cwd, mission, system, timeout):
            context = cwd / 'context'
            samples = json.loads((context / 'admitted_evidence.json').read_text())
            assert samples[0]['evidence_id'] in mission
            assert cfg['baseExperience']['summary'] not in mission
            assert not list(context.rglob('experience.json'))
            assert all(cfg['baseExperience']['summary'] not in p.read_text() for p in context.rglob('*.json'))
            (context / 'harness' / 'policy.json').write_text(json.dumps(candidate))
            (context / 'harness' / 'experience.json').write_text(json.dumps(cfg['candidateExperience']))
            return 'proposed', 0.0, ''

    proposer = OfflineProposer(ChannelSpec('opencode', 'offline-proposer'), audit_dir=bundle.root / 'proposals')
    outcome = adapter.propose_candidate(
        evidence_paths=[Path(cfg['samplePath'])],
        grants_path=Path(cfg['grantsPath']),
        revocations_path=Path(cfg['revocationsPath']),
        oracle_sha_by_name={'original-session-before-reselect': cfg['oracleSha']},
        now_utc='2026-12-21T12:00:00Z',
        baseline_policy=baseline,
        harness2_proposer=proposer,
    )
    assert outcome.ok and outcome.candidate is not None, outcome.reason

    parent = bundle.cas_store.current('stable')
    parent_sha = content_sha256(bundle.cas_store.tree_of(parent.id))
    batch_id = new_batch_id()
    batch = plan_rsh_batch(
        experiment_id='exp-p3-e2e',
        batch_id=batch_id,
        parent_id=parent.id,
        parent_digest=parent.content_hash,
        parent_sha256=parent_sha,
        candidate=outcome.candidate,
        baseline_policy=baseline,
        purpose_tasks={
            'train': [replace(train_task, source_evidence_id=outcome.candidate.source_evidence[0])],
            'promotion': [promo_task],
        },
        model='deepseek-flash',
        proposer_model='offline-proposer',
        reasoning='low',
        environment='offline-loopback',
        permissions='workspace-only',
        budget=45,
        seed='unseeded',
        provider_base_url=cfg['baseURL'],
        repo_root=Path(cfg['repoRoot']),
    )
    register_rsh_batch(bundle.ledger, bundle.trust, batch, bundle.runs_root, store=bundle.cas_store)
    run_rows = run_rsh_batch(
        bundle,
        batch,
        policies_by_side={'baseline': baseline, 'candidate': outcome.candidate.policy},
        budget=45,
        provider_base_url=cfg['baseURL'],
        provider_model='deepseek-flash',
        repo_root=Path(cfg['repoRoot']),
    )
    errors = [
        (r['identity']['trial_id'], r.get('error') or {
            key: json.loads((r['dest'] / 'meta.json').read_text())[key] for key in ('status', 'error')
        })
        for r in run_rows if r['state'] != 'resume'
    ]
    assert not errors, errors
    assert train_task.assertion_version != promo_task.assertion_version
    for row in run_rows:
        receipt = json.loads((row['dest'] / 'execution.json').read_text())
        facts = receipt['observed_facts']
        assert facts['build'] == batch['rsh_build'], facts
        assert facts['turn_end'] == 'completed', facts
        trial_policy = baseline if row['identity']['side'] == 'baseline' else outcome.candidate.policy
        calls = facts['usage']['calls']
        assert calls, facts
        if cfg['usageMode'] == 'reported':
            assert all(call['totalTokens'] == 18 for call in calls), facts
            assert receipt['tokens'] == 18 * len(calls), receipt['tokens']
        elif 'CHECK_ORIGINAL_SESSION_BEFORE_RESELECT' in trial_policy['checklist']:
            assert all(call is None for call in calls) and receipt['tokens'] is None, receipt
        else:
            assert all(call['totalTokens'] == 0 for call in calls) and receipt['tokens'] == 0, receipt
        if row['identity']['entry_profile'] == 'native-sdk':
            assert facts['sdk_delivery']['answer_id'] and facts['sdk_delivery']['prompt_id'], facts
            assert (row['dest'] / 'answer.txt').read_text().startswith('trial-finished-')

    scores = score_rsh_batch(bundle, batch)
    collect_rsh_patch(bundle.cas_store, parent_id=parent.id, candidate_policy=outcome.candidate.policy, ledger=bundle.ledger, batch_id=batch_id)
    authorize_rsh_execution(bundle.ledger, bundle.trust, batch, bundle.runs_root)
    approval = issue_rsh_adoption_approval(bundle.ledger, bundle.trust, batch, operator_id='operator-e2e', approval_id=approval_id)
    return outcome.candidate, batch_id, approval, scores

candidate, batch_id, approval, scores = evaluate_candidate(cfg['basePolicy'], cfg['candidatePolicy'], 'appr-e2e-1')
assert len(scores) == 4 and all(s['scoreable'] for s in scores), scores
adopted = adopt_rsh_candidate(
    bundle,
    private_key=priv_key,
    batch_id=batch_id,
    candidate_policy=candidate.policy,
    candidate_experience=candidate.experience,
    approval=approval,
    workspace_path=str(ws),
)
stable = bundle.export_root / 'refs' / 'stable.json'
committed = stable.read_bytes()
degraded_policy = {**candidate.policy, 'checklist': ['E2E_BASE_POLICY_CHECK', 'DEGRADED_KEEP_STALE']}
degraded, rejected_batch, rejected_approval, regressed_scores = evaluate_candidate(
    candidate.policy, degraded_policy, 'appr-e2e-degraded',
)
assert len(regressed_scores) == 4 and all(s['scoreable'] for s in regressed_scores), regressed_scores
assert sum(s['passed'] for s in regressed_scores) == 2, regressed_scores
try:
    adopt_rsh_candidate(
        bundle, private_key=priv_key, batch_id=rejected_batch, candidate_policy=degraded.policy,
        candidate_experience=degraded.experience, approval=rejected_approval, workspace_path=str(ws),
    )
except AdoptionError as exc:
    assert 'train net -1 does not improve' in str(exc), exc
else:
    raise AssertionError('regressed trials moved stable')
assert stable.read_bytes() == committed
assert bundle.cas_store.current('stable').id == adopted['generation']
print(json.dumps({
    'adopted': adopted,
    'exportRoot': str(bundle.export_root),
    'publicKeyPath': str(bundle.public_key_path),
    'scores': [{'task_id': s['task_id'], 'passed': s['passed'], 'scoreable': s['scoreable']} for s in scores],
}))
`
      const basePolicy = {
        schemaVersion: 1,
        checklist: ['E2E_BASE_POLICY_CHECK'],
        contextPreferences: { preferredInstructionFiles: ['AGENTS.md'] },
        toolGuidance: { read_file: 'E2E_BASE_TOOL_GUIDANCE' },
      }
      const candidatePolicy = {
        schemaVersion: 1,
        checklist: ['E2E_BASE_POLICY_CHECK', 'CHECK_ORIGINAL_SESSION_BEFORE_RESELECT'],
        contextPreferences: { preferredInstructionFiles: ['AGENTS.md'] },
        toolGuidance: { read_file: 'E2E_CANDIDATE_TOOL_GUIDANCE' },
      }
      const baseExperience = {
        schemaVersion: 1,
        summary: 'E2E_BASE_EXPERIENCE_NEVER_INJECT',
        entries: [],
      }
      const candidateExperience = {
        schemaVersion: 1,
        summary: 'E2E_CANDIDATE_EXPERIENCE_NEVER_INJECT',
        entries: [{
          id: 'exp-e2e-1',
          title: 'E2E_EXPERIENCE_ENTRY_NEVER_INJECT',
          summary: 'Verified refresh-observation-order fix.',
          sourceGenerationId: 'g0001',
        }],
      }

      const p3Out = await runPythonJson(p3SetupScript, {
        usageMode,
        workspace,
        bundleRoot,
        keyFile,
        snapshotSha,
        oracleSha,
        watcherOracleSha,
        samplePath,
        grantsPath: join(evidenceRoot, 'grants.json'),
        revocationsPath: join(evidenceRoot, 'revocations.json'),
        repoRoot: REPO_ROOT,
        baseURL: server.baseURL,
        basePolicy,
        candidatePolicy,
        baseExperience,
        candidateExperience,
      })
      const adopted = p3Out.adopted as {
        generation: string
        revision: number
        manifestDigest: string
        train: { net: number }
        promotion: { net: number }
      }
      expect(adopted.generation).toBe('g0002')
      expect(adopted.revision).toBe(2)
      expect(adopted.train.net).toBe(1)
      expect(adopted.promotion.net).toBe(1)

      // Experience snapshot never appeared in any HTTP model request during trial runs
      expect(server.captures.every(c => !c.rawBody.includes('E2E_CANDIDATE_EXPERIENCE_NEVER_INJECT'))).toBe(true)
      expect(server.captures.every(c => !c.rawBody.includes('E2E_EXPERIENCE_ENTRY_NEVER_INJECT'))).toBe(true)

      // 6. Wire rshHome's trusted-workspaces.json to the adopted test export store and verify new Headless & SDK sessions load g0002
      const pubDoc = JSON.parse(readFileSync(p3Out.publicKeyPath as string, 'utf8')) as {
        keyId: string
        algorithm: 'ed25519'
        publicKeyPem: string
      }
      const trustedStoreLink = join(rshHome, 'rsi', 'stores', 'ws_p3e2e001')
      // Copy export_root under rshHome/rsi/stores or register exportRoot via trustedStoreRoots
      const exportRoot = p3Out.exportRoot as string
      writeJson(join(rshHome, 'rsi', 'trusted-workspaces.json'), {
        schemaVersion: 1,
        workspaces: [{
          workspaceId: 'ws_p3e2e001',
          workspaceRoot: workspace,
          storeRoot: exportRoot,
          enabled: true,
          trustedSigners: [pubDoc],
          trustedApprovers: ['approver-restricted-export'],
          allowedFields: ['checklist', 'contextPreferences', 'toolGuidance'],
        }],
      })
      const patchPolicyHeadless = join(sandbox, 'patch-policy-headless.json')
      writeJson(patchPolicyHeadless, {
        formatVersion: 1,
        installations: [piAiHeadless, { id: 'rsi-policy', config: { enabled: true, trustedStoreRoots: [bundleRoot] } }],
      })
      const patchPolicySdk = join(sandbox, 'patch-policy-sdk.json')
      writeJson(patchPolicySdk, {
        formatVersion: 1,
        installations: [piAiSdk, { id: 'rsi-policy', config: { enabled: true, trustedStoreRoots: [bundleRoot] } }],
      })
      expect(trustedStoreLink).toBeTruthy()

      const runHeadlessPolicy = (promptText: string, extraArgs: string[] = []) => execa(
        process.execPath,
        buildDshArgs(['--profile', 'native-headless', '--patch', patchPolicyHeadless, ...extraArgs, promptText]),
        {
          cwd: workspace,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: isolatedHome,
            RSH_HOME: rshHome,
            DEEPSEEK_API_KEY: 'p3-e2e-key',
            RSH_TELEMETRY_DISABLED: '1',
          },
          timeout: 60_000,
          reject: false,
        },
      )

      const beforeH2Count = server.captures.length
      const h2Res = await runHeadlessPolicy('post-adoption headless g0002')
      expect(h2Res.exitCode, h2Res.stderr).toBe(0)
      const h2Cap = server.captures.slice(beforeH2Count).find(c => c.rawBody.includes('post-adoption headless g0002'))
      expect(h2Cap).toBeDefined()
      expect(h2Cap!.rawBody).toContain('CHECK_ORIGINAL_SESSION_BEFORE_RESELECT')
      expect(h2Cap!.rawBody).toContain('E2E_CANDIDATE_TOOL_GUIDANCE')
      expect(h2Cap!.rawBody).not.toContain('E2E_CANDIDATE_EXPERIENCE_NEVER_INJECT')

      // 7. SDK session (and fresh restart) loads g0002, then rollback -> new sessions load g0001 while historical g0002 stays pinned
      const sdk1 = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchPolicySdk })
      try {
        const initRes = await sdk1.rpc('initialize', { cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' })
        expect(initRes.error).toBeUndefined()
        const beforeSdk2 = server.captures.length
        const sdkTurn2 = await sdk1.promptAndWait('p3-sdk-g2', 'sdk post-adoption g0002')
        expect(sdkTurn2.error).toBeUndefined()
        expect(sdkTurn2.events.find(e => e.type === 'policy/applied')).toMatchObject({
          type: 'policy/applied',
          data: { status: 'applied', generationId: 'g0002', manifestDigest: adopted.manifestDigest },
        })
        const sdk2Cap = server.captures.slice(beforeSdk2).find(c => c.rawBody.includes('sdk post-adoption g0002'))
        expect(sdk2Cap?.rawBody).toContain('CHECK_ORIGINAL_SESSION_BEFORE_RESELECT')
        expect(sdk2Cap?.rawBody).not.toContain('E2E_CANDIDATE_EXPERIENCE_NEVER_INJECT')
      } finally {
        await sdk1.close()
      }

      // Restart SDK process: g0002 persists for new sessions
      const sdkRestart = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchPolicySdk })
      try {
        await sdkRestart.rpc('initialize', { cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' })
        const rTurn = await sdkRestart.promptAndWait('p3-sdk-g2-after-restart', 'sdk after restart')
        expect(rTurn.events.find(e => e.type === 'policy/applied')).toMatchObject({
          type: 'policy/applied',
          data: { status: 'applied', generationId: 'g0002', manifestDigest: adopted.manifestDigest },
        })
      } finally {
        await sdkRestart.close()
      }

      // Snapshot historical g0002 JSONL bytes & workspace file before rollback
      const logsBeforeRollback = readAllSessionLogs(join(rshHome, 'sessions'))
      const g2LogBefore = logsBeforeRollback.find(s => s.id === 'p3-sdk-g2')!
      expect(g2LogBefore).toBeDefined()
      const workspaceBytesBefore = readFileSync(join(workspace, 'behavior.py'), 'utf8')

      // 8. Rollback test store back to g0001 (revision 3)
      const rollbackOut = await runPythonJson(`
import json, sys
from pathlib import Path
from rsi.rsh_p3 import load_ed25519_private_key_file, open_rsh_p3_bundle, rollback_rsh_candidate
cfg = json.loads(sys.stdin.read())
bundle = open_rsh_p3_bundle(
    root=Path(cfg['bundleRoot']),
    workspace_root=Path(cfg['workspace']),
    workspace_id='ws_p3e2e001',
    public_key_path=Path(cfg['publicKeyPath']),
)
priv = load_ed25519_private_key_file(Path(cfg['keyFile']))
res = rollback_rsh_candidate(bundle, private_key=priv, target_generation_id='g0001', reason='E2E rollback')
print(json.dumps(res))
`, { bundleRoot, workspace, publicKeyPath: p3Out.publicKeyPath, keyFile })
      expect(rollbackOut.generation).toBe('g0001')
      expect(rollbackOut.revision).toBe(3)

      // Workspace file unchanged after rollback
      expect(readFileSync(join(workspace, 'behavior.py'), 'utf8')).toBe(workspaceBytesBefore)

      // New Headless session after rollback restores g0001
      const beforeRbHeadless = server.captures.length
      const rbHeadless = await runHeadlessPolicy('post-rollback headless g0001')
      expect(rbHeadless.exitCode, rbHeadless.stderr).toBe(0)
      const rbCap = server.captures.slice(beforeRbHeadless).find(c => c.rawBody.includes('post-rollback headless g0001'))
      expect(rbCap?.rawBody).toContain('E2E_BASE_POLICY_CHECK')
      expect(rbCap?.rawBody).not.toContain('CHECK_ORIGINAL_SESSION_BEFORE_RESELECT')

      // New SDK session loads g0001, while historical p3-sdk-g2 stays pinned to g0002
      const sdkRb = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchPolicySdk })
      try {
        await sdkRb.rpc('initialize', { cwd: workspace, provider: 'deepseek-official', model: 'deepseek-flash' })
        const newBaseTurn = await sdkRb.promptAndWait('p3-sdk-rb-new', 'sdk post-rollback new')
        expect(newBaseTurn.events.find(e => e.type === 'policy/applied')).toMatchObject({
          type: 'policy/applied',
          data: { status: 'applied', generationId: 'g0001' },
        })
        const beforeResumeG2 = server.captures.length
        const resumeG2 = await sdkRb.promptAndWait('p3-sdk-g2', 'resume pinned g0002 after rollback')
        expect(resumeG2.error).toBeUndefined()
        const resumeCap = server.captures.slice(beforeResumeG2).find(c => c.rawBody.includes('resume pinned g0002 after rollback'))
        expect(resumeCap?.rawBody).toContain('CHECK_ORIGINAL_SESSION_BEFORE_RESELECT')
      } finally {
        await sdkRb.close()
      }
    } finally {
      await server.close()
    }
  }, 180_000)
})
