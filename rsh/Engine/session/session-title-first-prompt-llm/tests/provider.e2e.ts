/** First-prompt title generation through the Native Headless Program and the official DeepSeek adapter. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as sessionsPlugin } from '@redspark/rsh-native-session-execution'
import { plugin as modelExecutionPlugin } from '@redspark/rsh-native-model-execution/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as persistencePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import { JsonlSessionBackend } from '@redspark/rsh-session-persistence-jsonl'
import { NativeHeadlessApplication, plugin as applicationPlugin } from '@redspark/rsh-native-headless/native'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { plugin as deepseekPlugin } from '@redspark/rsh-llm-deepseek/native'
import { plugin as credentialsPlugin } from '@redspark/rsh-credentials-local/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { SessionId } from '@redspark/rsh-session/native'
import { plugin as titlesPlugin } from '@redspark/rsh-session-title/native'
import { plugin as titleProvider } from '../src/native.ts'

it.skipIf(!process.env.DEEPSEEK_API_KEY)('replaces the fallback with a short title from the official DeepSeek adapter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsh-first-prompt-title-e2e-'))
  const storageRoot = join(root, 'sessions')
  const scope = new NativeScope()
  const environment = createLaunchEnvironmentSnapshot([{
    source: 'process',
    values: { ...process.env as Record<string, string>, RSH_HOME: root },
  }])
  const route = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }
  let app: NativeHeadlessApplication | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'first-prompt-title-e2e-capture', targets: ['host'], requires: ['application'], provides: [],
    resolve: () => (context) => {
      const application = context.require('application')
      if (application instanceof NativeHeadlessApplication) app = application
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: launchEnvironmentProvider(environment), scope, config: undefined },
    { plugin: credentialsPlugin, scope, config: { watch: false } },
    { plugin: deepseekPlugin, scope, config: { thinking: 'disabled' } },
    { plugin: agentsPlugin, scope, config: undefined },
    { plugin: sessionsPlugin, scope, config: undefined },
    { plugin: modelExecutionPlugin, scope, config: undefined },
    { plugin: toolsPlugin, scope, config: undefined },
    { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
    { plugin: persistencePlugin, scope, config: { root: storageRoot, compression: 'none' } },
    { plugin: titlesPlugin, scope, config: { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80 } },
    { plugin: titleProvider, scope, config: {
      ...route, targetWords: 5, targetCjkCharacters: 10, maxInputBytes: 4096, maxOutputTokens: 64, timeoutMs: 60000,
    } },
    { plugin: applicationPlugin, scope, config: { ...route, cwd: root, systemPrompt: 'Answer in one sentence.', maxSteps: 2 } },
    { plugin: capture, scope, config: undefined },
  ], 'host'))
  const storage = new JsonlSessionBackend({ root: storageRoot, compression: 'none' })
  const id = SessionId('real-title-provider')
  try {
    await host.start()
    if (app === undefined) throw new Error('missing native headless')
    await app.executeTurn({
      id, resume: false, message: createUserMessage({
        content: [{ type: 'text', text: 'Explain why append-only logs make session titles durable.' }],
        source: { kind: 'user' },
      }),
    }, new AbortController().signal)
    const reader = await storage.open(id, 'read')
    try {
      const { events } = await reader.read()
      const message = events.find(event => event.type === 'user/message')
      const titles = events.filter(event => event.type === 'session/title')
      expect(titles.map(event => event.data.source.kind)).toEqual(['fallback', 'provider'])
      const title = titles[1]?.data
      expect(title).toMatchObject({
        messageSeqs: [message?.seq],
        source: { kind: 'provider', provider: 'session-title-first-prompt-llm', model: route },
      })
      expect(title?.title.length).toBeGreaterThan(0)
      expect(Buffer.byteLength(title?.title ?? '', 'utf8')).toBeLessThanOrEqual(80)
    } finally { await reader.close() }
  } finally {
    await host.stop()
    await storage.close()
    await rm(root, { recursive: true, force: true })
  }
}, 120_000)
