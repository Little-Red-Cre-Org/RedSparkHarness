/** Native pi-ai Provider using the shared catalog, profiles, auth and HTTP adapter. */
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeModelSettings } from './model-settings.ts'
import type { LlmDiscoveredModel, LlmModelDiscoveryRequest } from '@redspark/rsh-llm/native'
import type {} from '@redspark/rsh-authorization/native'
import type {} from '@redspark/rsh-deepseek-account/native'
import { NativeAdapterModel } from '@redspark/rsh-native-model-execution/native'
import { NativeAdapterModelDirectory } from '@redspark/rsh-native-model-execution/adapter-directory'
import { credentialKey, credentialKeyId, credentialKeyScope } from '@redspark/rsh-credentials/native'
import z from '@redspark/schemastery'
import type {} from '@redspark/rsh-launch-environment/native'
import type {} from '@redspark/rsh-attachment/native'
import type {} from '@redspark/rsh-fs/native'
import type { NativeSettingsScope } from '@redspark/rsh-settings-definition/native'
import { assertUsableApiKey, LlmError, resolveImageAttachmentAccess } from '@redspark/rsh-llm/native'
import { PiAiAdapter } from './adapter.ts'
import { NativeAccountsProvider } from './accounts.ts'
import { CodexUsageStore } from './rate-limits.ts'
import { DEEPSEEK_API_ORIGIN } from './deepseek-api-balance.ts'
export type { AccountBalance, AccountKey, AccountSummary, AccountUsage, NativeAccounts, Quota, QuotaWindow } from './accounts.ts'
import { assertServiceable, Config, resolveProfiles } from './config.ts'
import type { PiAiProviderProfile } from './config.ts'
import { authContextFrom, credentialStoreFrom, siwcRegistrationStoreFrom } from './auth-core.ts'
import { createPiAiFlows } from './login-core.ts'
import { configurableProviderEntries } from './configurable-providers.ts'
import { discoverModels } from './discovery.ts'
import type { StoredModelDiscoveryProfile } from './discovery.ts'

const CODEX_ACCOUNT_KEY = credentialKey('llm-pi-ai', 'openai-codex')
const DEEPSEEK_ACCOUNT_KEY = credentialKey('deepseek-account', 'default')
const DEEPSEEK_ACCOUNT_ROUTE = 'deepseek-account'
const DEEPSEEK_ACCOUNT_BASE_URL = `${DEEPSEEK_API_ORIGIN}/anthropic`
const SETTINGS_NAMESPACE = 'llm-pi-ai'
const DEEPSEEK_ACCOUNT_PROFILE: PiAiProviderProfile = {
  displayName: 'DeepSeek Account',
  api: 'anthropic-messages',
  baseURL: DEEPSEEK_ACCOUNT_BASE_URL,
  models: [
    { id: 'deepseek-flash', name: 'DeepSeek-V41-Flash' },
    { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
  ],
}

const dictionaryFields = new Set([
  'providers', 'headers', 'modelOverrides', 'chatTemplateKwargs', 'chatTemplateArgs', 'reasoningEfforts',
])

function safeConfigPath(input: unknown, path: readonly (string | number | symbol)[] | undefined): (string | number)[] | undefined {
  if (path === undefined || path.length === 0) return undefined
  const safePath: (string | number)[] = []
  let value = input
  for (const [index, segment] of path.entries()) {
    if (typeof segment !== 'string' && typeof segment !== 'number') return undefined
    const parent = path[index - 1]
    let safeSegment = segment
    if (typeof segment === 'string' && typeof parent === 'string' && dictionaryFields.has(parent)
      && typeof safePath[index - 1] === 'string') {
      if (typeof value !== 'object' || value === null) return undefined
      safeSegment = Object.keys(value).indexOf(segment)
      if (safeSegment < 0) return undefined
    }
    safePath.push(safeSegment)
    value = typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)[String(segment)]
      : undefined
  }
  return safePath
}

/** Validate pi-ai configuration and attach a safe issue to schema failures without replacing them. */
function validateConfig(input: Parameters<typeof Config>[0]): Config {
  try {
    return Config(input)
  } catch (error) {
    if (!z.ValidationError.is(error)) throw error
    const path = safeConfigPath(input, error.options.path)
    if (path !== undefined) Object.assign(error, { issues: [{ path, rule: 'schema' }] })
    throw error
  }
}

