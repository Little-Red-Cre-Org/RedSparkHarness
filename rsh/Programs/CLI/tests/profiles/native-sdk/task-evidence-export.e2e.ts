/**
 * Real-entry E2E tests for Stage-2 post-task minimal redacted `TaskEvidence.v1`
 * export through shipped `dsh --profile native-headless` and `dsh --profile native-sdk`
 * subprocesses against a local HTTP OpenAI-completions mock, paired with Python
 * clean-environment isolated replay verification.
 */
import { createHash, createHmac } from 'node:crypto'
import {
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
import { readTaskEvidenceAuditLog, parseTaskEvidenceConfig } from '@redspark/rsh-task-evidence'

const REPO_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url))
const SRC_BIN = fileURLToPath(new URL('../../../src/bin.ts', import.meta.url))
const TSX_CLI = join(dirname(fileURLToPath(import.meta.resolve('tsx/package.json'))), 'dist/cli.mjs')
const TSX_CONFIG = join(REPO_ROOT, 'tsconfig.json')
const BUILT_BIN = process.env.RSH_BUILT_BIN

const P2_FIXTURE_ROOT = join(REPO_ROOT, 'rsi', 'tests', 'fixtures', 'task-evidence-v1')
const P2_ORACLE_PATH = join(P2_FIXTURE_ROOT, 'fixtures', 'oracle', 'expect.json')
const P2_BEHAVIOR_PATH = join(P2_FIXTURE_ROOT, 'fixtures', 'candidate-repo', 'behavior.py')
const P2_VOCAB_PATH = join(P2_FIXTURE_ROOT, 'closed-vocab.json')
const P2_REVOCATIONS_PATH = join(P2_FIXTURE_ROOT, 'audit', 'revocations.json')
const P2_SCORER_KEY_PATH = join(REPO_ROOT, 'rsi', 'tests', 'task_evidence_scorer', 'receipt.key')
const SNAPSHOT_SHA = '581feaa62c4f55bab1ec9da7fac3b0d46821d0df'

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

interface HttpCapture {
  readonly rawBody: string
}

