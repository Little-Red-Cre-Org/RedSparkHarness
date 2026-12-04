import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { NativeHost, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { SessionId } from '@redspark/rsh-session/native'
import { JsonlSessionBackend } from '@redspark/rsh-session-persistence-jsonl'
import { plugin as feedbackCommands } from '@redspark/rsh-command-feedback/native'
import { createAssistantMessage, createUserMessage } from '@redspark/rsh-llm/native'
import { plugin as deepseek } from '@redspark/rsh-llm-deepseek/native'
import { plugin as extensions } from '@redspark/rsh-deepseek-llm-api-extensions/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { plugin as credentials } from '@redspark/rsh-credentials-local/native'
import type { NativeModel } from '@redspark/rsh-native-model-execution'
import type { NativeSessionFeedbackOperations } from '@redspark/rsh-command-feedback/native-definition'
import { startMockLlmServer } from '@redspark/rsh-llm-mock-server'
import { setupHarness } from '../../../feedback/message-feedback/tests/helpers.ts'
import { plugin as sessionLog } from '../src/native.ts'
import { foldAcceptedThrough } from '../src/wire.ts'
import type { DeepSeekSessionLogExtension } from '../src/types.ts'

it('uploads Native session and message feedback through the official provider route', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsh-native-feedback-upload-'))
  const storage = new JsonlSessionBackend({ root: join(root, 'sessions'), compression: 'none' })
  const feedback = await setupHarness(1024, storage)
  const server = await startMockLlmServer({ sequence: ['invalid_request', 'success', 'success'] })
  const session = feedback.ctx.sessions.create(SessionId('feedback-upload'))
  const active = feedback.ctx.activeSessions
  const owner = active.owners().find(candidate => candidate.session === session)
  if (owner === undefined) throw new Error('missing live feedback owner')
  const scope = owner.agent.scope
  let model: NativeModel | undefined
  let sessionFeedback: NativeSessionFeedbackOperations | undefined
  const services: NativePlugin = {
    apiVersion: 1, name: 'native-feedback-upload-fixture', targets: ['host'],
    requires: [], provides: ['activeSessions'],
    resolve: () => (context) => { context.provide('activeSessions', active) },
  }
  const capture: NativePlugin = {
    apiVersion: 1, name: 'native-feedback-upload-capture', targets: ['host'],
    requires: ['model', 'sessionFeedback'], provides: [],
    resolve: () => (context) => {
      model = context.require('model')
      sessionFeedback = context.require('sessionFeedback')
    },
  }
  const environment = launchEnvironmentProvider(createLaunchEnvironmentSnapshot([
    { source: 'process', values: { RSH_HOME: root, DEEPSEEK_API_KEY: 'feedback-test-key' } },
  ]))
  const host = new NativeHost(resolveInstallation([
    { plugin: services, scope, config: undefined },
    { plugin: environment, scope, config: undefined },
    { plugin: credentials, scope, config: { rshHome: root, watch: false } },
    { plugin: extensions, scope, config: undefined },
    { plugin: sessionLog, scope, config: { enabled: true } },
    { plugin: feedbackCommands, scope, config: undefined },
    { plugin: deepseek, scope, config: { baseURL: server.baseURL } },
    { plugin: capture, scope, config: undefined },
  ], 'host'))
  const handle = await storage.create(session.header)
  const history = async () => {
    // oxlint-disable-next-line typescript/no-deprecated -- The fixture owns the test Session's accepted journal.
    return session.snapshotEvents()
  }
  let storedCount = 0
  feedback.ctx.onFlush(async () => {
    const events = await history()
    await handle.append(events.slice(storedCount))
    await handle.flush()
    storedCount = events.length
  })
  const acceptedThrough = async () => foldAcceptedThrough(session.id, session.header.version, await history())
  try {
    await host.start()
    if (model === undefined || sessionFeedback === undefined) throw new Error('missing Native feedback upload services')
    const provider = model
    const user = createUserMessage({ content: [{ type: 'text', text: 'Question' }], source: { kind: 'user' } })
    const assistant = createAssistantMessage({ content: [{ type: 'text', text: 'Answer' }], source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } })
    session.append('user/message', user, { surfaceOp: 'append' })
    session.append('assistant/message', { message: assistant, stream: [], turn: 1, step: 1 }, { surfaceOp: 'append' })
    const messages = session.deriveMessages()
    await expect(sessionFeedback.record(owner, { text: '  The session needs a clearer explanation.  ' }))
      .resolves.toEqual({ ok: true, value: { recorded: true } })
    const created = await feedback.ctx.messageFeedback.put({ sessionId: session.id, messageId: assistant.id, rating: 'negative', note: 'Explain the result.', ifVersion: null })
    if (!created.ok) throw new Error(created.error.code)
    const initialPrefix = await history()
    const request = async () => {
      const chunks = []
      for await (const chunk of provider.stream({ provider: 'deepseek-official', model: 'deepseek-v4-flash', sessionId: session.id, messages: session.deriveMessages() })) chunks.push(chunk)
      return chunks.at(-1)
    }
    await expect(request()).rejects.toMatchObject({ name: 'LlmError', failure: { status: 400 } })
    expect(await acceptedThrough()).toBe(-1)
    expect(await request()).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    const first = (server.requests[0]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log
    const retry = (server.requests[1]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log
    expect(retry).toEqual(first)
    expect(first.events).toEqual(initialPrefix)
    expect(first.events.slice(-2)).toMatchObject([
      { type: 'feedback/record', data: { text: 'The session needs a clearer explanation.' } },
      { type: 'feedback/message-put', data: { sessionId: session.id, item: created.value } },
    ])
    expect(await acceptedThrough()).toBe(first.throughSeq)

    const edited = await feedback.ctx.messageFeedback.put({
      sessionId: session.id, messageId: assistant.id, rating: 'positive',
      note: 'The explanation is clear now.', ifVersion: created.value.version,
    })
    if (!edited.ok) throw new Error(edited.error.code)
    expect(await feedback.ctx.messageFeedback.delete({
      sessionId: session.id, messageId: assistant.id, ifVersion: edited.value.version,
    })).toEqual({ ok: true, value: { absent: true } })
    expect(await request()).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    const suffix = (server.requests[2]!.body as { dsh_session_log: DeepSeekSessionLogExtension }).dsh_session_log
    expect(suffix.afterSeq).toBe(first.throughSeq)
    expect(suffix.events).toMatchObject([
      { type: 'session-log-deepseek/delivery-accepted' },
      { type: 'feedback/message-put', data: { sessionId: session.id, item: edited.value } },
      { type: 'feedback/message-delete', data: { sessionId: session.id, messageId: assistant.id } },
    ])
    expect(suffix.events.every(event => event.seq > first.throughSeq)).toBe(true)
    expect(await acceptedThrough()).toBe(suffix.throughSeq)
    expect(session.deriveMessages()).toEqual(messages)
    expect(await feedback.ctx.messageFeedback.list({ sessionId: session.id })).toEqual({ ok: true, value: { items: [] } })
    for (const wire of server.requests) {
      expect(wire.path).toBe('/chat/completions')
      expect(wire.body).not.toHaveProperty('dsh_feedback')
      expect(wire.body).toMatchObject({ model: 'deepseek-v4-flash', messages: [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Answer' },
      ] })
    }
    await owner.flush()
    expect((await handle.read()).events).toEqual(await history())
  } finally {
    await host.stop()
    await handle.close()
    await feedback.dispose()
    await storage.close()
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})
