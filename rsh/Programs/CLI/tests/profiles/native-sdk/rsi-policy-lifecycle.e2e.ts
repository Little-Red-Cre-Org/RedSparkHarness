/**
 * Real-entry E2E tests for Stage-1 RSI policy loading through shipped `dsh --profile native-sdk`
 * and `dsh --profile native-headless` subprocesses against a local HTTP OpenAI-completions mock.
 */
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { afterEach, describe, expect, it } from 'vitest'
import {
  computeManifestV1Digest,
  manifestV1SigningMessage,
  refV1SigningMessage,
  revokedV1SigningMessage,
  sha256Hex,
} from '@redspark/rsh-rsi-policy'

const REPO_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url))
const SRC_BIN = fileURLToPath(new URL('../../../src/bin.ts', import.meta.url))
const TSX_CLI = join(dirname(fileURLToPath(import.meta.resolve('tsx/package.json'))), 'dist/cli.mjs')
const TSX_CONFIG = join(REPO_ROOT, 'tsconfig.json')
const BUILT_BIN = process.env.RSH_BUILT_BIN

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeEd25519TestPair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
}

function signBase64(privateKeyPem: string, message: Uint8Array): string {
  return sign(null, message, privateKeyPem).toString('base64')
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

interface HttpCapture {
  readonly authorization: string | undefined
  readonly body: {
    readonly model?: string
    readonly messages?: readonly { readonly role: string; readonly content: unknown }[]
    readonly tools?: readonly { readonly function?: { readonly name?: string } }[]
  }
  readonly rawBody: string
}

interface MockReplyAction {
  readonly content: string
  readonly tool?: { readonly id: string; readonly name: string; readonly arguments: string }
}

async function startMockOpenAiServer(onRequest?: (capture: HttpCapture, count: number) => MockReplyAction | undefined) {
  const captures: HttpCapture[] = []
  let replyCount = 0
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let rawBody = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { rawBody += chunk })
    req.on('end', () => {
      replyCount += 1
      const capture: HttpCapture = {
        authorization: req.headers.authorization,
        body: JSON.parse(rawBody) as HttpCapture['body'],
        rawBody,
      }
      captures.push(capture)
      const action = onRequest?.(capture, replyCount) ?? { content: `mock-reply-${replyCount}` }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":null},"finish_reason":null}]}\n\n')
      if (action.tool !== undefined) {
        res.write(`data: ${JSON.stringify({
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                id: action.tool.id,
                type: 'function',
                function: { name: action.tool.name, arguments: action.tool.arguments },
              }],
            },
            finish_reason: null,
          }],
        })}\n\n`)
        res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":4}}\n\n')
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: action.content }, finish_reason: null }] })}\n\n`)
        res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4}}\n\n')
      }
      res.end('data: [DONE]\n\n')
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

function setupSignedStore(rshHome: string, workspaceRoot: string, keyPair: { publicKey: string; privateKey: string }) {
  const workspaceId = 'ws-e2e-real-entry'
  const storeRoot = join(rshHome, 'rsi', 'stores', workspaceId)

  const writeGen = (
    genId: string,
    parentId: string | null,
    parentDigest: string | null,
    policy: unknown,
    experience: unknown,
  ) => {
    const genDir = join(storeRoot, 'generations', genId)
    const policyBytes = Buffer.from(JSON.stringify(policy, null, 2), 'utf8')
    const expBytes = Buffer.from(JSON.stringify(experience, null, 2), 'utf8')
    mkdirSync(genDir, { recursive: true })
    writeFileSync(join(genDir, 'policy.json'), policyBytes)
    writeFileSync(join(genDir, 'experience.json'), expBytes)
    const experienceDigest = sha256Hex(expBytes)
    const body = {
      schemaVersion: 1 as const,
      workspaceId,
      generationId: genId,
      parentGenerationId: parentId,
      parentManifestDigest: parentDigest,
      kind: parentId === null ? ('base' as const) : ('manual' as const),
      createdAt: '2026-12-16T10:00:00Z',
      policySnapshot: { digest: sha256Hex(policyBytes), path: 'policy.json' },
      experienceSnapshot: { digest: experienceDigest, path: 'experience.json' },
      allowedFields: ['checklist', 'contextPreferences', 'toolGuidance'] as const,
      compatibleRange: { minSessionFormat: 3, maxSessionFormat: 3, minPolicySchemaVersion: 1, maxPolicySchemaVersion: 1 },
      lastUsableGenerationId: parentId,
      verification: { verdictId: `v-${genId}`, passed: true, evaluatedAt: '2026-12-16T10:00:00Z' },
      signer: { keyId: 'signer-1', algorithm: 'ed25519' as const, signedAt: '2026-12-16T10:00:00Z' },
      approver: { id: 'approver-1', mode: 'manual' as const, approvedAt: '2026-12-16T10:00:00Z' },
    }
    const manifestDigest = computeManifestV1Digest(body)
    const signature = signBase64(keyPair.privateKey, manifestV1SigningMessage(manifestDigest))
    writeJson(join(genDir, 'manifest.v1.json'), { ...body, manifestDigest, signature })
    return { manifestDigest, experienceDigest }
  }

  const writeStable = (genId: string, manifestDigest: string, revision: number) => {
    const refBody = {
      schemaVersion: 1 as const,
      workspaceId,
      generation: genId,
      manifestDigest,
      revision,
      updatedAt: '2026-12-16T10:01:00Z',
      by: 'manual-test',
      reason: `stable -> ${genId} (rev ${revision})`,
      signer: { keyId: 'signer-1', algorithm: 'ed25519' as const, signedAt: '2026-12-16T10:01:00Z' },
    }
    const pointer = {
      ...refBody,
      signature: signBase64(keyPair.privateKey, refV1SigningMessage(refBody)),
    }
    writeJson(join(storeRoot, 'refs', 'stable.json'), pointer)
    return pointer
  }

  const writeRevoked = (revision: number, gens: string[], digests: string[]) => {
    const body = {
      schemaVersion: 1 as const,
      workspaceId,
      revision,
      updatedAt: '2026-12-16T10:02:00Z',
      revokedGenerations: gens,
      revokedManifestDigests: digests,
      revokedSignerKeyIds: [] as string[],
      reason: `revoke ${revision}`,
      signer: { keyId: 'signer-1', algorithm: 'ed25519' as const, signedAt: '2026-12-16T10:02:00Z' },
    }
    writeJson(join(storeRoot, 'refs', 'revoked.json'), {
      ...body,
      signature: signBase64(keyPair.privateKey, revokedV1SigningMessage(body)),
    })
  }

  writeJson(join(rshHome, 'rsi', 'trusted-workspaces.json'), {
    schemaVersion: 1,
    workspaces: [{
      workspaceId,
      workspaceRoot,
      storeRoot,
      enabled: true,
      trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
      trustedApprovers: ['approver-1'],
      allowedFields: ['checklist', 'contextPreferences', 'toolGuidance'],
    }],
  })

  return { storeRoot, writeGen, writeStable, writeRevoked }
}

function buildDshArgs(args: string[]): string[] {
  return BUILT_BIN ? [BUILT_BIN, ...args] : [TSX_CLI, '--tsconfig', TSX_CONFIG, SRC_BIN, ...args]
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return JSON.stringify(content)
  return (content as unknown[]).map((part) => {
    if (typeof part === 'object' && part !== null && 'text' in part) {
      const recordPart = part as { text?: unknown }
      if (typeof recordPart.text === 'string') return recordPart.text
    }
    return JSON.stringify(part)
  }).join('\n')
}

function joinMessagesText(capture: HttpCapture, roleFilter?: string): string {
  return (capture.body.messages ?? [])
    .filter(m => roleFilter === undefined || m.role === roleFilter)
    .map(m => extractMessageText(m.content))
    .join('\n')
}

async function captureNewHttp<T>(
  captures: readonly HttpCapture[],
  expectedSubstring: string,
  run: () => Promise<T>,
  matcher?: (capture: HttpCapture) => boolean,
): Promise<{ readonly result: T; readonly capture: HttpCapture }> {
  const before = captures.length
  const result = await run()
  const fresh = captures.slice(before)
  if (fresh.length === 0) {
    throw new Error(`Expected new HTTP capture containing ${JSON.stringify(expectedSubstring)}, but none was emitted`)
  }
  const matched = fresh.find(entry => (
    matcher === undefined ? entry.rawBody.includes(expectedSubstring) : matcher(entry)
  ))
  if (matched === undefined) {
    throw new Error(`New HTTP capture (${fresh.length}) did not contain ${JSON.stringify(expectedSubstring)}`)
  }
  return { result, capture: matched }
}

async function initializeSdkAndAssert(
  sdk: ReturnType<typeof spawnSdkProcess>,
  params: Record<string, unknown>,
): Promise<void> {
  const initRes = await sdk.rpc('initialize', params)
  expect(initRes).toMatchObject({ result: { serverInfo: { name: 'redspark-harness-sdk-runtime' } } })
  expect(initRes.error).toBeUndefined()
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

  return { rpc, promptAndWait, close, getStderr: () => stderr }
}

async function readAllSessionJsonl(sessionsDir: string) {
  const results: { id: string; rawBytes: Buffer; events: Record<string, unknown>[] }[] = []
  const visit = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { await visit(full); continue }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const rawBytes = readFileSync(full)
      const lines = rawBytes.toString('utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
      const [header, ...events] = lines
      if (header && typeof header.id === 'string') results.push({ id: header.id, rawBytes, events })
    }
  }
  await visit(sessionsDir)
  return results
}

describe('Real-entry SDK & Headless RSI policy E2E over HTTP mock provider', () => {
  it('enforces default OFF, A1->B2->A3 HTTP deltas, resume pinning, fork inheritance, anti-replay, revocation, disabled refusal, and home isolation on native-sdk', async () => {
    const sandbox = makeTempDir('rsi-sdk-e2e-')
    const isolatedHome = join(sandbox, 'isolated-home')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    mkdirSync(isolatedHome, { recursive: true })
    mkdirSync(workspace, { recursive: true })

    // Place a decoy store in BOTH isolated $HOME/.redspark AND repo <workspace>/.rsi to prove neither leaks in.
    writeFileSync(join(workspace, 'AGENTS.md'), 'AGENTS_WORKSPACE_DOC')
    writeFileSync(join(workspace, 'CLAUDE.md'), 'CLAUDE_WORKSPACE_DOC')
    writeJson(join(workspace, '.rsi', 'store', 'refs', 'stable.json'), { rogue: 'ROGUE_REPO_CHECKLIST' })
    writeJson(join(isolatedHome, '.redspark', 'rsi', 'trusted-workspaces.json'), {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'rogue-home',
        workspaceRoot: workspace,
        storeRoot: join(isolatedHome, '.redspark', 'store'),
        enabled: true,
        trustedSigners: [],
        trustedApprovers: [],
        allowedFields: ['checklist'],
      }],
    })

    const keyPair = makeEd25519TestPair()
    const store = setupSignedStore(rshHome, workspace, keyPair)
    const g1 = store.writeGen('g0001', null, null, {
      schemaVersion: 1,
      checklist: ['POLICY_A_CHECK_1'],
      contextPreferences: { preferredInstructionFiles: ['CLAUDE.md', 'AGENTS.md'] },
      toolGuidance: { read_file: 'TOOL_GUIDANCE_A', forbidden_admin_tool: 'SHOULD_BE_FILTERED_A' },
    }, {
      schemaVersion: 1,
      summary: 'EXP_SECRET_A_NEVER_INJECT',
      entries: [{
        id: 'exp-a-1',
        title: 'EXP_ENTRY_TITLE_A_NEVER_INJECT',
        summary: 'EXP_ENTRY_SUMMARY_A_NEVER_INJECT',
        sourceGenerationId: 'g0001',
      }],
    })

    const g2 = store.writeGen('g0002', 'g0001', g1.manifestDigest, {
      schemaVersion: 1,
      checklist: ['POLICY_B_CHECK_2'],
      contextPreferences: { preferredInstructionFiles: ['AGENTS.md', 'CLAUDE.md'] },
      toolGuidance: { read_file: 'TOOL_GUIDANCE_B', forbidden_admin_tool: 'SHOULD_BE_FILTERED_B' },
    }, {
      schemaVersion: 1,
      summary: 'EXP_SECRET_B_NEVER_INJECT',
      entries: [{
        id: 'exp-b-1',
        title: 'EXP_ENTRY_TITLE_B_NEVER_INJECT',
        summary: 'EXP_ENTRY_SUMMARY_B_NEVER_INJECT',
        sourceGenerationId: 'g0002',
      }],
    })

    const stableRev1 = store.writeStable('g0001', g1.manifestDigest, 1)

    const server = await startMockOpenAiServer()
    try {
      const piAiPatch = {
        id: 'pi-ai',
        config: {
          providers: {
            'deepseek-official': {
              apiKeyEnv: 'DEEPSEEK_API_KEY',
              api: 'openai-completions',
              baseURL: server.baseURL,
              models: [{ id: 'sdk-fixture' }],
            },
          },
        },
      }
      const patchOff = join(sandbox, 'patch-off.json')
      writeJson(patchOff, { formatVersion: 1, installations: [piAiPatch] })
      const patchOn = join(sandbox, 'patch-on.json')
      writeJson(patchOn, {
        formatVersion: 1,
        installations: [piAiPatch, { id: 'rsi-policy', config: { enabled: true } }],
      })

      // 0. Default OFF (shipped profile keeps rsi-policy enabled: false) -> baseline request, zero policy/applied
      const sdkOff = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOff })
      try {
        await initializeSdkAndAssert(sdkOff, {
          cwd: workspace,
          provider: 'deepseek-official',
          model: 'sdk-fixture',
        })

        const { result: baseline, capture: httpBaseline } = await captureNewHttp(
          server.captures,
          'hello baseline',
          () => sdkOff.promptAndWait('sdk-baseline', 'hello baseline'),
        )
        expect(baseline.error).toBeUndefined()
        expect(baseline.events.some(e => e.type === 'policy/applied')).toBe(false)
        expect(httpBaseline.authorization).toBe('Bearer fixture-isolated-key')
        expect(httpBaseline.rawBody).not.toContain('POLICY_A_CHECK_1')
        expect(httpBaseline.rawBody).not.toContain('EXP_SECRET_A_NEVER_INJECT')
        expect(httpBaseline.rawBody).not.toContain('ROGUE_REPO_CHECKLIST')

        // Negative control: reusing old capture without issuing a new request must reject
        await expect(captureNewHttp(server.captures, 'hello baseline', async () => 'no-op'))
          .rejects.toThrow(/Expected new HTTP capture/u)
      } finally {
        await sdkOff.close()
      }

      // 1. Enabled A1 -> B2 -> A3 + resume + fork + anti-replay + revocation
      const sdk1 = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOn })
      try {
        await initializeSdkAndAssert(sdk1, { cwd: workspace, provider: 'deepseek-official', model: 'sdk-fixture' })

        // A1
        const { result: resA1, capture: httpA1 } = await captureNewHttp(
          server.captures,
          'turn A1',
          () => sdk1.promptAndWait('sdk-a1', 'turn A1'),
        )
        expect(resA1.error).toBeUndefined()
        expect(resA1.events.find(e => e.type === 'policy/applied')).toMatchObject({
          type: 'policy/applied',
          data: {
            status: 'applied',
            generationId: 'g0001',
            manifestDigest: g1.manifestDigest,
            experienceDigest: g1.experienceDigest,
            allowedFields: ['checklist', 'contextPreferences', 'toolGuidance'],
          },
        })
        const sysA1 = joinMessagesText(httpA1, 'system')
        const ctxA1 = joinMessagesText(httpA1, 'user')
        expect(sysA1).not.toContain('POLICY_A_CHECK_1')
        expect(ctxA1).toContain('POLICY_A_CHECK_1')
        expect(ctxA1).toContain('TOOL_GUIDANCE_A')
        expect(ctxA1).not.toContain('SHOULD_BE_FILTERED_A')
        expect(ctxA1.indexOf('CLAUDE_WORKSPACE_DOC')).toBeLessThan(ctxA1.indexOf('AGENTS_WORKSPACE_DOC'))
        expect(httpA1.rawBody).not.toContain('EXP_SECRET_A_NEVER_INJECT')
        expect(httpA1.rawBody).not.toContain('EXP_ENTRY_TITLE_A_NEVER_INJECT')
        expect(httpA1.rawBody).not.toContain('EXP_ENTRY_SUMMARY_A_NEVER_INJECT')
        expect(httpA1.body.tools?.some(t => t.function?.name === 'forbidden_admin_tool')).toBe(false)

        // Flip stable -> B2 (revision 2)
        store.writeStable('g0002', g2.manifestDigest, 2)

        const { result: resB2, capture: httpB2 } = await captureNewHttp(
          server.captures,
          'turn B2',
          () => sdk1.promptAndWait('sdk-b2', 'turn B2'),
        )
        expect(resB2.error).toBeUndefined()
        const ctxB2 = joinMessagesText(httpB2, 'user')
        expect(ctxB2).toContain('POLICY_B_CHECK_2')
        expect(ctxB2).toContain('TOOL_GUIDANCE_B')
        expect(ctxB2).not.toContain('POLICY_A_CHECK_1')
        expect(ctxB2.indexOf('AGENTS_WORKSPACE_DOC')).toBeLessThan(ctxB2.indexOf('CLAUDE_WORKSPACE_DOC'))
        expect(httpB2.rawBody).not.toContain('EXP_SECRET_B_NEVER_INJECT')

        // Resume historical A1 during B2 -> pinned to g0001!
        const { result: resA1Resume, capture: httpA1Resume } = await captureNewHttp(
          server.captures,
          'resume A1 while B2',
          () => sdk1.promptAndWait('sdk-a1', 'resume A1 while B2'),
        )
        expect(resA1Resume.error).toBeUndefined()
        const ctxA1Resume = joinMessagesText(httpA1Resume, 'user')
        expect(ctxA1Resume).toContain('POLICY_A_CHECK_1')
        expect(ctxA1Resume).not.toContain('POLICY_B_CHECK_2')

        // Fork A1 while B2 -> records child sessionId + status=inherited; parent raw JSONL bytes & events stay identical.
        const parentLogBeforeFork = await readAllSessionJsonl(join(rshHome, 'sessions'))
        const parentA1Before = parentLogBeforeFork.find(s => s.id === 'sdk-a1')
        expect(parentA1Before).toBeDefined()
        const forkRes = await sdk1.rpc('session/fork', { sessionId: 'sdk-a1', destinationSessionId: 'sdk-a1-fork' })
        expect(forkRes).toMatchObject({ result: { sessionId: 'sdk-a1-fork' } })
        const logsRightAfterFork = await readAllSessionJsonl(join(rshHome, 'sessions'))
        const parentA1After = logsRightAfterFork.find(s => s.id === 'sdk-a1')
        const forkLogAfter = logsRightAfterFork.find(s => s.id === 'sdk-a1-fork')
        expect(parentA1After?.rawBytes).toEqual(parentA1Before?.rawBytes)
        expect(parentA1After?.events).toEqual(parentA1Before?.events)
        expect(forkLogAfter?.events.findLast(e => e.type === 'policy/applied')).toMatchObject({
          type: 'policy/applied',
          data: {
            schemaVersion: 1,
            sessionId: 'sdk-a1-fork',
            status: 'inherited',
            parentSessionId: 'sdk-a1',
            generationId: 'g0001',
            revision: 1,
            manifestDigest: g1.manifestDigest,
          },
        })
        const { result: resFork, capture: httpFork } = await captureNewHttp(
          server.captures,
          'fork turn',
          () => sdk1.promptAndWait('sdk-a1-fork', 'fork turn'),
        )
        expect(resFork.error).toBeUndefined()
        const ctxFork = joinMessagesText(httpFork, 'user')
        expect(ctxFork).toContain('POLICY_A_CHECK_1')
        expect(ctxFork).not.toContain('POLICY_B_CHECK_2')

        // Cross-restart resume of sdk-a1-fork while stable is still B2 -> remains fixed on A1!
        await sdk1.close()
        const sdkForkRestart = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOn })
        try {
          await initializeSdkAndAssert(sdkForkRestart, {
            cwd: workspace,
            provider: 'deepseek-official',
            model: 'sdk-fixture',
          })
          const { result: resForkRestart, capture: httpForkRestart } = await captureNewHttp(
            server.captures,
            'fork resume after restart',
            () => sdkForkRestart.promptAndWait('sdk-a1-fork', 'fork resume after restart'),
          )
          expect(resForkRestart.error).toBeUndefined()
          const ctxForkRestart = joinMessagesText(httpForkRestart, 'user')
          expect(ctxForkRestart).toContain('POLICY_A_CHECK_1')
          expect(ctxForkRestart).not.toContain('POLICY_B_CHECK_2')
        } finally {
          await sdkForkRestart.close()
        }

        // Re-open sdk1 equivalent is not needed for remaining checks; run old baseline + rollback on fresh sdkAfterFork
        const sdkCont = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOn })
        await initializeSdkAndAssert(sdkCont, { cwd: workspace, provider: 'deepseek-official', model: 'sdk-fixture' })

        // Resume old unpinned baseline session while enabled -> keeps baseline!
        const { result: resOldBase, capture: httpOldBase } = await captureNewHttp(
          server.captures,
          'resume old baseline',
          () => sdkCont.promptAndWait('sdk-baseline', 'resume old baseline'),
        )
        expect(resOldBase.error).toBeUndefined()
        const ctxOldBase = joinMessagesText(httpOldBase)
        expect(ctxOldBase).not.toContain('POLICY_A_CHECK_1')
        expect(ctxOldBase).not.toContain('POLICY_B_CHECK_2')

        // Rollback stable -> A3 (revision 3)
        store.writeStable('g0001', g1.manifestDigest, 3)

        const { result: resA3, capture: httpA3 } = await captureNewHttp(
          server.captures,
          'turn A3',
          () => sdkCont.promptAndWait('sdk-a3', 'turn A3'),
        )
        expect(resA3.error).toBeUndefined()
        const ctxA3 = joinMessagesText(httpA3, 'user')
        expect(ctxA3).toContain('POLICY_A_CHECK_1')
        expect(ctxA3).not.toContain('POLICY_B_CHECK_2')

        // Resume B2 after A3 rollback -> still pinned to g0002!
        const { result: resB2AfterA3, capture: httpB2AfterA3 } = await captureNewHttp(
          server.captures,
          'resume B2 after A3',
          () => sdkCont.promptAndWait('sdk-b2', 'resume B2 after A3'),
        )
        expect(resB2AfterA3.error).toBeUndefined()
        const ctxB2AfterA3 = joinMessagesText(httpB2AfterA3, 'user')
        expect(ctxB2AfterA3).toContain('POLICY_B_CHECK_2')
        expect(ctxB2AfterA3).not.toContain('POLICY_A_CHECK_1')
        await sdkCont.close()
      } finally {
        await sdk1.close()
      }

      // 2. Cross-restart anti-replay: overwrite refs/stable.json with old rev-1 after rev-3 was observed
      writeJson(join(store.storeRoot, 'refs', 'stable.json'), stableRev1)
      const sdkReplay = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOn })
      try {
        await initializeSdkAndAssert(sdkReplay, { cwd: workspace, provider: 'deepseek-official', model: 'sdk-fixture' })
        const replayRes = await sdkReplay.promptAndWait('sdk-replay', 'attempt stale replay')
        expect(replayRes.error?.message).toMatch(/ROLLBACK_OR_REPLAY/)
      } finally {
        await sdkReplay.close()
      }

      // 3. Revoke g0002 + delete refs/revoked.json across restart -> revocation persists (never resurrected or replaced)
      store.writeStable('g0001', g1.manifestDigest, 3)
      store.writeRevoked(1, ['g0002'], [g2.manifestDigest])
      const sdkRevoke = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOn })
      try {
        await initializeSdkAndAssert(sdkRevoke, { cwd: workspace, provider: 'deepseek-official', model: 'sdk-fixture' })
        const revokedRes = await sdkRevoke.promptAndWait('sdk-b2', 'resume revoked b2')
        expect(revokedRes.error?.message).toMatch(/REVOKED/)
      } finally {
        await sdkRevoke.close()
      }

      rmSync(join(store.storeRoot, 'refs', 'revoked.json'))
      const sdkDeleteRevoke = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOn })
      try {
        await initializeSdkAndAssert(sdkDeleteRevoke, {
          cwd: workspace,
          provider: 'deepseek-official',
          model: 'sdk-fixture',
        })
        const afterDeleteRes = await sdkDeleteRevoke.promptAndWait('sdk-b2', 'resume after revoked.json deleted')
        expect(afterDeleteRes.error?.message).toMatch(/REVOKED/)
      } finally {
        await sdkDeleteRevoke.close()
      }

      // 4. Disable policy -> new session runs clean baseline, resuming pinned sdk-a1 refuses without fallback
      const sdkDisabled = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchOff })
      try {
        await initializeSdkAndAssert(sdkDisabled, {
          cwd: workspace,
          provider: 'deepseek-official',
          model: 'sdk-fixture',
        })
        const { result: newOff, capture: httpNewOff } = await captureNewHttp(
          server.captures,
          'new disabled session',
          () => sdkDisabled.promptAndWait('sdk-disabled-new', 'new disabled session'),
        )
        expect(newOff.error).toBeUndefined()
        expect(httpNewOff.rawBody).not.toContain('POLICY_A_CHECK_1')

        const resumePinnedOff = await sdkDisabled.promptAndWait('sdk-a1', 'resume pinned while disabled')
        expect(resumePinnedOff.error?.message).toMatch(/POLICY_DISABLED_FOR_PINNED_SESSION/)
      } finally {
        await sdkDisabled.close()
      }
    } finally {
      await server.close()
    }
  })

  it('enforces default OFF, A1->B2->A3 HTTP deltas, resume pinning, and clean home isolation on native-headless', async () => {
    const sandbox = makeTempDir('rsi-headless-e2e-')
    const isolatedHome = join(sandbox, 'isolated-home')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    mkdirSync(isolatedHome, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    writeFileSync(join(workspace, 'AGENTS.md'), 'HEADLESS_AGENTS_DOC')
    writeFileSync(join(workspace, 'CLAUDE.md'), 'HEADLESS_CLAUDE_DOC')
    writeJson(join(workspace, '.rsi', 'store', 'refs', 'stable.json'), { rogue: 'HEADLESS_ROGUE_CHECKLIST' })

    const keyPair = makeEd25519TestPair()
    const store = setupSignedStore(rshHome, workspace, keyPair)
    const g1 = store.writeGen('g0001', null, null, {
      schemaVersion: 1,
      checklist: ['HEADLESS_POLICY_A'],
      contextPreferences: { preferredInstructionFiles: ['CLAUDE.md', 'AGENTS.md'] },
      toolGuidance: { read_file: 'HEADLESS_TOOL_A' },
    }, { schemaVersion: 1, summary: 'HEADLESS_EXP_SECRET_A', entries: [] })

    const g2 = store.writeGen('g0002', 'g0001', g1.manifestDigest, {
      schemaVersion: 1,
      checklist: ['HEADLESS_POLICY_B'],
      contextPreferences: { preferredInstructionFiles: ['AGENTS.md', 'CLAUDE.md'] },
      toolGuidance: { read_file: 'HEADLESS_TOOL_B' },
    }, { schemaVersion: 1, summary: 'HEADLESS_EXP_SECRET_B', entries: [] })

    store.writeStable('g0001', g1.manifestDigest, 1)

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
      const patchOff = join(sandbox, 'headless-off.json')
      writeJson(patchOff, { formatVersion: 1, installations: [piAiPatch] })
      const patchOn = join(sandbox, 'headless-on.json')
      writeJson(patchOn, {
        formatVersion: 1,
        installations: [piAiPatch, { id: 'rsi-policy', config: { enabled: true } }],
      })

      const runHeadless = (patchPath: string, args: string[]) => execa(
        process.execPath,
        buildDshArgs(['--profile', 'native-headless', '--patch', patchPath, ...args]),
        {
          cwd: workspace,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: isolatedHome,
            RSH_HOME: rshHome,
            DEEPSEEK_API_KEY: 'headless-isolated-key',
            RSH_TELEMETRY_DISABLED: '1',
          },
          timeout: 60_000,
          reject: false,
        },
      )

      // 0. Default OFF
      const { result: offRes, capture: httpOff } = await captureNewHttp(
        server.captures,
        'run baseline headless',
        () => runHeadless(patchOff, ['run baseline headless']),
      )
      expect(offRes.exitCode, offRes.stderr).toBe(0)
      expect(httpOff.authorization).toBe('Bearer headless-isolated-key')
      expect(httpOff.rawBody).not.toContain('HEADLESS_POLICY_A')
      expect(httpOff.rawBody).not.toContain('HEADLESS_EXP_SECRET_A')
      expect(httpOff.rawBody).not.toContain('HEADLESS_ROGUE_CHECKLIST')

      // 1. A1
      const { result: a1Res, capture: capA1 } = await captureNewHttp(
        server.captures,
        'headless A1',
        () => runHeadless(patchOn, ['headless A1']),
      )
      expect(a1Res.exitCode, a1Res.stderr).toBe(0)
      expect(joinMessagesText(capA1, 'system')).not.toContain('HEADLESS_POLICY_A')
      const ctxA1 = joinMessagesText(capA1, 'user')
      expect(ctxA1).toContain('HEADLESS_POLICY_A')
      expect(ctxA1).toContain('HEADLESS_TOOL_A')
      expect(ctxA1.indexOf('HEADLESS_CLAUDE_DOC')).toBeLessThan(ctxA1.indexOf('HEADLESS_AGENTS_DOC'))
      expect(capA1.rawBody).not.toContain('HEADLESS_EXP_SECRET_A')

      // 2. Flip stable -> B2
      store.writeStable('g0002', g2.manifestDigest, 2)
      const { result: b2Res, capture: capB2 } = await captureNewHttp(
        server.captures,
        'headless B2',
        () => runHeadless(patchOn, ['headless B2']),
      )
      expect(b2Res.exitCode, b2Res.stderr).toBe(0)
      const ctxB2 = joinMessagesText(capB2, 'user')
      expect(ctxB2).toContain('HEADLESS_POLICY_B')
      expect(ctxB2).not.toContain('HEADLESS_POLICY_A')
      expect(ctxB2.indexOf('HEADLESS_AGENTS_DOC')).toBeLessThan(ctxB2.indexOf('HEADLESS_CLAUDE_DOC'))
      expect(capB2.rawBody).not.toContain('HEADLESS_EXP_SECRET_B')

      const sessionsAfterB2 = await readAllSessionJsonl(join(rshHome, 'sessions'))
      const b2Session = sessionsAfterB2.find(s => s.events.some(e =>
        e.type === 'policy/applied'
        && (e.data as { generationId?: string })?.generationId === 'g0002'))
      expect(b2Session).toBeDefined()

      // 3. Rollback stable -> A3 (revision 3)
      store.writeStable('g0001', g1.manifestDigest, 3)
      const { result: a3Res, capture: capA3 } = await captureNewHttp(
        server.captures,
        'headless A3',
        () => runHeadless(patchOn, ['headless A3']),
      )
      expect(a3Res.exitCode, a3Res.stderr).toBe(0)
      const ctxA3 = joinMessagesText(capA3, 'user')
      expect(ctxA3).toContain('HEADLESS_POLICY_A')
      expect(ctxA3).not.toContain('HEADLESS_POLICY_B')

      // Resume historical B2 after A3 rollback via CLI --resume -> stays pinned to g0002!
      const { result: b2ResumeRes, capture: capB2Resume } = await captureNewHttp(
        server.captures,
        'resume B2 after A3',
        () => runHeadless(patchOn, ['--resume', b2Session!.id, 'resume B2 after A3']),
      )
      expect(b2ResumeRes.exitCode, b2ResumeRes.stderr).toBe(0)
      const ctxB2Resume = joinMessagesText(capB2Resume, 'user')
      expect(ctxB2Resume).toContain('HEADLESS_POLICY_B')
      expect(ctxB2Resume).not.toContain('HEADLESS_POLICY_A')
    } finally {
      await server.close()
    }
  })

  it('rebuilds child policy toolGuidance on subagent and subagent_fork in native-sdk after deleting read_file', async () => {
    const sandbox = makeTempDir('rsi-sdk-subagent-tools-')
    const isolatedHome = join(sandbox, 'isolated-home')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    mkdirSync(isolatedHome, { recursive: true })
    mkdirSync(workspace, { recursive: true })

    const keyPair = makeEd25519TestPair()
    const store = setupSignedStore(rshHome, workspace, keyPair)
    const g1 = store.writeGen('g0001', null, null, {
      schemaVersion: 1,
      checklist: ['SUBAGENT_SHARED_CHECKLIST'],
      toolGuidance: {
        read_file: 'PARENT_READ_FILE_GUIDANCE_MUST_VANISH',
        bash: 'CHILD_BASH_GUIDANCE_SURVIVES',
      },
    }, { schemaVersion: 1, summary: 'SUBAGENT_EXP_SECRET', entries: [] })
    store.writeStable('g0001', g1.manifestDigest, 1)

    const server = await startMockOpenAiServer((capture, count) => {
      const tail = capture.body.messages?.at(-1)
      const tailText = tail?.role === 'user' ? extractMessageText(tail.content) : ''
      if (tailText.includes('turn 1 complete')) return { content: 'parent-turn-1-done' }
      if (tailText.includes('delegate fresh subagent')) {
        return {
          content: '',
          tool: {
            id: 'call-subagent-1',
            name: 'subagent',
            arguments: JSON.stringify({ description: 'fresh child', prompt: 'run fresh child task' }),
          },
        }
      }
      if (tailText.includes('delegate forked subagent')) {
        return {
          content: '',
          tool: {
            id: 'call-fork-1',
            name: 'subagent_fork',
            arguments: JSON.stringify({ description: 'fork child', prompt: 'run forked child task' }),
          },
        }
      }
      return { content: `done-${count}` }
    })

    try {
      const patchSubagent = join(sandbox, 'sdk-subagent-no-read.json')
      writeJson(patchSubagent, {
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
                  models: [{ id: 'sdk-subagent-fixture' }],
                },
              },
            },
          },
          { id: 'rsi-policy', config: { enabled: true } },
          {
            id: 'subagent-tool',
            config: { toolName: 'subagent', maxDepth: 3, backgroundMode: 'one-shot', toolFilter: { deny: ['read_file'] } },
          },
          {
            id: 'subagent-tool-fork',
            config: {
              toolName: 'subagent_fork',
              maxDepth: 3,
              backgroundMode: 'one-shot',
              inheritCompletedTurns: true,
              toolFilter: { deny: ['read_file'] },
            },
          },
        ],
      })

      const sdk = spawnSdkProcess({ cwd: workspace, home: isolatedHome, rshHome, patchPath: patchSubagent })
      try {
        await initializeSdkAndAssert(sdk, {
          cwd: workspace,
          provider: 'deepseek-official',
          model: 'sdk-subagent-fixture',
        })

        // Parent turn 1 establishes completed turn history including PARENT_READ_FILE_GUIDANCE_MUST_VANISH
        const { result: p1, capture: capParent1 } = await captureNewHttp(
          server.captures,
          'turn 1 complete',
          () => sdk.promptAndWait('sdk-subagent-parent', 'turn 1 complete'),
        )
        expect(p1.error).toBeUndefined()
        expect(capParent1.body.tools?.some(t => t.function?.name === 'read_file')).toBe(true)
        expect(capParent1.rawBody).toContain('PARENT_READ_FILE_GUIDANCE_MUST_VANISH')
        expect(capParent1.rawBody).toContain('CHILD_BASH_GUIDANCE_SURVIVES')

        // Parent turn 2 delegates via `subagent` with read_file deleted
        const { result: p2, capture: subagentCapture } = await captureNewHttp(
          server.captures,
          'run fresh child task',
          () => sdk.promptAndWait('sdk-subagent-parent', 'delegate fresh subagent'),
          cap => joinMessagesText(cap, 'user').includes('run fresh child task'),
        )
        expect(p2.error).toBeUndefined()
        expect(subagentCapture.body.tools?.some(t => t.function?.name === 'read_file')).toBe(false)
        expect(subagentCapture.rawBody).toContain('SUBAGENT_SHARED_CHECKLIST')
        expect(subagentCapture.rawBody).toContain('CHILD_BASH_GUIDANCE_SURVIVES')
        expect(subagentCapture.rawBody).not.toContain('PARENT_READ_FILE_GUIDANCE_MUST_VANISH')

        // Parent turn 3 delegates via `subagent_fork` inheriting completed turn 1 while deleting read_file
        const { result: p3, capture: forkChildCapture } = await captureNewHttp(
          server.captures,
          'run forked child task',
          () => sdk.promptAndWait('sdk-subagent-parent', 'delegate forked subagent'),
          cap => joinMessagesText(cap, 'user').includes('run forked child task'),
        )
        expect(p3.error).toBeUndefined()
        expect(forkChildCapture.body.tools?.some(t => t.function?.name === 'read_file')).toBe(false)
        expect(forkChildCapture.rawBody).toContain('SUBAGENT_SHARED_CHECKLIST')
        expect(forkChildCapture.rawBody).toContain('CHILD_BASH_GUIDANCE_SURVIVES')
        expect(forkChildCapture.rawBody).not.toContain('PARENT_READ_FILE_GUIDANCE_MUST_VANISH')
        expect(server.captures.every(cap => !cap.rawBody.includes('SUBAGENT_EXP_SECRET'))).toBe(true)

        // Check persisted JSONL logs: parent + 2 children each carry their own sessionId and inherited lineage
        const allLogs = await readAllSessionJsonl(join(rshHome, 'sessions'))
        const childrenLogs = allLogs.filter(s => s.id !== 'sdk-subagent-parent')
        expect(childrenLogs).toHaveLength(2)
        for (const childLog of childrenLogs) {
          expect(childLog.events.findLast(e => e.type === 'policy/applied')).toMatchObject({
            type: 'policy/applied',
            data: {
              schemaVersion: 1,
              sessionId: childLog.id,
              status: 'inherited',
              parentSessionId: 'sdk-subagent-parent',
              generationId: 'g0001',
              manifestDigest: g1.manifestDigest,
            },
          })
        }
      } finally {
        await sdk.close()
      }
    } finally {
      await server.close()
    }
  })
})
