import { expect, it, vi } from 'vitest'
import { credentialKey, type NativeCredentials } from '@redspark/rsh-credentials/native'
import {
  NativeAuthorizationProvider, type AuthorizationFrame, type NativeAuthorization,
} from '@redspark/rsh-authorization/native'
import { NativeHost, NativeScope, RuntimeEvents, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import type { ConnectionRpcHandler, HostConnectionHandle } from '@redspark/rsh-client-connection/native-host'
import type { NativeAccounts } from '@redspark/rsh-llm-pi-ai/native'
import { plugin as agents } from '@redspark/rsh-native-agent/native'
import { plugin as execution } from '@redspark/rsh-native-session-execution/native'
import { plugin as workspaceRegistry } from '@redspark/rsh-workspace/native'
import { plugin as storageHub } from '@redspark/rsh-storage/native'
import { plugin as storageJson } from '@redspark/rsh-storage-json/native'
import { plugin as storageDomain } from '@redspark/rsh-storage-domain/native'
import { plugin as modelExecution } from '@redspark/rsh-native-model-execution/native'
import { plugin as storage } from '@redspark/rsh-session-persistence-jsonl/native'
import { NativeSettings } from '@redspark/rsh-settings/native'
import type { NativeModelSettings } from '@redspark/rsh-llm-pi-ai/native'
import { plugin as sandboxPolicy } from '../../../../../Modules/Official/sandbox/native-sandbox-policy/src/native.ts'
import { plugin as sandboxedFilesystem } from '../../../../../Modules/Official/fs/fs-sandbox/src/native.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NativeWebAccounts, NativeWebAuthorization } from '../src/authorization.ts'
import { plugin } from '../src/native.ts'
import { createNativeSessionClient } from '@redspark/rsh-client-native-session/native'

function fakeFrameHost(
  attemptId: string,
  frames: (signal?: AbortSignal) => AsyncIterable<AuthorizationFrame>,
  heartbeatMs = 25,
): { readonly host: NativeWebAuthorization; readonly key: ReturnType<typeof credentialKey> } {
  const key = credentialKey('llm-pi-ai', 'openai-codex')
  const attempt = {
    id: attemptId,
    key,
    method: 'oauth',
    frames,
    answer() {},
    decline() {},
    async cancel() {},
    outcome: Promise.resolve({ status: 'cancelled' as const }),
  }
  const authorization = {
    list: () => [],
    describe: () => undefined,
    begin: () => attempt,
    current: (candidate: typeof key) => candidate === key ? attempt : undefined,
    cancel: async () => {},
    registerFlow: () => async () => {},
  } as unknown as NativeAuthorization
  const credentials = {
    describeRecord: vi.fn(async () => ({ configured: false, writable: true })),
  } as unknown as NativeCredentials
  return { host: new NativeWebAuthorization({ authorization, credentials }, [key], new AbortController().signal, heartbeatMs), key }
}

it('filters account listings to configured keys', async () => {
  const key = credentialKey('llm-pi-ai', 'openai-codex')
  const otherKey = credentialKey('llm-pi-ai', 'anthropic')
  const visible = {
    key, provider: 'openai-codex' as const, status: 'ready' as const,
    identity: { email: null, name: null, avatarUrl: null }, plan: null,
  }
  const hidden = { ...visible, key: otherKey }
  const accounts = { list: vi.fn(async () => [visible, hidden]) } as unknown as NativeAccounts
  const host = new NativeWebAccounts(accounts, [key])
  const emptyHost = new NativeWebAccounts(accounts, [])

  expect(await host.handle('accounts/list', {})).toEqual({ ok: true, value: [visible] })
  expect(await emptyHost.handle('accounts/list', {})).toEqual({ ok: true, value: [] })
})

it('exposes official API wallets through the allowlisted DeepSeek account route', async () => {
  const key = credentialKey('deepseek-account', 'default')
  const balance = { status: 'ready' as const, wallets: [{ currency: 'CNY', balance: '3.00' }], bonusWallets: [] }
  const deepseekApiBalance = vi.fn(async () => balance)
  const accounts = { deepseekApiBalance } as unknown as NativeAccounts
  const host = new NativeWebAccounts(accounts, [key])
  const endpoint = 'accounts/deepseek-api-balance'
  const signal = new AbortController().signal
  await expect(new NativeWebAccounts(accounts, []).handle(endpoint, {}, signal)).resolves.toMatchObject({ ok: false })
  await expect(host.handle(endpoint, { key }, signal)).resolves.toMatchObject({ ok: false })
  expect(deepseekApiBalance).not.toHaveBeenCalled()
  await expect(new NativeWebAccounts(undefined, [key]).handle(endpoint, {}, signal)).resolves.toEqual({
    ok: true, value: { status: 'unsupported' },
  })
  await expect(host.handle(endpoint, {}, signal)).resolves.toEqual({ ok: true, value: balance })
  expect(deepseekApiBalance).toHaveBeenCalledExactlyOnceWith(signal)
})

it('allows only configured keys and keeps a disconnected authorization attempt running', async () => {
  const key = credentialKey('llm-pi-ai', 'openai-codex')
  const otherKey = credentialKey('llm-pi-ai', 'anthropic')
  const credentials = { describeRecord: vi.fn(async () => ({ configured: false, writable: true })) } as unknown as NativeCredentials
  const authorization = new NativeAuthorizationProvider(new NativeScope(), credentials, { events: new RuntimeEvents() })
  authorization.registerFlow({
    key, label: 'Codex', methods: [{ id: 'oauth', label: 'OAuth' }],
    async run(session) { await session.prompt({ kind: 'text', message: 'Enter code' }) },
  })
  authorization.registerFlow({
    key: otherKey, label: 'Other', methods: [{ id: 'oauth', label: 'OAuth' }],
    async run() {},
  })
  const host = new NativeWebAuthorization({ authorization, credentials }, [key], new AbortController().signal, 25)

  try {
    const begin = await host.handle('authorization/begin', { key, method: 'oauth' })
    expect(begin.ok).toBe(true)
    if (!begin.ok) throw new Error(begin.error.message)
    const { attemptId } = begin.value as { attemptId: string }
    const list = await host.handle('authorization/list', {})
    expect(list.ok).toBe(true)
    if (!list.ok) throw new Error(list.error.message)
    expect(list.value).toEqual([{
      key, label: 'Codex', methods: [{ id: 'oauth', label: 'OAuth' }], configured: false, writable: true, attemptId,
    }])
    expect(await host.handle('authorization/begin', { key: otherKey })).toMatchObject({ ok: false, error: { code: 'native/authorization' } })
    expect(await host.handle('authorization/answer', { key, attemptId: 'wrong', promptId: 'prompt', value: 'x' }))
      .toMatchObject({ ok: false, error: { code: 'native/authorization' } })

    const wrongAttempt = await host.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, attemptId: 'wrong' }),
    }))
    expect(wrongAttempt.status).toBe(409)

    const controller = new AbortController()
    const response = await host.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, attemptId }), signal: controller.signal,
    }))
    expect(response.headers.get('x-rsh-authorization-heartbeat-ms')).toBe('25')
    const reader = response.body?.getReader()
    expect(reader).toBeDefined()
    expect((await reader?.read())?.done).toBe(false)
    controller.abort()
    expect((await reader?.read())?.done).toBe(true)
    expect(authorization.current(key)?.id).toBe(attemptId)

    const cancel = await host.handle('authorization/cancel', { key, attemptId })
    expect(cancel.ok && cancel.value).toEqual({ cancelled: true })
    expect(authorization.current(key)).toBeUndefined()
  } finally { await authorization.dispose() }
})

