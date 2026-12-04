import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { plugin as credentials } from '@redspark/rsh-credentials-local/native'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { plugin as deepseek } from '@redspark/rsh-llm-deepseek/native'
import { createUserMessage, expandAssistantStream } from '@redspark/rsh-llm/native'
import { startMockLlmServer, type MockLlmBehavior, type MockLlmServer } from '@redspark/rsh-llm-mock-server'
import { plugin as agents } from '@redspark/rsh-native-agent/native'
import { NativeHeadlessApplication, plugin as application } from '@redspark/rsh-native-headless/native'
import { plugin as modelExecution } from '@redspark/rsh-native-model-execution/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as activeSessions } from '@redspark/rsh-native-session-execution'
import { SessionId, type SessionEvent } from '@redspark/rsh-session/native'
import { plugin as persistence } from '@redspark/rsh-session-persistence-jsonl/native'
import type { NativeSessionPersistenceOperations } from '@redspark/rsh-session-persistence/native'
import { plugin as retry } from '../src/native.ts'

const cleanup: (() => Promise<void>)[] = []
const servers: MockLlmServer[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  await Promise.all(servers.splice(0).map(server => server.close()))
})

async function start(sequence: readonly MockLlmBehavior[],
  options: Omit<Parameters<typeof startMockLlmServer>[0], 'sequence'> = {}): Promise<MockLlmServer> {
  const server = await startMockLlmServer({ sequence, ...options })
  servers.push(server)
  return server
}

