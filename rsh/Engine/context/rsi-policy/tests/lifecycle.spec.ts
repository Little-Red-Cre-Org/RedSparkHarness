import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as policyPlugin } from '@redspark/rsh-fs-observation-policy/native'
import { plugin as storagePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import { plugin as agentPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as sessionExecutionPlugin } from '@redspark/rsh-native-session-execution/native'
import { plugin as modelExecutionPlugin } from '@redspark/rsh-native-model-execution/native'
import { plugin as promptPlugin } from '@redspark/rsh-native-prompt/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { plugin as subagentPlugin } from '@redspark/rsh-native-subagent/native'
import { plugin as toolSubagentPlugin } from '@redspark/rsh-tool-subagent/native'
import { plugin as instructionsPlugin } from '@redspark/rsh-agent-instructions/native'
import { plugin as headlessPlugin, type NativeHeadlessApplication } from '@redspark/rsh-native-headless/native'
import {
  createUserMessage,
  LlmAdapter,
  ToolCallId,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type PreparedAdapterCall,
  type StreamChunk,
} from '@redspark/rsh-llm/native'
import { SessionId, type SessionEvent } from '@redspark/rsh-session/native'
import {
  computeManifestV1Digest,
  manifestV1SigningMessage,
  refV1SigningMessage,
  revokedV1SigningMessage,
  sha256Hex,
} from '../src/index.ts'
import { NativeRsiPolicy, plugin as rsiPolicyPlugin } from '../src/native.ts'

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
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

interface CapturedRequest {
  readonly sessionId?: string
  readonly system: string
  readonly messages: readonly { role: string; text: string }[]
}

function extractMessageText(message: GenerateOptions['messages'][number]): string {
  if (typeof message.content === 'string') return message.content
  return message.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map(block => block.text)
    .join('\n')
}

function textChunks(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function createScriptedModelPlugin(
  captured: CapturedRequest[],
  script: (options: GenerateOptions, index: number) => StreamChunk[],
): NativePlugin {
  let callIndex = 0
  class ScriptedAdapter extends LlmAdapter {
    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return Promise.resolve({ provider, id: model, name: model })
    }
    override async prepareCall(provider: string, model: string): Promise<PreparedAdapterCall> {
      return {
        model: await this.resolveModel(provider, model),
        supportsOutputTokenLimit: async () => true,
        stream: options => this.stream(options),
      }
    }
    async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      const messages = options.messages.map(msg => ({
        role: msg.role,
        text: extractMessageText(msg),
      }))
      const system = messages.find(m => m.role === 'system')?.text ?? ''
      captured.push({
        ...(options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) }),
        system,
        messages,
      })
      const chunks = script(options, callIndex)
      callIndex += 1
      for (const chunk of chunks) yield chunk
    }
  }
  const adapter = new ScriptedAdapter()
  return {
    apiVersion: 1,
    name: 'test-scripted-model',
    targets: ['host'],
    requires: [],
    provides: ['model'],
    resolve: () => (context) => { context.provide('model', adapter) },
  }
}