it('emits comment heartbeats while idle, delivers frames, and keeps credentials out of the stream', async () => {
  vi.useFakeTimers()
  const key = credentialKey('llm-pi-ai', 'openai-codex')
  let configured = false
  const credentials = {
    describeRecord: vi.fn(async () => ({ configured, writable: true })),
  } as unknown as NativeCredentials
  const authorization = new NativeAuthorizationProvider(new NativeScope(), credentials, { events: new RuntimeEvents() })
  const gate = Promise.withResolvers<undefined>()
  authorization.registerFlow({
    key, label: 'Codex', methods: [{ id: 'oauth', label: 'OAuth' }],
    async run(session) {
      await gate.promise
      await session.prompt({ kind: 'secret', message: 'Enter code' })
      configured = true
      authorization.recordUpdated(key)
      session.notify({ message: 'Synthetic flow finished' })
    },
  })
  const host = new NativeWebAuthorization({ authorization, credentials }, [key], new AbortController().signal, 25)
  try {
    const begin = await host.handle('authorization/begin', { key, method: 'oauth' })
    if (!begin.ok) throw new Error(begin.error.message)
    const { attemptId } = begin.value as { attemptId: string }
    const response = await host.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, attemptId }),
    }))
    expect(response.headers.get('x-rsh-authorization-heartbeat-ms')).toBe('25')
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()

    const firstHeartbeat = reader.read()
    await vi.advanceTimersByTimeAsync(25)
    expect(decoder.decode((await firstHeartbeat).value)).toBe(': heartbeat\n\n')
    const secondHeartbeat = reader.read()
    await vi.advanceTimersByTimeAsync(25)
    expect(decoder.decode((await secondHeartbeat).value)).toBe(': heartbeat\n\n')

    gate.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    const promptFrame = await reader.read()
    const promptLine = decoder.decode(promptFrame.value)
    expect(promptLine).toContain('"type":"prompt"')
    const promptId = (JSON.parse(promptLine.slice('data: '.length, -2)) as { promptId: string }).promptId
    await expect(host.handle('authorization/answer', {
      key, attemptId, promptId, value: 'synthetic-secret-answer',
    })).resolves.toMatchObject({ ok: true })

    let serialized = promptLine
    for (;;) {
      await vi.advanceTimersByTimeAsync(0)
      const next = await reader.read()
      if (next.done) break
      serialized += decoder.decode(next.value)
    }
    expect(serialized).toContain('"type":"settled","settlement":"authorized"')
    expect(serialized).toContain('Synthetic flow finished')
    expect(serialized).not.toContain('synthetic-secret-answer')
    expect(serialized).not.toContain('synthetic-access')
    expect(vi.getTimerCount()).toBe(0)
    expect(authorization.current(key)).toBeUndefined()
  } finally {
    gate.resolve(undefined)
    await authorization.dispose()
    vi.useRealTimers()
  }
})

