import { describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { credentialKey, type CredentialKey } from '@redspark/rsh-credentials/native'
import type { CredentialRecord, NativeCredentials } from '@redspark/rsh-credentials/native'
import { createLaunchEnvironmentSnapshot } from '@redspark/rsh-launch-environment/native'
import { NativeSettings, type NativeSettingsSection } from '../../../settings/settings/src/native.ts'
import type { NativeModel } from '@redspark/rsh-native-model-execution'
import type { NativeModelDirectory } from '@redspark/rsh-native-model-execution/model-directory'
import type { NativeModelSettings } from '../src/model-settings.ts'
import type { NativeAccounts } from '../src/accounts.ts'
import { plugin as piAi } from '../src/native.ts'
import type { DeepSeekAccount } from '../../../credentials/deepseek-account/src/native.ts'
import { plugin as deepseekAccount } from '../../../credentials/deepseek-account/src/native.ts'

const CODEX_KEY = credentialKey('llm-pi-ai', 'openai-codex')
const DEEPSEEK_KEY = credentialKey('deepseek-account', 'default')
const CUSTOM_DEEPSEEK_ORIGIN = 'https://gateway.deepseek.example'
const CUSTOM_DEEPSEEK_BASE_URL = `${CUSTOM_DEEPSEEK_ORIGIN}/anthropic`
const codexGrantPayload = () => ({
  type: 'oauth', access: 'fixture-codex-access', refresh: 'fixture-codex-refresh', expires: Date.now() + 3_600_000,
  siwc: 'chatgpt-plan', clientId: 'fixture-client', issuer: 'https://auth.openai.com',
  subject: 'fixture-subject', idToken: 'fixture-id-token', extAgentHostId: 'fixture-agent',
  scopes: ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'],
})
const cases = [
  { provider: 'openai-codex', key: CODEX_KEY, account: false, profile: 'default', inferenceOrigin: undefined, baseURL: undefined },
  { provider: 'deepseek-account', key: DEEPSEEK_KEY, account: true, profile: 'default', inferenceOrigin: undefined, baseURL: undefined },
  {
    provider: 'deepseek-account', key: DEEPSEEK_KEY, account: true, profile: 'custom origin',
    inferenceOrigin: CUSTOM_DEEPSEEK_ORIGIN, baseURL: CUSTOM_DEEPSEEK_BASE_URL,
  },
] as const

it.each([
  { name: 'gateway only', official: false, primaryOfficial: false, configured: true, status: 'unsupported' },
  { name: 'official route without key', official: true, primaryOfficial: false, configured: false, status: 'signed-out' },
  { name: 'official route beside a gateway', official: true, primaryOfficial: false, configured: true, status: 'ready' },
  { name: 'another official route without a key', official: true, primaryOfficial: true, configured: true, status: 'ready' },
])('reads API balances with $name', async ({ official, primaryOfficial, configured, status }) => {
  const resolve = vi.fn(async (ref: string) => ref === 'DEEPSEEK_OFFICIAL_KEY' && configured
    ? { value: 'fixture-DEEPSEEK_OFFICIAL_KEY', source: 'store' as const } : undefined)
  const credentials = {
    resolve, describeRecord: async () => ({ configured: false, writable: false }),
    onRecordUpdated: () => async () => {},
  } as unknown as NativeCredentials
  let accounts: NativeAccounts | undefined
  const services: NativePlugin = {
    apiVersion: 1, name: 'balance-fixture', targets: ['host'], requires: [],
    provides: ['credentials', 'launchEnvironment'],
    resolve: () => (context) => {
      context.provide('credentials', credentials)
      context.provide('launchEnvironment', createLaunchEnvironmentSnapshot([]))
    },
  }
  const observer: NativePlugin = {
    apiVersion: 1, name: 'balance-observer', targets: ['host'], requires: ['accounts'], provides: [],
    resolve: () => (context) => { accounts = context.require('accounts') },
  }
  const scope = new NativeScope()
  const host = new NativeHost(resolveInstallation([
    { plugin: services, scope, config: undefined },
    { plugin: piAi, scope, config: { providers: {
      deepseek: primaryOfficial ? { apiKeyEnv: 'DEEPSEEK_PRIMARY_KEY' }
        : { apiKeyEnv: 'GATEWAY_KEY', baseURL: CUSTOM_DEEPSEEK_BASE_URL },
      ...official ? { 'deepseek-official': {
        apiKeyEnv: 'DEEPSEEK_OFFICIAL_KEY', baseURL: 'https://api.deepseek.com/v1',
        api: 'openai-completions', models: [{ id: 'deepseek-flash' }],
      } } : {},
    } } },
    { plugin: observer, scope, config: undefined },
  ], 'host'))
  const fetch = vi.fn(async () => Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '1.20' }] }))
  vi.stubGlobal('fetch', fetch)
  try {
    await host.start()
    expect(await accounts?.deepseekApiBalance?.()).toMatchObject({ status })
    expect(resolve.mock.calls).toEqual([
      ...primaryOfficial ? [['DEEPSEEK_PRIMARY_KEY']] : [], ...official ? [['DEEPSEEK_OFFICIAL_KEY']] : [],
    ])
    if (status === 'ready') expect(fetch).toHaveBeenCalledExactlyOnceWith('https://api.deepseek.com/user/balance', expect.objectContaining({
      headers: { Authorization: 'Bearer fixture-DEEPSEEK_OFFICIAL_KEY' }, redirect: 'error',
    }))
    else expect(fetch).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    await host.stop()
  }
})

