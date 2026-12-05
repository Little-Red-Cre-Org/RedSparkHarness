import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { credentialRef } from '@redspark/rsh-credentials/native'
import { recordKeyFor } from '../src/auth-core.ts'
import type { Config } from '../src/config.ts'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeModelDirectory } from '@redspark/rsh-native-model-execution/model-directory'
import { editPiAiProviders, editPiAiSettings, startNativePiAi } from './native-fixture.ts'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

const signal = new AbortController().signal

async function listedModels(directory: NativeModelDirectory, provider: string) {
  const catalog = await directory.catalog({ provider, model: '' }, signal)
  return catalog.groups.find(group => group.id === provider)?.models ?? []
}

const NS = 'llm-pi-ai'
const SIWC_SCOPES = ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct']

/** Synthetic persisted grant for provider wiring tests; it is not a real account or token. */
function siwcFixture(access: string) {
  return {
    type: 'oauth',
    access,
    refresh: 'fixture-refresh-token',
    expires: Date.now() + 3_600_000,
    siwc: 'chatgpt-plan',
    clientId: 'fixture-issued-client-id',
    issuer: 'https://auth.openai.com',
    subject: 'fixture-account-subject',
    idToken: 'fixture-id-token',
    extAgentHostId: 'urn:uuid:fixture-host-id',
    scopes: SIWC_SCOPES,
  }
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
  await closeMockServers()
  vi.unstubAllEnvs()
})

async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pi-dynamic-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function boot(
  dir: string,
  config: Config,
  options: { authorization?: boolean; watchSettings?: boolean; providers?: readonly { plugin: NativePlugin }[] } = {},
) {
  const host = await startNativePiAi({ config, home: dir, settings: true, ...options })
  cleanups.push(host.close)
  const { authorization, credentials, directory, model, modelSettings, settings } = host.current
  if (settings === undefined) throw new Error('expected Native settings')
  return { authorization, credentials, directory, llm: model, modelSettings, settings }
}

it('publishes current saved model prices by exact provider and model without resolving a remote catalog', async () => {
  const custom = { api: 'openai-completions', baseURL: 'http://127.0.0.1:1/v1', models: [{ id: 'project/model' }] }
  const ctx = await boot(await home(), { providers: { 'workspace-gateway': custom, 'other-gateway': custom } })
  expect(ctx.directory.tokenPrices?.('workspace-gateway', 'project/model')).toBeUndefined()
  const tokenPrices = { input: 1.25, output: 10, cacheWrite: 0 }
  await editPiAiSettings(ctx.settings, [{ op: 'set', path: ['providers', 'workspace-gateway', 'models'],
    value: [{ id: 'project/model', tokenPrices }] }])
  expect(ctx.directory.tokenPrices?.('workspace-gateway', 'project/model')).toEqual(tokenPrices)
  expect(ctx.directory.tokenPrices?.('other-gateway', 'project/model')).toBeUndefined()
  expect(ctx.directory.tokenPrices?.('workspace-gateway', 'model')).toBeUndefined()
  await editPiAiSettings(ctx.settings, [{ op: 'set', path: ['providers', 'workspace-gateway', 'models'],
    value: [{ id: 'project/model', tokenPrices: { ...tokenPrices, input: 2 } }] }])
  expect(ctx.directory.tokenPrices?.('workspace-gateway', 'project/model')?.input).toBe(2)
})

describe('login flows in a real composition', () => {
  it('discovers visible Codex models from the server with provider OAuth auth', async () => {
    const ctx = await boot(await home(), {}, { authorization: true })
    await ctx.credentials.modifyRecord(recordKeyFor('openai-codex'), () => Promise.resolve({
      kind: 'grant',
      payload: siwcFixture('opaque-access-token'),
    }))
    await editPiAiSettings(ctx.settings, [{ op: 'set', path: ['providers', 'openai-codex'], value: { transport: 'sse' } }])
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ models: [
      { slug: 'gpt-6.1-luna', display_name: 'GPT-6.1 Luna', visibility: 'list' },
      { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hide' },
    ] })))
    try {
      await expect(ctx.modelSettings.discover(NS, { provider: 'openai-codex' }, signal)).resolves.toEqual([
        { id: 'gpt-6.1-luna', name: 'GPT-6.1 Luna' },
      ])
      expect(fetch).toHaveBeenCalledOnce()
      const [url, options] = fetch.mock.calls[0]!
      expect(url).toBe('https://api.openai.com/v1/models')
      expect(new Headers(options?.headers).get('authorization')).toBe('Bearer opaque-access-token')
      expect(new Headers(options?.headers).get('chatgpt-account-id')).toBeNull()
    } finally {
      fetch.mockRestore()
    }
  })

  it('offers a sign-in for a provider no route names, once the seam is mounted', async () => {
    const ctx = await boot(await home(), {}, { authorization: true })

    // Zero routes configured: signing in is what makes a route worth adding,
    // so the offer cannot wait for a profile to name the provider.
    const codex = ctx.authorization?.describe(recordKeyFor('openai-codex'))
    expect(codex?.methods.map(method => method.id)).toEqual(['oauth'])
  })

  it('mounts without the seam, and simply offers no sign-in', async () => {
    const ctx = await boot(await home(), {})

    // A headless or ACP composition has no surface to sign in from; everything
    // else this plugin does still works.
    expect(ctx.authorization).toBeUndefined()
    expect(ctx.modelSettings.configurableProviders().length).toBeGreaterThan(0)
  })
})