function profilesWithAccountRoutes(
  providers: NonNullable<Config['providers']>, codex: boolean, deepseekAccount: boolean,
): ReturnType<typeof resolveProfiles> {
  const routes = { ...providers }
  if (codex) routes['openai-codex'] ??= {}
  if (deepseekAccount) routes[DEEPSEEK_ACCOUNT_ROUTE] ??= DEEPSEEK_ACCOUNT_PROFILE
  return resolveProfiles(routes, 'deferred')
}

function deepseekAccountDestination(profile: Pick<PiAiProviderProfile, 'baseURL'>): string {
  return profile.baseURL ?? DEEPSEEK_ACCOUNT_BASE_URL
}

export type { NativeModelSettings } from './model-settings.ts'

/** Publish the pi-ai adapter with the current native settings profiles. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-llm-pi-ai', targets: ['host'],
  requires: ['credentials', 'launchEnvironment'],
  optional: ['attachments', 'fs', 'settings', 'authorization', 'deepseekAccount'],
  provides: ['model', 'modelDirectory', 'modelSettings', 'accounts'],
  resolve(input) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new Error('llm-pi-ai: native configuration must be an object with providers')
    }
    for (const key of Object.keys(input)) {
      if (key !== 'providers') throw new Error(`llm-pi-ai: unknown native configuration field ${key}`)
    }
    const base = validateConfig(input)
    resolveProfiles(base.providers, 'deferred')
    return async (context) => {
      const credentials = context.require('credentials')
      const environment = context.require('launchEnvironment')
      const attachments = context.optional('attachments')
      const fs = context.optional('fs')
      const settings = context.optional('settings')
      const authorization = context.optional('authorization')
      const deepseekAccount = context.optional('deepseekAccount')
      const auth = {
        credentials: credentialStoreFrom(credentials),
        authContext: authContextFrom(credentials, environment),
        siwcRegistration: siwcRegistrationStoreFrom(credentials),
      }
      if (authorization !== undefined) {
        for (const flow of createPiAiFlows(auth)) context.effect(authorization.registerFlow(flow))
      }
      let accepted = base
      let providers: NonNullable<Config['providers']> = accepted.providers ?? {}
      let settingsSelection: NativeSettingsScope<Config> | undefined
      if (settings !== undefined) {
        const selection = settings.register<'llm-pi-ai', Config>('llm-pi-ai', { providers: base.providers ?? {} }, (value) => {
          const config = validateConfig(value)
          resolveProfiles(config.providers, 'deferred')
          return config
        }, assertServiceable, { schema: Config, applies: 'live' })
        accepted = selection.get()
        providers = accepted.providers ?? {}
        settingsSelection = selection
        context.own(() => { selection.dispose() })
      }
      let credentialSnapshotsDirty = false
      const credentialSnapshotsAreDirty = () => credentialSnapshotsDirty
      let credentialSnapshotsReady = false
      let codexAvailable = false
      let deepseekAccountAvailable = false
      context.effect(credentials.onRecordUpdated(async (key) => {
        if (!credentialSnapshotsReady) {
          if (key === CODEX_ACCOUNT_KEY || key === DEEPSEEK_ACCOUNT_KEY) credentialSnapshotsDirty = true
          return
        }
        if (credentialKeyScope(key) === 'llm-pi-ai') {
          if (key === CODEX_ACCOUNT_KEY) {
            const record = await credentials.describeRecord(CODEX_ACCOUNT_KEY)
            codexAvailable = record.configured && record.kind === 'grant'
            profiles = profilesWithAccountRoutes(providers, codexAvailable, deepseekAccountAvailable)
          }
          adapter.invalidate()
          await context.events.parallel(context.scope, 'llm/adapters-updated')
        }
        if (key === DEEPSEEK_ACCOUNT_KEY) {
          deepseekAccountAvailable = deepseekAccount !== undefined
            && await deepseekAccount.resolveToken(DEEPSEEK_ACCOUNT_BASE_URL) !== undefined
          profiles = profilesWithAccountRoutes(providers, codexAvailable, deepseekAccountAvailable)
          adapter.invalidate()
          await context.events.parallel(context.scope, 'llm/adapters-updated')
        }
        if (key === CODEX_ACCOUNT_KEY || key === DEEPSEEK_ACCOUNT_KEY) {
          await context.events.parallel(context.scope, 'accounts/changed', key)
        }
      }))
      do {
        context.signal.throwIfAborted()
        // Reconcile account commits delivered while either snapshot is pending.
        credentialSnapshotsDirty = false
        const codexRecord = await credentials.describeRecord(CODEX_ACCOUNT_KEY)
        codexAvailable = codexRecord.configured && codexRecord.kind === 'grant'
        deepseekAccountAvailable = deepseekAccount !== undefined
          && await deepseekAccount.resolveToken(DEEPSEEK_ACCOUNT_BASE_URL, context.signal) !== undefined
        context.signal.throwIfAborted()
      } while (credentialSnapshotsAreDirty())
      // Settings watches do not replay; refresh the value before subscribing.
      if (settingsSelection !== undefined) {
        accepted = settingsSelection.get()
        providers = accepted.providers ?? {}
      }
      let profiles = profilesWithAccountRoutes(providers, codexAvailable, deepseekAccountAvailable)
      const codexUsage = new CodexUsageStore()
      const adapter = new PiAiAdapter({
        profiles: () => profiles,
        auth,
        onCodexUsage: (identity, observation, replaceQuotas) => {
          codexUsage.observe(identity, observation, replaceQuotas)
        },
        resolveAttachments: () => attachments,
        resolveImageAccess: (store, ref) => resolveImageAttachmentAccess(store, hostPath => fs?.processPathFromHostPath(hostPath), ref),
        async resolveApiKey(provider, profile) {
          if (profile.apiKeyEnv === undefined) return undefined
          const hit = await credentials.resolve(profile.apiKeyEnv)
          context.signal.throwIfAborted()
          if (hit === undefined || hit.value.length === 0) throw new LlmError(`llm-pi-ai: no credential for provider route "${provider}"; set ${profile.apiKeyEnv} in the launch environment or credential store`, 'MISSING_CREDENTIAL')
          return assertUsableApiKey(hit.value, 'llm-pi-ai', profile.apiKeyEnv)
        },
        async resolveRequestHeaders(provider, profile, signal) {
          if (provider !== DEEPSEEK_ACCOUNT_ROUTE) return undefined
          const token = await deepseekAccount?.resolveToken(deepseekAccountDestination(profile), signal)
          context.signal.throwIfAborted()
          if (token === undefined) throw new LlmError('Sign in to DeepSeek to use the account provider.', 'MISSING_CREDENTIAL')
          return { authorization: `Bearer ${token}`, 'x-dsh-auth-token': token }
        },
      })
      context.own(() => adapter.dispose())
      context.provide('accounts', new NativeAccountsProvider(credentials, context.signal, deepseekAccount, codexUsage, async (signal) => {
        let status: 'unsupported' | 'signed-out' = 'unsupported'
        for (const route of ['deepseek', 'deepseek-official']) {
          const profile = profiles.get(route)
          if (profile === undefined || URL.parse(profile.baseURL ?? DEEPSEEK_API_ORIGIN)?.origin !== DEEPSEEK_API_ORIGIN) continue
          status = 'signed-out'
          const key = profile.apiKeyEnv === undefined
            ? (await adapter.getProviderAuth(profile.provider, signal))?.auth.apiKey
            : (await credentials.resolve(profile.apiKeyEnv))?.value
          signal.throwIfAborted()
          if (key !== undefined && key.length > 0) return { status: 'ready', key }
        }
        return { status }
      }))
      const model = new NativeAdapterModel(adapter, context.signal)
      context.own(() => model.close())
      const directory = new NativeAdapterModelDirectory(adapter, () => [...profiles.keys()], context.signal)
      context.own(() => directory.dispose())
      const discoveries = new Set<Promise<unknown>>()
      context.own(async () => { await Promise.allSettled(discoveries) })
      const modelSettings: NativeModelSettings = {
        configurableProviders: () => configurableProviderEntries(profiles),
        async firstAvailableAccountModel(signal) {
          const apiKeyRecords = new Set((await credentials.listRecords())
            .filter(record => record.kind === 'api-key' && credentialKeyScope(record.key) === SETTINGS_NAMESPACE)
            .map(record => credentialKeyId(record.key)))
          for (const profile of profiles.values()) {
            if (profile.apiKeyEnv !== undefined) {
              if ((await credentials.describe(profile.apiKeyEnv)).configured) return undefined
              continue
            }
            if (apiKeyRecords.has(profile.provider)) return undefined
            const apiKeyAuth = profile.piProvider?.auth.apiKey
            if (apiKeyAuth === undefined) continue
            const check = await apiKeyAuth.check?.({ ctx: auth.authContext, signal })
            signal.throwIfAborted()
            if (check !== undefined) {
              if (check.type === 'api_key') return undefined
              continue
            }
            const resolved = await apiKeyAuth.resolve({ ctx: auth.authContext, signal })
            signal.throwIfAborted()
            if (resolved?.auth.apiKey) return undefined
          }
          const deepseekProfile = profiles.get(DEEPSEEK_ACCOUNT_ROUTE)
          const deepseekAvailable = deepseekProfile !== undefined && deepseekAccount !== undefined
            && await deepseekAccount.resolveToken(deepseekAccountDestination(deepseekProfile), signal) !== undefined
          signal.throwIfAborted()
          const candidates = [
            ...(deepseekAvailable ? [DEEPSEEK_ACCOUNT_ROUTE] : []),
            ...(codexAvailable ? ['openai-codex'] : []),
          ]
          for (const provider of candidates) {
            const [model] = await adapter.listModels(provider, signal)
            if (model !== undefined) return { provider, model: model.id }
          }
          return undefined
        },
        discover(settingsNs, request, callerSignal) {
          const signal = AbortSignal.any([callerSignal, context.signal])
          const pending = discover(settingsNs, request, signal).catch((error: unknown) => {
            if (!signal.aborted || error instanceof LlmError && error.code === 'ABORTED') throw error
            throw new LlmError('model discovery aborted by caller', 'ABORTED', { cause: error })
          })
          discoveries.add(pending)
          void pending.finally(() => discoveries.delete(pending)).catch(() => undefined)
          return pending
        },
      }
      async function discover(
        settingsNs: string, request: LlmModelDiscoveryRequest, signal: AbortSignal,
      ): Promise<readonly LlmDiscoveredModel[]> {
        signal.throwIfAborted()
        if (settingsNs !== SETTINGS_NAMESPACE) {
          throw new LlmError(`no model discovery is registered for "${settingsNs}"`, 'NO_DISCOVERY')
        }
        if ((request.provider ?? '').length === 0 && (request.baseURL ?? '').length === 0) {
          throw new LlmError('model discovery needs a provider route or a baseURL', 'INVALID_DISCOVERY')
        }
        const storedProfile = (provider: string | undefined): StoredModelDiscoveryProfile | undefined => {
          if (provider === undefined) return undefined
          const profile = profiles.get(provider)
          if (profile === undefined) return undefined
          return {
            headers: profile.headers,
            async resolveApiKey() {
              if (profile.apiKeyEnv === undefined) return undefined
              const hit = await credentials.resolve(profile.apiKeyEnv)
              signal.throwIfAborted()
              if (hit === undefined || hit.value.length === 0) {
                throw new LlmError(
                  `llm-pi-ai: no credential for provider route "${provider}"; set ${profile.apiKeyEnv}`,
                  'MISSING_CREDENTIAL',
                )
              }
              return assertUsableApiKey(hit.value, 'llm-pi-ai', profile.apiKeyEnv)
            },
            ...provider === 'openai-codex'
              ? { resolveCodexAuth: (abortSignal?: AbortSignal) => adapter.getProviderAuth(provider, abortSignal) }
              : {},
          }
        }
        const discovered = await discoverModels({ ...request, signal }, () => storedProfile(request.provider))
        const seen = new Set<string>()
        return discovered.flatMap((model) => {
          if (typeof model.id !== 'string' || model.id.length === 0 || seen.has(model.id)) return []
          seen.add(model.id)
          return [{
            id: model.id,
            ...model.name === undefined ? {} : { name: model.name },
            ...model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow },
            ...model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens },
            ...model.tokenPrices === undefined ? {} : { tokenPrices: model.tokenPrices },
          }]
        })
      }
      context.provide('modelSettings', modelSettings)
      if (settingsSelection !== undefined) {
        const unwatch = settingsSelection.watch(async (next) => {
          assertServiceable(next, accepted)
          accepted = next
          providers = accepted.providers ?? {}
          profiles = profilesWithAccountRoutes(providers, codexAvailable, deepseekAccountAvailable)
          adapter.invalidate()
          await context.events.parallel(context.scope, 'llm/adapters-updated')
        })
        context.own(unwatch)
      }
      context.provide('modelDirectory', directory)
      context.provide('model', model)
      credentialSnapshotsReady = true
    }
  },
}

export { catalogTokenRates } from './catalog.ts'