async function bootHost(opts: {
  rshHome: string
  cwd: string
  sessionsDir: string
  rsiEnabled?: boolean
  captured: CapturedRequest[]
  script?: (options: GenerateOptions, index: number) => StreamChunk[]
  extraPlugins?: readonly { plugin: NativePlugin; scope: NativeScope; config: unknown }[]
  configurePlugins?: (scope: NativeScope) => void
}) {
  const rootScope = new NativeScope()
  let app: NativeHeadlessApplication | undefined
  let storage: NativeSessionPersistenceOperations | undefined
  let rsiPolicySvc: NativeRsiPolicy | undefined

  const captureServices: NativePlugin = {
    apiVersion: 1,
    name: 'test-capture',
    targets: ['host'],
    requires: ['application', 'sessionPersistence', 'rsiPolicy'],
    provides: [],
    resolve: () => (context) => {
      app = context.require('application') as NativeHeadlessApplication
      storage = context.require('sessionPersistence')
      rsiPolicySvc = context.require('rsiPolicy')
    },
  }

  const defaultScript = (): StreamChunk[] => textChunks('ok')

  const host = new NativeHost(resolveInstallation([
    { plugin: localFilesystemPlugin, scope: rootScope, config: { cwd: opts.cwd } },
    { plugin: policyPlugin, scope: rootScope, config: undefined },
    { plugin: storagePlugin, scope: rootScope, config: { root: opts.sessionsDir, compression: 'none' } },
    { plugin: agentPlugin, scope: rootScope, config: undefined },
    { plugin: sessionExecutionPlugin, scope: rootScope, config: undefined },
    { plugin: createScriptedModelPlugin(opts.captured, opts.script ?? defaultScript), scope: rootScope, config: undefined },
    { plugin: modelExecutionPlugin, scope: rootScope, config: undefined },
    { plugin: promptPlugin, scope: rootScope, config: undefined },
    { plugin: toolsPlugin, scope: rootScope, config: undefined },
    { plugin: subagentPlugin, scope: rootScope, config: { providerName: 'spawn' } },
    { plugin: toolSubagentPlugin, scope: rootScope, config: { toolName: 'subagent', maxDepth: 2 } },
    { plugin: instructionsPlugin, scope: rootScope, config: { rshHome: opts.rshHome, maxBytes: 65_536 } },
    { plugin: rsiPolicyPlugin, scope: rootScope, config: { enabled: opts.rsiEnabled ?? false, rshHome: opts.rshHome } },
    {
      plugin: headlessPlugin,
      scope: rootScope,
      config: { cwd: opts.cwd, provider: 'fixture', model: 'fixture-model', systemPrompt: 'BASE_SYSTEM_PROMPT', maxSteps: 4 },
    },
    ...(opts.extraPlugins?.map(p => ({ ...p, scope: rootScope })) ?? []),
    { plugin: captureServices, scope: rootScope, config: undefined },
  ], 'host'))
  await host.start()

  const readSessionEvents = async (sessionId: string): Promise<readonly SessionEvent[]> => {
    await using reader = await storage!.open(SessionId(sessionId), 'read', { signal: new AbortController().signal })
    return (await reader.read(0, Number.MAX_SAFE_INTEGER, { signal: new AbortController().signal })).events
  }

  return {
    app: app!,
    rsiPolicy: rsiPolicySvc!,
    readSessionEvents,
    dispose: () => host.stop(),
  }
}

