import { expect, it, vi } from 'vitest'
import { credentialKey, type NativeCredentials } from '@redspark/rsh-credentials/native'
import { NativeAuthorizationProvider } from '@redspark/rsh-authorization/native'
import { NativeHost, NativeScope, RuntimeEvents, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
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
  const host = new NativeWebAuthorization({ authorization, credentials }, [key], new AbortController().signal)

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