it('replays after a disconnected reader, preserves the attempt, and stops heartbeats on cancellation', async () => {
  vi.useFakeTimers()
  const key = credentialKey('llm-pi-ai', 'openai-codex')
  const credentials = { describeRecord: vi.fn(async () => ({ configured: false, writable: true })) } as unknown as NativeCredentials
  const authorization = new NativeAuthorizationProvider(new NativeScope(), credentials, { events: new RuntimeEvents() })
  const gate = Promise.withResolvers<undefined>()
  authorization.registerFlow({
    key, label: 'Codex', methods: [{ id: 'oauth', label: 'OAuth' }],
    async run(session) {
      await gate.promise
      await session.prompt({ kind: 'text', message: 'Enter code' })
    },
  })
  const host = new NativeWebAuthorization({ authorization, credentials }, [key], new AbortController().signal, 25)
  try {
    const begin = await host.handle('authorization/begin', { key, method: 'oauth' })
    if (!begin.ok) throw new Error(begin.error.message)
    const { attemptId } = begin.value as { attemptId: string }
    const openFrames = () => host.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, attemptId }),
    }))
    const decoder = new TextDecoder()
    const first = await openFrames()
    const firstReader = first.body!.getReader()
    const heartbeat = firstReader.read()
    await vi.advanceTimersByTimeAsync(25)
    expect(decoder.decode((await heartbeat).value)).toBe(': heartbeat\n\n')
    await firstReader.cancel()
    expect(vi.getTimerCount()).toBe(0)
    expect(authorization.current(key)?.id).toBe(attemptId)

    const reconnected = await openFrames()
    const reader = reconnected.body!.getReader()
    gate.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    const promptFrame = decoder.decode((await reader.read()).value)
    expect(promptFrame).toContain('"type":"prompt"')

    const cancel = await host.handle('authorization/cancel', { key, attemptId })
    expect(cancel).toMatchObject({ ok: true })
    let serialized = ''
    for (;;) {
      await vi.advanceTimersByTimeAsync(0)
      const next = await reader.read()
      if (next.done) break
      serialized += decoder.decode(next.value)
    }
    expect(serialized).toContain('"type":"settled","settlement":"cancelled"')
    expect(vi.getTimerCount()).toBe(0)
    expect(authorization.current(key)).toBeUndefined()
    expect((await openFrames()).status).toBe(409)
  } finally {
    gate.resolve(undefined)
    await authorization.dispose()
    vi.useRealTimers()
  }
})