/** Exercise the actual official provider, retry registration and durable Program writer. */
async function harness(baseURL: string, options: { streamIdleTimeoutMs?: number; initialDelayMs?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'rsh-native-wire-retry-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const scope = new NativeScope()
  const observers = new Set<(event: SessionEvent) => void>()
  let app: NativeHeadlessApplication | undefined
  let storage: NativeSessionPersistenceOperations | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'wire-retry-test-observer', targets: ['host'],
    requires: ['application', 'activeSessions', 'sessionPersistence'], provides: [],
    resolve: () => (context) => {
      const service = context.require('application')
      if (!(service instanceof NativeHeadlessApplication)) throw new Error('wire retry: headless Program unavailable')
      app = service
      storage = context.require('sessionPersistence')
      const owners = context.require('activeSessions')
      const releases = new Map<SessionId, () => void>()
      context.effect(owners.onAttached(async (owner) => {
        releases.set(owner.session.id, owner.onEvent((event) => {
          for (const observe of observers) observe(event)
        }))
      }))
      context.effect(owners.onDetached(async (owner) => {
        releases.get(owner.session.id)?.()
        releases.delete(owner.session.id)
      }))
      context.own(() => { for (const dispose of releases.values()) dispose() })
    },
  }
  const environment = launchEnvironmentProvider(createLaunchEnvironmentSnapshot([
    { source: 'process', values: { RSH_HOME: root, DEEPSEEK_API_KEY: 'mock-key' } },
  ]))
  const host = new NativeHost(resolveInstallation([
    { plugin: agents, scope, config: undefined },
    { plugin: activeSessions, scope, config: undefined },
    { plugin: environment, scope, config: undefined },
    { plugin: credentials, scope, config: { rshHome: root, watch: false } },
    { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
    { plugin: persistence, scope, config: { root: join(root, 'sessions'), compression: 'none' } },
    { plugin: modelExecution, scope, config: undefined },
    { plugin: deepseek, scope, config: {
      baseURL, streamIdleTimeoutMs: options.streamIdleTimeoutMs ?? 1_000,
      retryPolicy: {
        mode: 'normal', maxRetries: 2,
        backoff: { initialDelayMs: options.initialDelayMs ?? 10, maxDelayMs: options.initialDelayMs ?? 10, jitterRatio: 0 },
      },
    } },
    { plugin: retry, scope, config: undefined },
    { plugin: application, scope, config: { cwd: root, provider: 'deepseek-official', model: 'mock-model', systemPrompt: 'Test response.' } },
    { plugin: capture, scope, config: undefined },
  ], 'host'))
  cleanup.push(() => host.stop())
  await host.start()
  if (app === undefined || storage === undefined) throw new Error('wire retry: Native fixture unavailable')
  const program = app
  const sessions = storage
  return {
    observe(callback: (event: SessionEvent) => void) { observers.add(callback) },
    async send(id: SessionId, expectedFailure?: string) {
      const turn = program.executeTurn({ id, resume: false, message: createUserMessage({
        content: [{ type: 'text', text: 'recover through the provider boundary' }], source: { kind: 'user' },
      }) }, new AbortController().signal)
      if (expectedFailure === undefined) await turn
      else await expect(turn).rejects.toMatchObject({ failure: { code: expectedFailure } })
      const reader = await sessions.open(id, 'read')
      try { return (await reader.read()).events } finally { await reader.close() }
    },
  }
}

function finalAssistantText(events: readonly SessionEvent[]): string | undefined {
  const message = events.findLast(event => event.type === 'assistant/message')
  return message?.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

async function unusedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return port
}

describe('bounded retry through the real DeepSeek HTTP/SSE adapter', () => {
  it('recovers from a true refused connection after the endpoint starts during backoff', async () => {
    const port = await unusedPort()
    const fixture = await harness(`http://127.0.0.1:${port}`, { initialDelayMs: 100 })
    const id = SessionId('wire-refused')
    let recoveryServer: Promise<MockLlmServer> | undefined
    fixture.observe((event) => {
      if (event.type !== 'llm/retry' || event.data.retry !== 1) return
      recoveryServer = start(['success'], { port, apiKey: 'mock-key', successText: 'connected after retry' })
    })

    const events = await fixture.send(id)
    const server = await recoveryServer

    expect(server).toBeDefined()
    expect(server?.requests).toHaveLength(1)
    expect(events.filter(event => event.type === 'step/start')
      .map(event => [event.data.turn, event.data.step]))
      .toEqual([[1, 1]])
    expect(events.filter(event => event.type === 'llm/retry').map(event => event.data.failure.code))
      .toEqual(['TRANSPORT'])
    expect(finalAssistantText(events)).toBe('connected after retry')
  })

  it.each(['stream_disconnect', 'partial_disconnect'] as const)(
    'retries %s without committing failed chunks', async (behavior) => {
      const server = await start([behavior, 'success'], {
        apiKey: 'mock-key',
        partialText: 'discard me',
        chunkSize: 100,
        disconnectDelayMs: 20,
        successText: 'recovered response',
      })
      const fixture = await harness(server.baseURL)
      const id = SessionId(`wire-${behavior}`)

      const events = await fixture.send(id)

      expect(server.requests).toHaveLength(2)
      expect(server.requests[0]?.body).toEqual(server.requests[1]?.body)
      const retryEvent = events.find(event => event.type === 'llm/retry')
      const failedAttempts = events.filter((event): event is SessionEvent<'assistant/attempt'> =>
        event.type === 'assistant/attempt'
      && retryEvent !== undefined
      && event.seq < retryEvent.seq,
      )
      const discarded = failedAttempts.flatMap(event => expandAssistantStream(event.data.stream))
      if (behavior === 'partial_disconnect') {
        expect(JSON.stringify(discarded)).toContain('discard me')
      } else {
        expect(discarded).toEqual([])
      }
      expect(JSON.stringify(server.requests[1]?.body)).not.toContain('discard me')
      expect(events.filter(event => event.type === 'assistant/message')
        .map(event => [event.data.turn, event.data.step]))
        .toEqual([[1, 1]])
      expect(events.filter(event => event.type === 'llm/retry').map(event => event.data.failure.code))
        .toEqual(['TRANSPORT'])
      expect(finalAssistantText(events)).toBe('recovered response')
    })

  it('retries a wire-valid content-less completion without committing an empty message', async () => {
    const server = await start(['empty', 'success'], {
      apiKey: 'mock-key',
      successText: 'recovered from empty',
    })
    const fixture = await harness(server.baseURL)
    const id = SessionId('wire-empty')

    const events = await fixture.send(id)

    expect(server.requests).toHaveLength(2)
    expect(server.requests[0]?.body).toEqual(server.requests[1]?.body)
    expect(events.filter(event => event.type === 'llm/retry').map(event => event.data.failure.code))
      .toEqual(['EMPTY_RESPONSE'])
    expect(events.filter(event => event.type === 'assistant/message')
      .map(event => [event.data.turn, event.data.step]))
      .toEqual([[1, 1]])
    expect(events.at(-1)).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
    expect(finalAssistantText(events)).toBe('recovered from empty')
  })

  it('exposes a clean partial EOF as non-default-retryable STREAM_CLOSED', async () => {
    const server = await start(['partial_eof', 'success'], {
      apiKey: 'mock-key',
      partialText: 'discarded clean eof',
      chunkSize: 100,
    })
    const fixture = await harness(server.baseURL)
    const id = SessionId('wire-partial-eof')

    const events = await fixture.send(id, 'STREAM_CLOSED')

    expect(server.requests).toHaveLength(1)
    const attempt = events.find(event => event.type === 'assistant/attempt' && event.data.turn === 1)
    expect(JSON.stringify(attempt?.type === 'assistant/attempt' ? expandAssistantStream(attempt.data.stream) : [])).toContain('discarded clean eof')
    expect(events.some(event => event.type === 'assistant/message')).toBe(false)
    expect(events.some(event => event.type === 'llm/retry')).toBe(false)
    expect(events.at(-1)).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'error', error: { message: 'SSE stream ended without [DONE]', code: 'STREAM_CLOSED' } } },
    })
  })

  it('turns a stalled body into TIMEOUT and succeeds on the next request', async () => {
    const server = await start(['stall', 'success'], {
      apiKey: 'mock-key',
      successText: 'recovered after timeout',
    })
    // This crosses the real HTTP idle timer, so leave scheduler slack between
    // the stalled attempt and the mock server's immediate successful response.
    const fixture = await harness(server.baseURL, { streamIdleTimeoutMs: 1_000 })
    const id = SessionId('wire-stall')

    const events = await fixture.send(id)

    expect(server.requests.map(record => record.behavior)).toEqual(['stall', 'success'])
    expect(events.filter(event => event.type === 'llm/retry').map(event => event.data.failure.code))
      .toEqual(['TIMEOUT'])
    expect(finalAssistantText(events)).toBe('recovered after timeout')
  }, 10_000)

  it('stops after the configured transport retry budget is exhausted', async () => {
    const server = await start(['connection_reset', 'connection_reset', 'connection_reset'], {
      apiKey: 'mock-key',
    })
    const fixture = await harness(server.baseURL)
    const id = SessionId('wire-exhausted')

    const events = await fixture.send(id, 'TRANSPORT')

    expect(server.requests).toHaveLength(3)
    expect(events.filter(event => event.type === 'step/start')).toHaveLength(1)
    expect(events.filter(event => event.type === 'llm/retry')).toHaveLength(2)
    const end = events.at(-1)
    expect(end).toMatchObject({
      type: 'turn/end',
      data: { reason: { kind: 'error', error: { code: 'TRANSPORT' } } },
    })
    if (end?.type === 'turn/end' && end.data.reason.kind === 'error') {
      expect(end.data.reason.error.message).toContain('DeepSeek API request to')
    }
  })
})
