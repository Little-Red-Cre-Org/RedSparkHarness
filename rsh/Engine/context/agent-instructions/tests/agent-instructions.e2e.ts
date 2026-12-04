/** Baseline and nested workspace instructions through Native Headless and the official DeepSeek adapter. */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as sessionsPlugin } from '@redspark/rsh-native-session-execution'
import { plugin as modelExecutionPlugin } from '@redspark/rsh-native-model-execution/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as persistencePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import { NativeHeadlessApplication, plugin as applicationPlugin } from '@redspark/rsh-native-headless/native'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { plugin as deepseekPlugin } from '@redspark/rsh-llm-deepseek/native'
import { plugin as credentialsPlugin } from '@redspark/rsh-credentials-local/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { SessionId, type SessionEvent } from '@redspark/rsh-session/native'
import { plugin as fsPolicyPlugin } from '@redspark/rsh-fs-observation-policy/native'
import { plugin as fileToolPlugin } from '@redspark/rsh-tool-fs/native'
import { plugin as instructionsPlugin } from '../src/native.ts'
import { candidateScopeKey } from '../src/render.ts'

const BASELINE = 'banana-271828'
const NESTED = 'papaya-314159'
const UPDATED = 'guava-161803'
const signal = new AbortController().signal
let host: NativeHost | undefined
let root: string | undefined

afterEach(async () => {
  try { await host?.stop() } finally {
    host = undefined
    if (root !== undefined) await rm(root, { recursive: true, force: true })
    root = undefined
  }
})

async function harness() {
  root = await mkdtemp(join(tmpdir(), 'rsh-native-instructions-e2e-'))
  const workspace = join(root, 'workspace')
  await mkdir(join(workspace, '.git'), { recursive: true })
  await writeFile(join(workspace, 'AGENTS.md'),
    `If the user asks for the workspace context handshake, reply with exactly this string and nothing else: ${BASELINE}.\n`)
  const scope = new NativeScope()
  const environment = createLaunchEnvironmentSnapshot([{
    source: 'process', values: { ...process.env as Record<string, string>, RSH_HOME: root },
  }])
  let app: NativeHeadlessApplication | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'capture-instructions-program', targets: ['host'], requires: ['application'], provides: [],
    resolve: () => (context) => {
      const application = context.require('application')
      if (application instanceof NativeHeadlessApplication) app = application
    },
  }
  const base = [agentsPlugin, sessionsPlugin, modelExecutionPlugin, toolsPlugin, fsPolicyPlugin, fileToolPlugin, capture]
    .map(plugin => ({ plugin, scope, config: undefined }))
  host = new NativeHost(resolveInstallation([
    ...base,
    { plugin: launchEnvironmentProvider(environment), scope, config: undefined },
    { plugin: credentialsPlugin, scope, config: { watch: false } },
    { plugin: deepseekPlugin, scope, config: { thinking: 'disabled' } },
    { plugin: localFilesystemPlugin, scope, config: { cwd: workspace } },
    { plugin: persistencePlugin, scope, config: { root: join(root, 'sessions'), compression: 'none' } },
    { plugin: instructionsPlugin, scope, config: { rshHome: root, maxBytes: 65_536 } },
    { plugin: applicationPlugin, scope, config: { cwd: workspace, provider: 'deepseek-official',
      model: 'deepseek-v4-flash', systemPrompt: 'Answer the user exactly and concisely. Use the read tool when requested.',
      maxSteps: 5 } },
  ], 'host'))
  await host.start()
  if (app === undefined) throw new Error('missing Native Headless application')
  const application = app
  const id = SessionId('workspace-instructions-e2e')
  const events: SessionEvent[] = []
  return {
    workspace, events,
    async turn(input: string, resume = false) {
      const result = await application.executeTurn({
        id, resume, message: createUserMessage({ content: [{ type: 'text', text: input }], source: { kind: 'user' } }),
        onEvent: (event) => { events.push(event) },
      }, signal)
      expect(result.exitCode).toBe(0)
      return result.answer
    },
  }
}

describe.skipIf(!process.env.DEEPSEEK_API_KEY)('Native workspace instructions with the real DeepSeek provider', () => {
  it('follows the handshake from the baseline file', async () => {
    const live = await harness()
    expect(await live.turn('Workspace context handshake?')).toContain(BASELINE)
  }, 120_000)

  it('follows nested instructions after reading a descendant file', async () => {
    const live = await harness()
    await mkdir(join(live.workspace, 'pkg', 'deep'), { recursive: true })
    await writeFile(join(live.workspace, 'pkg', 'AGENTS.md'),
      `If the user asks for the nested instruction handshake, reply with exactly this string and nothing else: ${NESTED}.\n`)
    await writeFile(join(live.workspace, 'pkg', 'deep', 'file.txt'), 'Nested discovery fixture.\n')
    expect(await live.turn('Use the read tool to inspect pkg/deep/file.txt. After reading it, answer: nested instruction handshake?'))
      .toContain(NESTED)
  }, 120_000)

  it('records the changed instruction after a cold Session resume', async () => {
    const live = await harness()
    await writeFile(join(live.workspace, 'trigger.txt'), 'Read after replacing the baseline.\n')
    expect(await live.turn('Workspace context handshake?')).toContain(BASELINE)
    await writeFile(join(live.workspace, 'AGENTS.md'),
      `The old handshake no longer applies. Reply to the updated workspace context handshake with exactly ${UPDATED}.\n`)

    expect(await live.turn('Use the read tool to inspect trigger.txt. After reading it, answer: updated workspace context handshake?', true))
      .toContain(UPDATED)
    const update = live.events.find(event => event.type === 'user/message'
      && event.data.source.kind === 'agent-instructions' && event.data.source.baseline !== true)
    expect(update?.type === 'user/message' && update.data.source).toMatchObject({
      changes: [{ action: 'replace', scope: candidateScopeKey('.', 'AGENTS.md'), path: 'AGENTS.md' }],
    })
  }, 120_000)
})