it('keeps a real Host+Client authorization stream alive with declared heartbeats until cancellation', async () => {
  vi.useFakeTimers()
  const key = credentialKey('llm-pi-ai', 'openai-codex')
  const credentials = { describeRecord: vi.fn(async () => ({ configured: false, writable: true })) } as unknown as NativeCredentials
  const authorization = new NativeAuthorizationProvider(new NativeScope(), credentials, { events: new RuntimeEvents() })
  authorization.registerFlow({
    key, label: 'Codex', methods: [{ id: 'oauth', label: 'OAuth' }],
    async run(session) {
      await new Promise<void>((_resolve, reject) => {
        const cancel = (): void => { reject(new Error('synthetic cancellation')) }
        if (session.signal.aborted) {
          cancel()
          return
        }
        session.signal.addEventListener('abort', cancel, { once: true })
      })
    },
  })
  const host = new NativeWebAuthorization({ authorization, credentials }, [key], new AbortController().signal, 20)
  const rpc: ClientConnectionRpc = {
    call: (_channel, endpoint, payload) => host.handle(endpoint, payload),
    response: (_channel, endpoint, payload, signal) => {
      expect(endpoint).toBe('native-session/authorization')
      return host.frames(new Request('http://localhost/api/native-session/authorization', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      }))
    },
  }
  const client = createNativeSessionClient(rpc, { maxFollowBufferChars: 1000, authorizationIdleTimeoutMs: 100 })
  const abort = new AbortController()
  try {
    const { attemptId } = await client.authorizationBegin(key, 'oauth')
    const iterator = client.authorizationFrames(key, attemptId, abort.signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    let settled = false
    void next.then(() => { settled = true }, () => { settled = true })
    for (let step = 0; step < 15; step++) {
      await vi.advanceTimersByTimeAsync(20)
      expect(settled).toBe(false)
    }
    const cancel = client.authorizationCancel(key, attemptId)
    expect(await next).toEqual({
      done: false,
      value: { type: 'settled', settlement: 'cancelled' },
    })
    await cancel
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
    expect(authorization.current(key)).toBeUndefined()
  } finally {
    abort.abort()
    await client.close()
    await authorization.dispose()
    vi.useRealTimers()
  }
})