describe('request-level dynamic profiles', () => {
  // Real filesystem notifications can lag behind chokidar's stability window on busy hosts.
  it('retains the last accepted profiles after an invalid external edit and accepts a repaired file', { timeout: 30_000 }, async () => {
    const dir = await home()
    const path = join(dir, 'settings.yaml')
    await writeFile(path, JSON.stringify({ [NS]: { providers: { deepseek: {} } } }))
    const ctx = await boot(dir, {}, { watchSettings: true })
    expect(ctx.directory.providers()).toEqual([{ id: 'deepseek', name: 'deepseek' }])
    const replaceSettings = async (value: unknown): Promise<void> => {
      const staged = join(dir, 'settings.next.yaml')
      await writeFile(staged, JSON.stringify(value))
      await rename(staged, path)
    }

    await replaceSettings({ [NS]: { providers: { openrouter: { models: [{ id: '111' }] } } } })
    // The raw section proves the watcher processed the edit even though validation kept the old resolved value.
    await expect.poll(() => ctx.settings.describe().find(section => section.namespace === NS)?.user, { timeout: 10_000 })
      .toEqual({ providers: { openrouter: { models: [{ id: '111' }] } } })
    expect(ctx.directory.providers()).toEqual([{ id: 'deepseek', name: 'deepseek' }])

    await replaceSettings({ [NS]: { providers: {
      openrouter: { api: 'openai-completions', models: [{ id: '111' }] },
    } } })
    await expect.poll(() => ctx.directory.providers(), { timeout: 10_000 })
      .toEqual([{ id: 'openrouter', name: 'openrouter' }])
    expect((await listedModels(ctx.directory, 'openrouter')).map(model => model.id)).toEqual(['111'])
  })

  it('keeps stored catalog failures editable while isolating requests and validating changed providers', async () => {
    vi.stubEnv('PI_DYNAMIC_KEY', '')
    const dir = await home()
    const server = await mockServer([{ events: textEvents }, { events: textEvents }])
    const known = getBuiltinModels('openrouter').find(model => model.api === 'openai-completions')!
    const path = join(dir, 'settings.yaml')
    const stored = JSON.stringify({
      [NS]: { providers: { openrouter: {
        apiKeyEnv: 'PI_DYNAMIC_KEY', baseURL: server.url,
        models: [{ id: known.id }, { id: '111' }],
      } } },
    })
    await writeFile(path, stored)
    await writeFile(join(dir, '.credentials.yaml'), 'version: 1\nrefs:\n  PI_DYNAMIC_KEY: fake-key\n', { mode: 0o600 })
    const diagnostics: Array<string | undefined> = []
    const observer: NativePlugin = {
      apiVersion: 1, name: 'pi-ai-test-settings-events', targets: ['host'], requires: ['modelSettings'], provides: [],
      resolve: () => (context) => {
        const settings = context.require('modelSettings')
        context.on('llm/adapters-updated', () => {
          diagnostics.push(settings.configurableProviders().find(entry => entry.provider === 'openrouter')?.error)
        })
      },
    }
    const ctx = await boot(dir, {}, { providers: [{ plugin: observer }] })
    const failure = 'llm-pi-ai: provider "openrouter" model "111" needs an api; '
      + 'the installed catalog does not describe it, so set the route\'s api to the wire protocol its endpoint speaks'

    expect(ctx.settings.describe().map(section => section.namespace)).toContain(NS)
    expect(ctx.directory.providers()).toEqual([{ id: 'openrouter', name: 'openrouter' }])
    expect(ctx.modelSettings.configurableProviders()).toContainEqual({
      provider: 'openrouter', displayName: 'openrouter', settingsNs: NS,
      settingsPath: ['providers', 'openrouter'], declared: false, error: failure,
    })
    expect(await readFile(path, 'utf8')).toBe(stored)
    expect((await listedModels(ctx.directory, 'openrouter')).map(model => model.id)).toEqual([known.id])
    const bad = await assemble(ctx, { provider: 'openrouter', model: '111', messages: [] })
    expect(bad.finish).toMatchObject({ kind: 'error', failure: { code: 'INVALID_CONFIG', message: failure } })
    expect(server.requests).toHaveLength(0)
    const good = await assemble(ctx, { provider: 'openrouter', model: known.id, messages: [] })
    expect(good.message.content).toEqual([{ type: 'text', text: 'hello' }])

    await editPiAiProviders(ctx.settings, { deepseek: { apiKeyEnv: 'PI_DYNAMIC_KEY', baseURL: server.url } })
    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(['openrouter', 'deepseek'])
    const beforeRejected = await readFile(path, 'utf8')
    await expect(editPiAiProviders(ctx.settings, { openrouter: { displayName: 'Edited' } })).rejects.toThrow(failure)
    expect(await readFile(path, 'utf8')).toBe(beforeRejected)

    diagnostics.length = 0
    await editPiAiSettings(ctx.settings, [{ op: 'set', path: ['providers', 'openrouter', 'api'], value: 'openai-completions' }])
    await expect.poll(() => diagnostics).toEqual([undefined])
    expect(ctx.directory.providers()[0]).toEqual({ id: 'openrouter', name: 'openrouter' })
    const repaired = await assemble(ctx, { provider: 'openrouter', model: '111', messages: [] })
    expect(repaired.message.content).toEqual([{ type: 'text', text: 'hello' }])
    expect(server.requests).toHaveLength(2)
  })

  it('allows removing an obsolete override and deleting a route whose catalog cannot be built', async () => {
    const dir = await home()
    await writeFile(join(dir, 'settings.yaml'), JSON.stringify({ [NS]: { providers: {
      anthropic: { modelOverrides: { 'removed-model': { maxTokens: 4096 } } },
      'retired-route': {},
    } } }))
    const ctx = await boot(dir, {})
    expect(ctx.settings.describe().map(section => section.namespace)).toContain(NS)
    expect(ctx.modelSettings.configurableProviders().find(entry => entry.provider === 'anthropic')?.error)
      .toContain('modelOverrides names "removed-model"')
    expect(ctx.modelSettings.configurableProviders().find(entry => entry.provider === 'retired-route')?.error)
      .toContain('resolves no models')
    expect((await listedModels(ctx.directory, 'anthropic')).length).toBeGreaterThan(0)
    await expect(ctx.directory.resolve('anthropic', 'removed-model', signal)).rejects.toThrow('modelOverrides names "removed-model"')
    await expect(ctx.directory.resolve('retired-route', 'anything', signal)).rejects.toThrow('resolves no models')
    await editPiAiSettings(ctx.settings, [{ op: 'unset', path: ['providers', 'retired-route'] }])
    await editPiAiSettings(ctx.settings, [{ op: 'unset', path: ['providers', 'anthropic', 'modelOverrides', 'removed-model'] }])
    expect(ctx.directory.providers()).toEqual([{ id: 'anthropic', name: 'anthropic' }])
    expect(ctx.modelSettings.configurableProviders().find(entry => entry.provider === 'retired-route')).toBeUndefined()
    expect(ctx.modelSettings.configurableProviders().find(entry => entry.provider === 'anthropic')?.error).toBeUndefined()
  })

  it('mounts bare and dormant, then registers routes the moment settings supply providers', async () => {
    vi.stubEnv('PI_DYNAMIC_KEY', '')
    const dir = await home()
    await writeFile(
      join(dir, '.credentials.yaml'),
      'version: 1\nrefs:\n  PI_DYNAMIC_KEY: pk-from-settings\n  PI_LIVE_KEY: live-key\n  PI_OTHER_KEY: other\n',
      { mode: 0o600 },
    )
    const server = await mockServer([{ events: textEvents }])
    // The exact product posture: `- id: llm-pi-ai` with no config at all.
    const ctx = await boot(dir, {})

    expect(ctx.directory.providers()).toEqual([])
    // Dormant ≠ invisible: every installed catalog provider is configurable
    // before any route exists, each addressed inside the providers dict.
    const directory = ctx.modelSettings.configurableProviders()
    expect(directory.length).toBeGreaterThan(30)
    expect(directory).toContainEqual({
      provider: 'openai',
      displayName: 'openai',
      settingsNs: 'llm-pi-ai',
      settingsPath: ['providers', 'openai'],
      declared: false,
    })
    await editPiAiProviders(ctx.settings, { deepseek: { apiKeyEnv: 'PI_DYNAMIC_KEY', baseURL: server.url } })
    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(['deepseek'])
    await expect(listedModels(ctx.directory, 'deepseek')).resolves.not.toHaveLength(0)

    const result = await assemble(ctx, { provider: 'deepseek', model: 'deepseek-flash', messages: [] })
    expect(result.message.content).toEqual([{ type: 'text', text: 'hello' }])
    expect(server.headers[0]?.authorization).toBe('Bearer pk-from-settings')

    // Emptying the user layer returns the adapter to its dormant state.
    await editPiAiSettings(ctx.settings, [{ op: 'unset', path: ['providers'] }])
    expect(ctx.directory.providers()).toEqual([])
  })

  it('adds a provider route from settings and drops it when the user layer resets', async () => {
    const dir = await home()
    await writeFile(
      join(dir, '.credentials.yaml'),
      'version: 1\nrefs:\n  PI_LIVE_KEY: live-key\n  PI_OTHER_KEY: other\n',
      { mode: 0o600 },
    )
    const server = await mockServer([{ events: textEvents }])
    const ctx = await boot(dir, {
      providers: { openai: { apiKeyEnv: 'PI_DYNAMIC_KEY', baseURL: 'http://127.0.0.1:1/v1' } },
    })

    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(['openai'])
    await editPiAiProviders(ctx.settings, { deepseek: { apiKeyEnv: 'PI_LIVE_KEY', baseURL: server.url } })
    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(['openai', 'deepseek'])

    const result = await assemble(ctx, { provider: 'deepseek', model: 'deepseek-flash', messages: [] })
    expect(result.message.content).toEqual([{ type: 'text', text: 'hello' }])
    expect(server.headers[0]?.authorization).toBe('Bearer live-key')

    // Reset the user layer: the settings-born route unregisters, the
    // composition route stays.
    await editPiAiSettings(ctx.settings, [{ op: 'unset', path: ['providers'] }])
    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(['openai'])
    const removed = await assemble(ctx, { provider: 'deepseek', model: 'deepseek-flash', messages: [] })
    expect(removed.finish).toMatchObject({ kind: 'error', failure: { code: 'NO_ADAPTER' } })
  })

  it('rotates the per-request credential referenced by apiKeyEnv', async () => {
    vi.stubEnv('PI_DYNAMIC_KEY', '')
    const dir = await home()
    await writeFile(join(dir, '.credentials.yaml'), 'version: 1\nrefs:\n  PI_DYNAMIC_KEY: pk-one\n', { mode: 0o600 })
    const server = await mockServer([{ events: textEvents }, { events: textEvents }])
    const ctx = await boot(dir, {
      providers: { deepseek: { apiKeyEnv: 'PI_DYNAMIC_KEY', baseURL: server.url } },
    })

    await assemble(ctx, { provider: 'deepseek', model: 'deepseek-flash', messages: [] })
    expect(server.headers[0]?.authorization).toBe('Bearer pk-one')

    await ctx.credentials.set(credentialRef('PI_DYNAMIC_KEY'), 'pk-two')
    await assemble(ctx, { provider: 'deepseek', model: 'deepseek-flash', messages: [] })
    expect(server.headers[1]?.authorization).toBe('Bearer pk-two')
  })

  it('re-registers routes in place when a captured retry policy changes', async () => {
    const dir = await home()
    const ctx = await boot(dir, { providers: { openai: {} } })

    await editPiAiProviders(ctx.settings, {
      openai: {
        retryPolicy: { mode: 'always', backoff: { initialDelayMs: 25, maxDelayMs: 100, jitterRatio: 0.2 } },
      },
    })
    expect(ctx.llm.retryPolicy?.('openai')).toEqual({
      mode: 'always',
      initialDelayMs: 25,
      maxDelayMs: 100,
      jitterRatio: 0.2,
    })
    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(['openai'])
  })

  it('refuses a settings write this adapter could not serve, leaving its routes alone', async () => {
    const dir = await home()
    const ctx = await boot(dir, { providers: { openai: {} } })

    // Shape-valid but unserviceable: a route the catalog does not ship and
    // that lists no models of its own. The section schema resolves the whole
    // profile set, so this is refused where it is written rather than stored
    // and then quietly disabling every route in the namespace.
    await expect(editPiAiProviders(ctx.settings, { 'not-a-real-provider': {} }))
      .rejects.toThrow(/resolves no models/)
    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(['openai'])

    await expect(editPiAiProviders(ctx.settings, { openai: { headers: { 'bad header name': 'value' } } })).rejects.toThrow(/provider #0 header #0 is not valid for Fetch/)
    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(['openai'])
  })

  it('ignores a settings document that merely reorders its provider keys', async () => {
    const dir = await home()
    const ctx = await boot(dir, { providers: { openai: {}, anthropic: {} } })
    const before = ctx.directory.providers().map(provider => provider.id)

    // Same routes, different YAML key order: nothing about the registration
    // changed, so no swap should happen at all.
    await editPiAiProviders(ctx.settings, { anthropic: {}, openai: {} })
    expect(ctx.directory.providers().map(provider => provider.id)).toEqual(before)
  })
})