async function startMockOpenAiServer(onRequest?: (capture: HttpCapture) => Promise<{ content: string; delayMs?: number }>) {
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
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: reply.content }, finish_reason: null }] })}\n\n`)
        res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4}}\n\n')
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
  oracleSha: string,
  overrides: Record<string, unknown> = {},
): void {
  writeJson(grantsPath, {
    schemaVersion: 1,
    grants: [{
      workspaceRoot,
      workspaceScope: 'ws_p2fixture01',
      repoSnapshot: SNAPSHOT_SHA,
      goal: 'refresh-observation-order',
      allowedContext: ['exit-code', 'turn-end-kind', 'visible-state-label'],
      assertionRef: {
        name: 'original-session-before-reselect',
        version: oracleSha,
      },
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
      ...overrides,
    }],
  })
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
  it('keeps export disabled by default, requires explicit authorization, isolates prompts, and tolerates boundary errors on native-headless', async () => {
    const sandbox = makeTempDir('p2-headless-e2e-')
    const isolatedHome = join(sandbox, 'home')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    mkdirSync(isolatedHome, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    const oracleSha = sha256File(P2_ORACLE_PATH)

    // Rogue repo-local grants file inside workspace/.rsi must never authorize export
    writeWorkspaceGrant(join(workspace, '.rsi', 'evidence', 'grants.json'), workspace, oracleSha)

    const server = await startMockOpenAiServer()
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

      const runHeadless = (patchPath: string, promptText: string) => execa(
        process.execPath,
        buildDshArgs(['--profile', 'native-headless', '--patch', patchPath, promptText]),
        {
          cwd: workspace,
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

      const evidenceRoot = join(rshHome, 'rsi', 'evidence')

      // 1. Default OFF: nothing exported
      const offRes = await runHeadless(patchOff, 'headless default off')
      expect(offRes.exitCode, offRes.stderr).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

      // 2. Enabled without user-controlled grant (only rogue repo .rsi grant): nothing exported
      const ungrantedRes = await runHeadless(patchOn, 'headless ungranted')
      expect(ungrantedRes.exitCode, ungrantedRes.stderr).toBe(0)
      expect(readExportedSamples(evidenceRoot)).toHaveLength(0)

      // 3. Explicit grant in $RSH_HOME/rsi/evidence/grants.json: exports minimal redacted TaskEvidence.v1
      writeWorkspaceGrant(join(evidenceRoot, 'grants.json'), workspace, oracleSha)
      const grantedRes = await runHeadless(patchOn, 'headless explicit grant secret-prompt-check')
      expect(grantedRes.exitCode, grantedRes.stderr).toBe(0)

      const samples = readExportedSamples(evidenceRoot)
      expect(samples).toHaveLength(1)
      const exported = samples[0]!.doc
      expect(exported).toMatchObject({
        schema: 'TaskEvidence.v1',
        workspace_scope: 'ws_p2fixture01',
        repo_snapshot: SNAPSHOT_SHA,
        goal: 'refresh-observation-order',
        failure_class: 'refresh-observation-order',
        redacted_result: {
          outcome: 'reproduced',
          turn_end_kind: 'completed',
          exit_code: 0,
          visible_on: 'original-session',
          catalog_label: 'initial',
        },
        assertion_ref: {
          name: 'original-session-before-reselect',
          version: oracleSha,
        },
      })
      expect(String(exported.evidence_id)).toMatch(/^tev_[a-f0-9]{16}$/)

      // Verify evidence metadata never leaked into model HTTP requests or Session JSONL
      for (const cap of server.captures) {
        expect(cap.rawBody).not.toContain('TaskEvidence.v1')
        expect(cap.rawBody).not.toContain('ws_p2fixture01')
        expect(cap.rawBody).not.toContain('grant_p2_fixture_live')
      }
      const rawExported = readFileSync(samples[0]!.path, 'utf8')
      expect(rawExported).not.toContain('secret-prompt-check')
      expect(rawExported).not.toContain(workspace)

      const audit = readTaskEvidenceAuditLog(parseTaskEvidenceConfig({ enabled: true, rshHome }))
      expect(audit.map(entry => entry.action)).toEqual(['export'])

      // 4. Symlink evidenceRoot failure must NOT change the user task exit code (0)
      const realBadDir = join(sandbox, 'real-bad-ev')
      mkdirSync(realBadDir, { recursive: true })
      const symBadDir = join(sandbox, 'sym-bad-ev')
      symlinkSync(realBadDir, symBadDir)
      const patchBadEv = join(sandbox, 'patch-bad-ev.json')
      writeJson(patchBadEv, {
        formatVersion: 1,
        installations: [piAiPatch, { id: 'task-evidence', config: { enabled: true, evidenceRoot: symBadDir } }],
      })
      const badEvRes = await runHeadless(patchBadEv, 'headless symlink evidence root')
      expect(badEvRes.exitCode, badEvRes.stderr).toBe(0)
    } finally {
      await server.close()
    }
  })

  it('exports completed and cancelled SDK turns and passes Python clean-environment isolated replay', async () => {
    const sandbox = makeTempDir('p2-sdk-e2e-')
    const isolatedHome = join(sandbox, 'home')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    mkdirSync(isolatedHome, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    const oracleSha = sha256File(P2_ORACLE_PATH)
    const behaviorSha = sha256File(P2_BEHAVIOR_PATH)
    const evidenceRoot = join(rshHome, 'rsi', 'evidence')
    writeWorkspaceGrant(join(evidenceRoot, 'grants.json'), workspace, oracleSha)

    let releaseSlowReply: (() => void) | undefined
    let slowStarted!: () => void
    const slowStartedPromise = new Promise<void>((resolve) => { slowStarted = resolve })
    const server = await startMockOpenAiServer(async (capture) => {
      if (capture.rawBody.includes('sdk cancel mid turn')) {
        slowStarted()
        await new Promise<void>((resolve) => { releaseSlowReply = resolve })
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

        // 1. Completed turn
        const p1 = await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-session-1',
          contentBlocks: [{ type: 'text', text: 'sdk complete turn' }],
        })
        expect(p1.error).toBeUndefined()
        await sdk.waitForIdle('sdk-p2-session-1')

        // 2. Cancelled turn mid-flight
        const p2 = await sdk.rpc('session/prompt', {
          sessionId: 'sdk-p2-session-2',
          contentBlocks: [{ type: 'text', text: 'sdk cancel mid turn' }],
        })
        expect(p2.error).toBeUndefined()
        await slowStartedPromise
        const cancelRes = await sdk.rpc('session/cancel', { sessionId: 'sdk-p2-session-2' })
        expect(cancelRes.result).toEqual({ cancelled: true })
        await sdk.waitForIdle('sdk-p2-session-2')
        releaseSlowReply?.()
      } finally {
        await sdk.close()
      }

      const samples = readExportedSamples(evidenceRoot)
      expect(samples).toHaveLength(2)
      const byTurnEnd = new Map(samples.map(s => [
        (s.doc.redacted_result as { turn_end_kind: string }).turn_end_kind,
        s,
      ]))
      const completedSample = byTurnEnd.get('completed')
      const abortedSample = byTurnEnd.get('aborted')
      expect(completedSample).toBeDefined()
      expect(abortedSample).toBeDefined()
      expect((abortedSample!.doc.redacted_result as { exit_code: number }).exit_code).toBe(130)
      expect(abortedSample!.doc.evidence_id).not.toBe('sdk-p2-session-2')
      expect(completedSample!.doc.evidence_id).not.toBe(abortedSample!.doc.evidence_id)

      // 3. Hand the aborted SDK-exported TaskEvidence.v1 to Python clean-environment isolated replay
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
        'from rsi.task_evidence import verify_and_replay_evidence',
        'outcome = verify_and_replay_evidence(',
        '    evidence_path=Path(sys.argv[1]),',
        '    receipt_path=Path(sys.argv[2]),',
        '    behavior_path=Path(sys.argv[3]),',
        '    oracle_path=Path(sys.argv[4]),',
        '    scorer_key_path=Path(sys.argv[5]),',
        '    revocations_path=Path(sys.argv[6]),',
        '    vocab=json.loads(Path(sys.argv[7]).read_text(encoding="utf-8")),',
        '    now_utc="2026-12-16T12:00:00Z",',
        '    audit_log_path=Path(sys.argv[8]),',
        ')',
        'print(json.dumps({"evidence_id": outcome.evidence_id, "catalog": outcome.snapshot["catalog"], "observed": outcome.snapshot["observed"]}))',
      ].join('\n')

      const pyRes = await execa('python3', [
        '-c', pyScript,
        abortedSample!.path,
        receiptPath,
        P2_BEHAVIOR_PATH,
        P2_ORACLE_PATH,
        P2_SCORER_KEY_PATH,
        P2_REVOCATIONS_PATH,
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
      expect(pyRes.exitCode, pyRes.stderr).toBe(0)
      expect(JSON.parse(pyRes.stdout)).toEqual({
        evidence_id: abortedSample!.doc.evidence_id,
        catalog: 'initial',
        observed: 'original-session',
      })

      const audit = readTaskEvidenceAuditLog(parseTaskEvidenceConfig({ enabled: true, rshHome }))
      expect(audit.map(entry => entry.action)).toEqual(['export', 'export', 'replay'])
    } finally {
      releaseSlowReply?.()
      await server.close()
    }
  })
})