it('errors the response stream when the attempt frame iterator fails and clears its timer', async () => {
  vi.useFakeTimers()
  try {
    const { host, key } = fakeFrameHost('attempt-iterator-error', () => ({
      [Symbol.asyncIterator](): AsyncIterator<AuthorizationFrame> {
        return { next: () => Promise.reject(new Error('synthetic iterator failure')) }
      },
    }))
    const response = await host.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, attemptId: 'attempt-iterator-error' }),
    }))
    const reader = response.body!.getReader()
    await expect(reader.read()).rejects.toThrow('synthetic iterator failure')
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('closes the response stream when the attempt frame iterator ends without settlement', async () => {
  vi.useFakeTimers()
  try {
    const notice: AuthorizationFrame = { type: 'notice', notice: { message: 'Synthetic notice' } }
    const { host, key } = fakeFrameHost('attempt-iterator-done', async function* () {
      yield notice
    })
    const response = await host.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, attemptId: 'attempt-iterator-done' }),
    }))
    const reader = response.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe(`data: ${JSON.stringify(notice)}\n\n`)
    expect((await reader.read()).done).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('closes an aborted frame stream during a wait and clears its heartbeat timer', async () => {
  vi.useFakeTimers()
  try {
    const { host, key } = fakeFrameHost('attempt-abort-wait', async function* (signal) {
      await new Promise<void>((resolve) => {
        if (signal?.aborted === true) resolve()
        else signal?.addEventListener('abort', () => { resolve() }, { once: true })
      })
    }, 1000)
    const abort = new AbortController()
    const response = await host.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, attemptId: 'attempt-abort-wait' }),
      signal: abort.signal,
    }))
    const reader = response.body!.getReader()
    const pending = reader.read()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    abort.abort()
    expect(await pending).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('closes an already-aborted request stream and rejects a missing authorization provider', async () => {
  vi.useFakeTimers()
  try {
    const { host, key } = fakeFrameHost('attempt-pre-aborted', async function* () {
      await new Promise<void>(() => {})
    }, 1000)
    const response = await host.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, attemptId: 'attempt-pre-aborted' }),
      signal: AbortSignal.abort(),
    }))
    expect((await response.body!.getReader().read()).done).toBe(true)
    expect(vi.getTimerCount()).toBe(0)

    const unavailable = new NativeWebAuthorization(undefined, [key], new AbortController().signal, 25)
    const missing = await unavailable.frames(new Request('http://localhost/api/native-session/authorization', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, attemptId: 'missing' }),
    }))
    expect(missing.status).toBe(409)
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  { name: 'no default', defaultSelection: undefined, expected: { provider: 'openai-codex', model: 'fixture-account-model' } },
  { name: 'Program default', defaultSelection: { provider: 'program-provider', model: 'program-model' },
    expected: { provider: 'program-provider', model: 'program-model' } },
])('starts the controller without replacing a $name', async ({ defaultSelection, expected }) => {
  const cwd = await mkdtemp(join(tmpdir(), 'rsh-web-authorization-'))
  const scope = new NativeScope()
  let settingsDocument: Record<string, unknown> = defaultSelection === undefined ? {} : { 'agent-default-model': defaultSelection }
  const updatedNamespaces: string[] = []
  let nativeRpcHandler: ConnectionRpcHandler | undefined
  const hostConnection = {
    rpc: {
      handle: () => () => Promise.resolve(),
      intercept: (_channel: string, _matches: unknown, handler: ConnectionRpcHandler) => {
        nativeRpcHandler = handler
        return () => Promise.resolve()
      },
    },
    fetch: { register: () => () => Promise.resolve() },
  } as unknown as HostConnectionHandle
  const firstAvailableAccountModel = vi.fn(async () => ({ provider: 'openai-codex', model: 'fixture-account-model' }))
  const modelSettings = {
    firstAvailableAccountModel,
  } as unknown as NativeModelSettings
  const services: NativePlugin = {
    apiVersion: 1, name: 'authorization-fixture', targets: ['host'], requires: [],
    provides: ['model', 'hostConnection', 'credentials', 'authorization', 'settings', 'modelSettings'],
    resolve: () => async (context) => {
      context.provide('model', { async *stream() {} })
      context.provide('hostConnection', hostConnection)
      context.provide('credentials', {} as NativeCredentials)
      context.provide('authorization', new NativeAuthorizationProvider(scope, {} as NativeCredentials, { events: new RuntimeEvents() }))
      const settings = new NativeSettings({
        load: async () => settingsDocument,
        persist: async (update) => { settingsDocument = update(settingsDocument); return settingsDocument },
      }, (namespace) => { updatedNamespaces.push(namespace) })
      await settings.start()
      context.own(() => settings.dispose())
      context.provide('settings', settings)
      context.provide('modelSettings', modelSettings)
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: services, scope, config: undefined },
    { plugin: agents, scope, config: undefined },
    { plugin: execution, scope, config: undefined },
    { plugin: modelExecution, scope, config: undefined },
    { plugin: sandboxPolicy, scope, config: { mode: 'danger-full-access', workspaceRoot: cwd } },
    { plugin: sandboxedFilesystem, scope, config: { cwd } },
    { plugin: storage, scope, config: { root: join(cwd, 'sessions'), compression: 'none' } },
    { plugin: storageHub, scope, config: undefined },
    { plugin: storageJson, scope, config: { root: join(cwd, 'domains') } },
    { plugin: storageDomain, scope, config: { backend: 'json' } },
    { plugin: workspaceRegistry, scope, config: undefined },
    { plugin, scope, config: { cwd, provider: 'fixture', model: 'fixture', systemPrompt: 'Answer.', maxSteps: 1, builtinTools: false,
      maxPendingRequests: 1, maxHistoryEvents: 10, maxPromptChars: 10,
      maxFollowBufferBytes: 1000, maxFollowers: 1, maxPendingHumanRequests: 1,
      authorizationKeys: ['llm-pi-ai/openai-codex'] } },
  ], 'host'))
  try {
    await host.start()
    expect(host.diagnostics().find(entry => entry.name === plugin.name)?.state).toBe('ready')
    const describedSettings = await nativeRpcHandler!('settings/describe', {}, new AbortController().signal)
    expect(describedSettings).toMatchObject({ ok: true, value: { namespaces: expect.arrayContaining([
      expect.objectContaining({ namespace: 'ui-conversation', value: { busyEnter: 'queue' }, revision: 0 }),
    ]) as unknown } })
    const changedConversation = await nativeRpcHandler!('settings/mutate', {
      ns: 'ui-conversation', ops: [{ op: 'set', path: ['busyEnter'], value: 'steer' }], expectedRevision: 0,
    }, new AbortController().signal)
    expect(changedConversation).toMatchObject({ ok: true, value: {
      namespace: 'ui-conversation', value: { busyEnter: 'steer' }, revision: 1,
    } })
    expect(settingsDocument['ui-conversation']).toEqual({ busyEnter: 'steer' })
    expect(settingsDocument['agent-default-model']).toEqual(defaultSelection)
    await host.events.parallel(scope, 'authorization/settled', credentialKey('llm-pi-ai', 'openai-codex'), 'authorized',
      'fixture-settled-attempt' as import('@redspark/rsh-authorization/types').AuthorizationAttemptId)
    expect(settingsDocument['agent-default-model']).toEqual(expected)
    expect(firstAvailableAccountModel).toHaveBeenCalledTimes(defaultSelection === undefined ? 1 : 0)
    expect(updatedNamespaces.includes('agent-default-model')).toBe(defaultSelection === undefined)
  } finally {
    await host.stop()
    await rm(cwd, { recursive: true, force: true })
  }
})