function setupSignedWorkspace(rshHome: string, workspaceRoot: string, keyPair: { publicKey: string; privateKey: string }) {
  const workspaceId = 'ws-headless-lifecycle'
  const storeRoot = join(rshHome, 'rsi', 'stores', workspaceId)

  const writeGen = (
    genId: string,
    parentId: string | null,
    parentDigest: string | null,
    policy: Record<string, unknown>,
    experience: Record<string, unknown>,
  ) => {
    const genDir = join(storeRoot, 'generations', genId)
    mkdirSync(genDir, { recursive: true })
    const policyBytes = Buffer.from(`${JSON.stringify(policy, null, 2)}\n`, 'utf8')
    const expBytes = Buffer.from(`${JSON.stringify(experience, null, 2)}\n`, 'utf8')
    writeFileSync(join(genDir, 'policy.json'), policyBytes)
    writeFileSync(join(genDir, 'experience.json'), expBytes)
    const body: Record<string, unknown> = {
      schemaVersion: 1,
      workspaceId,
      generationId: genId,
      parentGenerationId: parentId,
      parentManifestDigest: parentDigest,
      kind: parentId === null ? 'base' : 'manual',
      createdAt: '2026-12-16T10:00:00Z',
      policySnapshot: { digest: sha256Hex(policyBytes), path: 'policy.json' },
      experienceSnapshot: { digest: sha256Hex(expBytes), path: 'experience.json' },
      allowedFields: ['checklist', 'contextPreferences', 'toolGuidance'],
      compatibleRange: { minSessionFormat: 3, maxSessionFormat: 3, minPolicySchemaVersion: 1, maxPolicySchemaVersion: 1 },
      lastUsableGenerationId: parentId,
      verification: { verdictId: `v-${genId}`, passed: true, evaluatedAt: '2026-12-16T10:00:00Z' },
      signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:00:00Z' },
      approver: { id: 'approver-1', mode: 'manual', approvedAt: '2026-12-16T10:00:00Z' },
    }
    const manifestDigest = computeManifestV1Digest(body)
    const signature = signBase64(keyPair.privateKey, manifestV1SigningMessage(manifestDigest))
    writeJson(join(genDir, 'manifest.v1.json'), { ...body, manifestDigest, signature })
    return { manifestDigest, policyDigest: sha256Hex(policyBytes), experienceDigest: sha256Hex(expBytes) }
  }

  const writeStable = (genId: string, manifestDigest: string, revision: number) => {
    const refBody = {
      schemaVersion: 1,
      workspaceId,
      generation: genId,
      manifestDigest,
      revision,
      updatedAt: '2026-12-16T10:01:00Z',
      by: 'manual-test',
      reason: `stable -> ${genId} (rev ${revision})`,
      signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:01:00Z' },
    }
    writeJson(join(storeRoot, 'refs', 'stable.json'), {
      ...refBody,
      signature: signBase64(keyPair.privateKey, refV1SigningMessage(refBody)),
    })
  }

  const writeRevoked = (revision: number, gens: string[], digests: string[]) => {
    const body = {
      schemaVersion: 1,
      workspaceId,
      revision,
      updatedAt: '2026-12-16T10:02:00Z',
      revokedGenerations: gens,
      revokedManifestDigests: digests,
      revokedSignerKeyIds: [],
      reason: `revoke rev ${revision}`,
      signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:02:00Z' },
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

  return { workspaceId, storeRoot, writeGen, writeStable, writeRevoked }
}

describe('Native Headless RSI policy lifecycle integration', () => {
  it('runs A1 -> B2 -> A3, resume pinning, child inheritance, fork, unpinned baseline, revocation, and contextPreferences ordering', async () => {
    const sandbox = makeTempDir('rsi-headless-life-')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    const sessionsDir = join(sandbox, 'sessions')
    mkdirSync(workspace, { recursive: true })
    writeFileSync(join(workspace, 'AGENTS.md'), 'AGENTS_FILE_BODY')
    writeFileSync(join(workspace, 'CLAUDE.md'), 'CLAUDE_FILE_BODY')

    const keyPair = makeEd25519TestPair()
    const store = setupSignedWorkspace(rshHome, workspace, keyPair)
    const g1 = store.writeGen('g0001', null, null, {
      schemaVersion: 1,
      checklist: ['POLICY_A_CHECK_1'],
      contextPreferences: { preferredInstructionFiles: ['CLAUDE.md', 'AGENTS.md'] },
      toolGuidance: { read_file: 'POLICY_A_TOOL' },
    }, { schemaVersion: 1, summary: 'EXP_SECRET_A_NEVER_INJECT', entries: [] })

    const g2 = store.writeGen('g0002', 'g0001', g1.manifestDigest, {
      schemaVersion: 1,
      checklist: ['POLICY_B_CHECK_2'],
      contextPreferences: { preferredInstructionFiles: ['AGENTS.md', 'CLAUDE.md'] },
      toolGuidance: { read_file: 'POLICY_B_TOOL' },
    }, { schemaVersion: 1, summary: 'EXP_SECRET_B_NEVER_INJECT', entries: [] })

    store.writeStable('g0001', g1.manifestDigest, 1)

    // 0. Default OFF (enabled: false) -> old baseline session created
    const capturedOff: CapturedRequest[] = []
    const hostOff = await bootHost({ rshHome, cwd: workspace, sessionsDir, rsiEnabled: false, captured: capturedOff })
    try {
      await hostOff.app.executeTurn({
        id: SessionId('old-baseline'),
        resume: false,
        message: createUserMessage({ content: [{ type: 'text', text: 'hello baseline' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      expect(capturedOff).toHaveLength(1)
      const joinedOff = capturedOff[0]!.messages.map(m => m.text).join('\n')
      expect(joinedOff).not.toContain('POLICY_A_CHECK_1')
      expect(joinedOff).not.toContain('EXP_SECRET_A_NEVER_INJECT')
      expect((await hostOff.readSessionEvents('old-baseline')).some(e => e.type === 'policy/applied')).toBe(false)
    } finally {
      await hostOff.dispose()
    }

    // 1. Enable policy: Session A1 (with subagent delegation while stable=B2 in step 2)
    const capturedOn: CapturedRequest[] = []
    const hostA = await bootHost({
      rshHome,
      cwd: workspace,
      sessionsDir,
      rsiEnabled: true,
      captured: capturedOn,
      script: (options, index) => {
        if (String(options.sessionId) === 'sess-a1-sub' && index === 1) {
          const callId = ToolCallId('call-sub-1')
          const argsJson = JSON.stringify({ prompt: 'child check', description: 'child' })
          return [
            { type: 'block-start', index: 0, blockType: 'tool-call' },
            { type: 'tool-call-delta', index: 0, id: callId, name: 'subagent', argumentsDelta: argsJson },
            { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: 'subagent', arguments: argsJson } },
            { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
            { type: 'finish', reason: { kind: 'tool-calls' } },
          ]
        }
        return textChunks(`reply-${index}`)
      },
    })
    try {
      await hostA.app.executeTurn({
        id: SessionId('sess-a1'),
        resume: false,
        message: createUserMessage({ content: [{ type: 'text', text: 'turn A1' }], source: { kind: 'user' } }),
      }, new AbortController().signal)

      const reqA1 = capturedOn[0]!.messages.map(m => m.text).join('\n')
      expect(reqA1).toContain('POLICY_A_CHECK_1')
      expect(reqA1).not.toContain('EXP_SECRET_A_NEVER_INJECT')
      // Verify contextPreferences reordered CLAUDE.md ahead of AGENTS.md within agent-instructions
      expect(reqA1.indexOf('CLAUDE_FILE_BODY')).toBeLessThan(reqA1.indexOf('AGENTS_FILE_BODY'))

      const eventsA1 = await hostA.readSessionEvents('sess-a1')
      const appliedA1 = eventsA1.find(e => e.type === 'policy/applied')
      expect(appliedA1?.type === 'policy/applied' ? appliedA1.data : undefined).toMatchObject({
        status: 'applied',
        generationId: 'g0001',
        manifestDigest: g1.manifestDigest,
        policyDigest: g1.policyDigest,
        experienceDigest: g1.experienceDigest,
      })

      // Move stable to B2
      store.writeStable('g0002', g2.manifestDigest, 2)

      // Spawn a new session with subagent AFTER stable moved to B2, wait: first start sess-a1-sub before B2?
      // Actually resume sess-a1 WHILE stable is B2 -> must keep A1 and NOT switch to B2!
      await hostA.app.executeTurn({
        id: SessionId('sess-a1'),
        resume: true,
        message: createUserMessage({ content: [{ type: 'text', text: 'resume A1 during B2' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      const reqA1Resume = capturedOn[1]!.messages.map(m => m.text).join('\n')
      expect(reqA1Resume).toContain('POLICY_A_CHECK_1')
      expect(reqA1Resume).not.toContain('POLICY_B_CHECK_2')

      // Fork sess-a1 while stable is B2 -> forked session must inherit g0001!
      await hostA.app.rootExecution.fork({
        route: 'root' as never,
        source: SessionId('sess-a1'),
        id: SessionId('sess-a1-fork'),
      }, new AbortController().signal)
      await hostA.app.executeTurn({
        id: SessionId('sess-a1-fork'),
        resume: true,
        message: createUserMessage({ content: [{ type: 'text', text: 'forked turn' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      const reqFork = capturedOn[2]!.messages.map(m => m.text).join('\n')
      expect(reqFork).toContain('POLICY_A_CHECK_1')
      expect(reqFork).not.toContain('POLICY_B_CHECK_2')

      // New Session B2 -> must pick up B2 (and order AGENTS.md ahead of CLAUDE.md)
      await hostA.app.executeTurn({
        id: SessionId('sess-b2'),
        resume: false,
        message: createUserMessage({ content: [{ type: 'text', text: 'turn B2' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      const reqB2 = capturedOn[3]!.messages.map(m => m.text).join('\n')
      expect(reqB2).toContain('POLICY_B_CHECK_2')
      expect(reqB2).not.toContain('POLICY_A_CHECK_1')
      expect(reqB2).not.toContain('EXP_SECRET_B_NEVER_INJECT')
      expect(reqB2.indexOf('AGENTS_FILE_BODY')).toBeLessThan(reqB2.indexOf('CLAUDE_FILE_BODY'))

      // Old unpinned baseline session resumed while policy enabled -> stays baseline!
      await hostA.app.executeTurn({
        id: SessionId('old-baseline'),
        resume: true,
        message: createUserMessage({ content: [{ type: 'text', text: 'resume old baseline' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      const reqOldResume = capturedOn[4]!.messages.map(m => m.text).join('\n')
      expect(reqOldResume).not.toContain('POLICY_A_CHECK_1')
      expect(reqOldResume).not.toContain('POLICY_B_CHECK_2')

      // Rollback stable to A3 (revision 3)
      store.writeStable('g0001', g1.manifestDigest, 3)

      // New Session A3 -> restores Policy A
      await hostA.app.executeTurn({
        id: SessionId('sess-a3'),
        resume: false,
        message: createUserMessage({ content: [{ type: 'text', text: 'turn A3' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      const reqA3 = capturedOn[5]!.messages.map(m => m.text).join('\n')
      expect(reqA3).toContain('POLICY_A_CHECK_1')
      expect(reqA3).not.toContain('POLICY_B_CHECK_2')

      // Resume historical B2 after A3 rollback -> must keep B2!
      await hostA.app.executeTurn({
        id: SessionId('sess-b2'),
        resume: true,
        message: createUserMessage({ content: [{ type: 'text', text: 'resume B2 after A3' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      const reqB2Resume = capturedOn[6]!.messages.map(m => m.text).join('\n')
      expect(reqB2Resume).toContain('POLICY_B_CHECK_2')
      expect(reqB2Resume).not.toContain('POLICY_A_CHECK_1')

      // Revoke g0002 -> resuming sess-b2 must REFUSE (never silently fall back to g0001 or baseline)
      store.writeRevoked(1, ['g0002'], [g2.manifestDigest])
      await expect(hostA.app.executeTurn({
        id: SessionId('sess-b2'),
        resume: true,
        message: createUserMessage({ content: [{ type: 'text', text: 'after revoke' }], source: { kind: 'user' } }),
      }, new AbortController().signal)).rejects.toThrow(/REVOKED/)
    } finally {
      await hostA.dispose()
    }

    // Disabling policy on a fresh host allows new baseline session, refuses resuming pinned sess-a1
    const capturedDisable: CapturedRequest[] = []
    const hostDisabled = await bootHost({ rshHome, cwd: workspace, sessionsDir, rsiEnabled: false, captured: capturedDisable })
    try {
      await hostDisabled.app.executeTurn({
        id: SessionId('sess-new-disabled'),
        resume: false,
        message: createUserMessage({ content: [{ type: 'text', text: 'disabled new' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      expect(capturedDisable[0]!.messages.map(m => m.text).join('\n')).not.toContain('POLICY_A_CHECK_1')

      await expect(hostDisabled.app.executeTurn({
        id: SessionId('sess-a1'),
        resume: true,
        message: createUserMessage({ content: [{ type: 'text', text: 'disabled resume' }], source: { kind: 'user' } }),
      }, new AbortController().signal)).rejects.toThrow(/POLICY_DISABLED_FOR_PINNED_SESSION/)
    } finally {
      await hostDisabled.dispose()
    }
  })

  it('inherits parent pinned snapshot into delegated subagent child even when stable flips mid-flight', async () => {
    const sandbox = makeTempDir('rsi-subagent-life-')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    const sessionsDir = join(sandbox, 'sessions')
    mkdirSync(workspace, { recursive: true })

    const keyPair = makeEd25519TestPair()
    const store = setupSignedWorkspace(rshHome, workspace, keyPair)
    const g1 = store.writeGen('g0001', null, null, {
      schemaVersion: 1,
      checklist: ['SUBAGENT_PARENT_A'],
    }, { schemaVersion: 1, summary: 'EXP_A', entries: [] })
    const g2 = store.writeGen('g0002', 'g0001', g1.manifestDigest, {
      schemaVersion: 1,
      checklist: ['SUBAGENT_DRIFT_B'],
    }, { schemaVersion: 1, summary: 'EXP_B', entries: [] })
    store.writeStable('g0001', g1.manifestDigest, 1)

    const captured: CapturedRequest[] = []
    let flipped = false
    const host = await bootHost({
      rshHome,
      cwd: workspace,
      sessionsDir,
      rsiEnabled: true,
      captured,
      script: (options) => {
        if (!flipped && String(options.sessionId) === 'parent-sess') {
          flipped = true
          // Flip stable to B2 right before parent dispatches subagent!
          store.writeStable('g0002', g2.manifestDigest, 2)
          const callId = ToolCallId('sub-1')
          const argsJson = JSON.stringify({ prompt: 'inspect child', description: 'child task' })
          return [
            { type: 'block-start', index: 0, blockType: 'tool-call' },
            { type: 'tool-call-delta', index: 0, id: callId, name: 'subagent', argumentsDelta: argsJson },
            { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: 'subagent', arguments: argsJson } },
            { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
            { type: 'finish', reason: { kind: 'tool-calls' } },
          ]
        }
        return textChunks('done')
      },
    })
    try {
      await host.app.executeTurn({
        id: SessionId('parent-sess'),
        resume: false,
        message: createUserMessage({ content: [{ type: 'text', text: 'delegate' }], source: { kind: 'user' } }),
      }, new AbortController().signal)

      const childReq = captured.find(req => req.sessionId !== 'parent-sess')
      expect(childReq).toBeDefined()
      const childText = childReq!.messages.map(m => m.text).join('\n')
      expect(childText).toContain('SUBAGENT_PARENT_A')
      expect(childText).not.toContain('SUBAGENT_DRIFT_B')

      const childEvents = await host.readSessionEvents(childReq!.sessionId!)
      expect(host.rsiPolicy.hasPersistedContextMessage(childEvents)).toBe(true)
      const inheritedEvent = childEvents.find(e => e.type === 'policy/applied')
      expect(inheritedEvent?.type === 'policy/applied' ? inheritedEvent.data : undefined).toMatchObject({
        status: 'inherited',
        generationId: 'g0001',
        manifestDigest: g1.manifestDigest,
        experienceDigest: g1.experienceDigest,
        parentSessionId: SessionId('parent-sess'),
      })
    } finally {
      await host.dispose()
    }
  })

  it('replaces inherited policy context with cleared message when subagent_fork removes the only guided tool', async () => {
    const sandbox = makeTempDir('rsi-subagent-fork-clear-')
    const rshHome = join(sandbox, 'rsh-home')
    const workspace = join(sandbox, 'workspace')
    const sessionsDir = join(sandbox, 'sessions')
    mkdirSync(workspace, { recursive: true })

    const keyPair = makeEd25519TestPair()
    const store = setupSignedWorkspace(rshHome, workspace, keyPair)
    const g1 = store.writeGen('g0001', null, null, {
      schemaVersion: 1,
      toolGuidance: { read_file: 'ONLY_READ_FILE_GUIDANCE_TO_CLEAR' },
    }, { schemaVersion: 1, summary: 'EXP_CLEAR', entries: [] })
    store.writeStable('g0001', g1.manifestDigest, 1)

    const captured: CapturedRequest[] = []
    let sentForkTool = false
    const host = await bootHost({
      rshHome,
      cwd: workspace,
      sessionsDir,
      rsiEnabled: true,
      captured,
      extraPlugins: [{
        plugin: toolSubagentPlugin,
        scope: undefined as unknown as NativeScope,
        config: {
          toolName: 'subagent_fork',
          maxDepth: 2,
          backgroundMode: 'one-shot',
          inheritCompletedTurns: true,
          toolFilter: { deny: ['read_file'] },
        },
      }],
      script: (options) => {
        if (!sentForkTool && String(options.sessionId) === 'parent-clear' && captured.length === 2) {
          sentForkTool = true
          const callId = ToolCallId('fork-clear-1')
          const argsJson = JSON.stringify({ prompt: 'forked child prompt', description: 'clear check' })
          return [
            { type: 'block-start', index: 0, blockType: 'tool-call' },
            { type: 'tool-call-delta', index: 0, id: callId, name: 'subagent_fork', argumentsDelta: argsJson },
            { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: 'subagent_fork', arguments: argsJson } },
            { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
            { type: 'finish', reason: { kind: 'tool-calls' } },
          ]
        }
        return textChunks('ok')
      },
    })
    try {
      await host.app.executeTurn({
        id: SessionId('parent-clear'),
        resume: false,
        message: createUserMessage({ content: [{ type: 'text', text: 'turn 1' }], source: { kind: 'user' } }),
      }, new AbortController().signal)
      expect(captured[0]!.messages.map(m => m.text).join('\n')).toContain('ONLY_READ_FILE_GUIDANCE_TO_CLEAR')

      await host.app.executeTurn({
        id: SessionId('parent-clear'),
        resume: true,
        message: createUserMessage({ content: [{ type: 'text', text: 'turn 2 fork' }], source: { kind: 'user' } }),
      }, new AbortController().signal)

      const childReq = captured.find(req => req.sessionId !== 'parent-clear')
      expect(childReq).toBeDefined()
      const childText = childReq!.messages.map(m => m.text).join('\n')
      expect(childText).not.toContain('ONLY_READ_FILE_GUIDANCE_TO_CLEAR')
      expect(childText).toContain('no applicable advisory sections')
    } finally {
      await host.dispose()
    }
  })
})