describe('native account model routes', () => {
  it.each(cases)('keeps $provider routes current across startup and credential updates ($profile)', async ({
    provider, key, account, inferenceOrigin, baseURL,
  }) => {
    const records = new Map<CredentialKey, CredentialRecord>()
    const metadata = new Map<CredentialKey, unknown>()
    type RecordListener = (key: CredentialKey) => void | Promise<void>
    const recordListeners = new Set<RecordListener>()
    const pendingRecordCallbacks = new Map<RecordListener, Set<Promise<void>>>()
    const recordCallbackFailures: unknown[] = []
    const publishRecordUpdated = (key: CredentialKey): void => {
      for (const listener of [...recordListeners]) {
        try {
          const result = listener(key)
          if (result === undefined) continue
          const pending = Promise.resolve(result).then(undefined, (error: unknown) => { recordCallbackFailures.push(error) })
          const callbacks = pendingRecordCallbacks.get(listener)
          if (callbacks === undefined) throw new Error('missing native credential listener owner')
          callbacks.add(pending)
          void pending.then(() => { callbacks.delete(pending) })
        } catch (error) {
          recordCallbackFailures.push(error)
        }
      }
    }
    const flushRecordCallbacks = async (): Promise<void> => {
      await Promise.all([...pendingRecordCallbacks.values()].flatMap(callbacks => [...callbacks]))
      if (recordCallbackFailures.length > 0) throw recordCallbackFailures[0]
    }
    let apiKeyConfigured = false
    let apiKeyRecordConfigured = false
    let releaseAccountSnapshot!: () => void
    let enterAccountSnapshot!: () => void
    const accountSnapshotEntered = new Promise<void>((resolve) => { enterAccountSnapshot = resolve })
    const accountSnapshotGate = new Promise<void>((resolve) => { releaseAccountSnapshot = resolve })
    const waitForInitialAccountSnapshot = account && inferenceOrigin === undefined
    let holdInitialAccountSnapshot = waitForInitialAccountSnapshot
    let model: NativeModel | undefined
    let directory: NativeModelDirectory | undefined
    let modelSettings: NativeModelSettings | undefined
    let accountService: DeepSeekAccount | undefined
    let settingsDocument: NativeSettingsSection = {}
    const settings = new NativeSettings({
      load: async () => settingsDocument,
      persist: async (update) => { settingsDocument = update(settingsDocument); return settingsDocument },
    })
    await settings.start()
    const credentials: NativeCredentials = {
      async resolve(ref: string) {
        return apiKeyConfigured && ref === 'OPENAI_API_KEY'
          ? { value: 'fixture-api-key', source: 'store' }
          : undefined
      },
      async describe() { return { configured: false, writable: false } },
      async set() {},
      async unset() {},
      async readRecord(recordKey: CredentialKey) {
        const record = records.get(recordKey)
        if (holdInitialAccountSnapshot && recordKey === DEEPSEEK_KEY) {
          holdInitialAccountSnapshot = false
          enterAccountSnapshot()
          await accountSnapshotGate
        }
        return record
      },
      async readMetadata(key: CredentialKey) {
        return metadata.get(key)
      },
      async modifyMetadata(key: CredentialKey, mutate, options) {
        options?.signal?.throwIfAborted()
        const next = await mutate(metadata.get(key))
        if (next !== undefined) metadata.set(key, next)
        return metadata.get(key)
      },
      async migrateRecordToMetadata(key: CredentialKey, migrate, options) {
        options?.signal?.throwIfAborted()
        const result = await migrate(metadata.get(key), records.get(key), (recordKey) => {
          const record = records.get(recordKey)
          return record === undefined ? undefined : structuredClone(record)
        })
        if (result.value !== undefined) metadata.set(key, result.value)
        if (result.retireRecord && records.delete(key)) publishRecordUpdated(key)
        return result.value
      },
      async describeRecord(recordKey: CredentialKey) {
        const record = records.get(recordKey)
        return record === undefined
          ? { configured: false, writable: true }
          : { configured: true, kind: record.kind, writable: true }
      },
      async listRecords() {
        return apiKeyRecordConfigured
          ? [{ key: credentialKey('llm-pi-ai', 'openai'), kind: 'api-key' as const }]
          : []
      },
      onRecordUpdated(listener) {
        recordListeners.add(listener)
        const callbacks = new Set<Promise<void>>()
        pendingRecordCallbacks.set(listener, callbacks)
        return async () => {
          recordListeners.delete(listener)
          await Promise.all(callbacks)
        }
      },
      async modifyRecord(recordKey, mutate) {
        const current = records.get(recordKey)
        const next = await mutate(current)
        if (next !== undefined) {
          records.set(recordKey, next)
          publishRecordUpdated(recordKey)
        }
        return next ?? current
      },
      async deleteRecord(recordKey) {
        if (records.delete(recordKey)) publishRecordUpdated(recordKey)
      },
    }
    const services: NativePlugin = {
      apiVersion: 1, name: 'native-route-fixtures', targets: ['host'], requires: [],
      provides: ['credentials', 'launchEnvironment', 'settings'],
      resolve: () => (context) => {
        context.provide('credentials', credentials)
        context.provide('launchEnvironment', createLaunchEnvironmentSnapshot([]))
        context.provide('settings', settings)
      },
    }
    const observer: NativePlugin = {
      apiVersion: 1, name: 'native-route-observer', targets: ['host'],
      requires: ['model', 'modelDirectory', 'modelSettings'], optional: ['deepseekAccount'], provides: [],
      resolve: () => (context) => {
        model = context.require('model')
        directory = context.require('modelDirectory')
        modelSettings = context.require('modelSettings')
        accountService = context.optional('deepseekAccount')
      },
    }
    const serviceScope = new NativeScope()
    const scope = new NativeScope(serviceScope)
    const host = new NativeHost(resolveInstallation([
      { plugin: services, scope: serviceScope, config: undefined },
      ...(account ? [{ plugin: deepseekAccount, scope, config: inferenceOrigin === undefined ? undefined : { inferenceOrigin } }] : []),
      {
        plugin: piAi, scope,
        config: {
          providers: {
            openai: {}, deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' },
            ...(baseURL === undefined ? {} : {
              'deepseek-account': {
                api: 'anthropic-messages', baseURL, models: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }],
              },
            }),
          },
        },
      },
      { plugin: observer, scope, config: undefined },
    ], 'host'))
    const publishAccountGrants = async () => {
      await credentials.modifyRecord(CODEX_KEY, async () => ({ kind: 'grant', payload: codexGrantPayload() }))
      await credentials.modifyRecord(DEEPSEEK_KEY, async () => ({
        kind: 'grant', payload: { version: 1, token: 'fixture-account-value', issuer: 'https://platform.deepseek.com' },
      }))
      await flushRecordCallbacks()
    }

    let starting: Promise<void> | undefined
    try {
      starting = host.start()
      if (waitForInitialAccountSnapshot) {
        await Promise.race([
          accountSnapshotEntered,
          starting.then(() => { throw new Error('Host startup completed before the account snapshot barrier') }),
        ])
        await publishAccountGrants()
        await settings.mutate('llm-pi-ai', [
          { op: 'set', path: ['providers', 'openai', 'displayName'], value: 'Startup settings update' },
        ], 0)
        releaseAccountSnapshot()
      }
      await starting
      if (account && !waitForInitialAccountSnapshot) await publishAccountGrants()
      if (account) {
        expect(directory?.providers().map(row => row.id)).toContain('openai-codex')
        if (waitForInitialAccountSnapshot) {
          expect(modelSettings?.configurableProviders().find(row => row.provider === 'openai')?.displayName)
            .toBe('Startup settings update')
        }
      } else {
        expect(directory?.providers().map(row => row.id)).not.toContain(provider)
        await credentials.modifyRecord(key, async () => ({ kind: 'grant', payload: codexGrantPayload() }))
        await flushRecordCallbacks()
      }
      expect(directory?.providers().map(row => row.id)).toContain(provider)
      expect(modelSettings?.configurableProviders().map(row => row.provider)).toContain(provider)
      if (account) {
        const acceptedBaseURL = baseURL ?? 'https://api.deepseek.com/anthropic'
        expect(await accountService?.resolveToken(acceptedBaseURL)).toBe('fixture-account-value')
        if (inferenceOrigin !== undefined) {
          expect(await accountService?.resolveToken('https://api.deepseek.com/anthropic')).toBeUndefined()
        }
        expect(await accountService?.resolveToken('https://attacker.example/anthropic')).toBeUndefined()
        const requestHeaders: Headers[] = []
        let recordingInference = false
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          if (url === 'https://api.openai.com/v1/models') {
            return new Response(JSON.stringify({ models: [
              { slug: 'fixture-codex-model', display_name: 'Fixture Codex model', visibility: 'list' },
            ] }), { headers: { 'content-type': 'application/json' } })
          }
          if (recordingInference) requestHeaders.push(new Headers(init?.headers))
          return recordingInference
            ? new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } })
            : new Response(JSON.stringify({ data: [] }), { headers: { 'content-type': 'application/json' } })
        }))
        try {
          const catalog = await directory?.catalog({ provider, model: 'deepseek-flash' }, new AbortController().signal)
          expect(catalog?.groups.find(group => group.id === provider)?.models.map(model => model.id)).toEqual([
            'deepseek-flash', 'deepseek-v4-pro',
          ])
          if (model === undefined) throw new Error('native model fixture missing')
          recordingInference = true
          for await (const _chunk of model.stream({ provider, model: 'deepseek-flash', messages: [] })) { /* drain */ }
          recordingInference = false
          expect(requestHeaders).toHaveLength(1)
          expect(requestHeaders[0]?.has('x-dsh-auth-token')).toBe(true)
          expect(requestHeaders[0]?.has('authorization')).toBe(true)
          expect(await modelSettings?.firstAvailableAccountModel(new AbortController().signal))
            .toEqual({ provider, model: 'deepseek-flash' })
          if (baseURL !== undefined) {
            const updateDeepSeekBaseURL = async (nextBaseURL: string) => {
              const revision = settings.describe().find(row => row.namespace === 'llm-pi-ai')?.revision
              if (revision === undefined) throw new Error('native settings fixture missing llm-pi-ai revision')
              await settings.mutate('llm-pi-ai', [
                { op: 'set', path: ['providers', 'deepseek-account', 'baseURL'], value: nextBaseURL },
              ], revision)
            }
            await updateDeepSeekBaseURL('https://attacker.example/anthropic')
            expect(await modelSettings?.firstAvailableAccountModel(new AbortController().signal))
              .toEqual({ provider: 'openai-codex', model: 'fixture-codex-model' })
            await updateDeepSeekBaseURL(baseURL)
            expect(await modelSettings?.firstAvailableAccountModel(new AbortController().signal))
              .toEqual({ provider, model: 'deepseek-flash' })
          }
          apiKeyConfigured = true
          expect(await modelSettings?.firstAvailableAccountModel(new AbortController().signal)).toBeUndefined()
          apiKeyConfigured = false
          apiKeyRecordConfigured = true
          expect(await modelSettings?.firstAvailableAccountModel(new AbortController().signal)).toBeUndefined()
          apiKeyRecordConfigured = false
          await credentials.deleteRecord(key)
          await flushRecordCallbacks()
          if (baseURL === undefined) expect(directory?.providers().map(row => row.id)).not.toContain(provider)
          else expect(directory?.providers().map(row => row.id)).toContain(provider)
          expect(await modelSettings?.firstAvailableAccountModel(new AbortController().signal))
            .toEqual({ provider: 'openai-codex', model: 'fixture-codex-model' })
          await credentials.modifyRecord(key, async () => ({
            kind: 'grant', payload: { version: 1, token: 'fixture-account-value', issuer: 'https://platform.deepseek.com' },
          }))
          await flushRecordCallbacks()
          expect(directory?.providers().map(row => row.id)).toContain(provider)
        } finally {
          vi.unstubAllGlobals()
        }
      } else {
        if (modelSettings === undefined) throw new Error('native model settings fixture missing')
        const fetch = vi.fn(async () => new Response('{}', { status: 503 }))
        vi.stubGlobal('fetch', fetch)
        try {
          await expect(modelSettings.firstAvailableAccountModel(new AbortController().signal))
            .rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })
        } finally {
          vi.unstubAllGlobals()
        }
        expect(fetch).toHaveBeenCalledOnce()
      }
    } finally {
      releaseAccountSnapshot()
      await starting?.catch(() => undefined)
      await host.stop()
      await settings.dispose()
    }
  })
})
