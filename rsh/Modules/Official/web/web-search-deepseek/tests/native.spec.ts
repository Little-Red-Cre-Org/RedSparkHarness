/** DeepSeek search through the Native web, settings, and credential services. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeSettingsService } from '@redspark/rsh-settings-definition/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { plugin as fileSettings } from '@redspark/rsh-settings-file/native'
import { credentialRef, type NativeCredentials } from '@redspark/rsh-credentials/native'
import { plugin as localCredentials } from '@redspark/rsh-credentials-local/native'
import { plugin as webPlugin, type NativeWebOperation, type NativeWebService } from '@redspark/rsh-web/native'
import { plugin } from '../src/native.ts'

/** The URL a mocked `fetch` call targeted. */
function requestUrl(call: Parameters<typeof fetch> | undefined): string | undefined {
  const input = call?.[0]
  if (input === undefined) return undefined
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

const ONE_RESULT = {
  content: [
    { type: 'text', text: 'ok' },
    { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.test', title: 'A' }] },
  ],
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

interface Bench {
  web: NativeWebService
  settings: NativeSettingsService | undefined
  credentials: NativeCredentials | undefined
  remove(): Promise<void>
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** Boot native web with the DeepSeek provider; no request leaves the process because fetch is mocked. */
async function boot(options: {
  config?: unknown
  processValues?: Record<string, string>
  credential?: string
  withCredentials?: boolean
  withSettings?: boolean
  settingsYaml?: string
}): Promise<Bench> {
  const rootScope = new NativeScope()
  const scope = options.credential === undefined ? rootScope : new NativeScope(rootScope)
  let web!: NativeWebService
  let settings: NativeSettingsService | undefined
  let credentials: NativeCredentials | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'deepseek-capture', targets: ['host'], requires: ['web'], optional: ['settings', 'credentials'], provides: [],
    resolve: () => (context) => {
      web = context.require('web')
      settings = context.optional('settings')
      credentials = context.optional('credentials')
    },
  }
  const installations = [
    { plugin: launchEnvironmentProvider(createLaunchEnvironmentSnapshot([{ source: 'process', values: options.processValues ?? {} }])), scope, config: undefined },
    { plugin: webPlugin, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
  ]
  if (scope !== rootScope) {
    installations.push({
      plugin: launchEnvironmentProvider(createLaunchEnvironmentSnapshot([])), scope: rootScope, config: undefined,
    })
  }
  if (options.withSettings || options.withCredentials || options.credential !== undefined) {
    const root = await mkdtemp(join(tmpdir(), 'dsh-native-deepseek-search-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    if (options.withSettings) {
      const path = join(root, 'settings.yaml')
      if (options.settingsYaml !== undefined) await writeFile(path, options.settingsYaml)
      installations.push({ plugin: fileSettings, scope, config: { path, watch: false } as never })
    }
    if (options.withCredentials || options.credential !== undefined) {
      installations.push({ plugin: localCredentials, scope: rootScope, config: { path: join(root, 'credentials.yaml'), watch: false } as never })
    }
  }
  const deepseek = { plugin, scope, config: options.config }
  const host = new NativeHost(resolveInstallation([...installations, deepseek], 'host'))
  cleanups.push(() => host.stop())
  await host.start()
  if (options.credential !== undefined) await credentials!.set(credentialRef('DEEPSEEK_API_KEY'), options.credential)
  return { web, settings, credentials, remove: () => host.remove(deepseek) }
}

function recorder(order: string[]): NativeWebOperation & { events: { type: string; data: unknown }[] } {
  const events: { type: string; data: unknown }[] = []
  return {
    events, signal: new AbortController().signal,
    appendEvent: (async (type: string, data: unknown) => { order.push(`event:${type}`); events.push({ type, data }) }) as never,
  }
}

describe('native web-search-deepseek', () => {
  it('records the secret-free request before dispatch and resolves the key from the launch environment', async () => {
    const order: string[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      order.push('fetch'); return jsonResponse(ONE_RESULT)
    })
    const bench = await boot({ config: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, processValues: { DEEPSEEK_API_KEY: 'env-key', DEEPSEEK_SEARCH_BASE_URL: 'https://search.env.test/v1' } })
    const operation = recorder(order)
    const result = await bench.web.search({ query: 'news' }, operation)
    expect(result.sources).toEqual([{ url: 'https://a.test', title: 'A' }])
    expect(order).toEqual(['event:web/deepseek-search-llm-request', 'fetch'])
    expect(requestUrl(fetchSpy.mock.calls[0])).toBe('https://search.env.test/v1/messages')
    const headers = new Headers(fetchSpy.mock.calls[0]?.[1]?.headers)
    expect(headers.get('x-api-key')).toBe('env-key')
    const [event] = operation.events
    expect(event?.type).toBe('web/deepseek-search-llm-request')
    expect(JSON.stringify(event?.data)).not.toContain('env-key')
    expect(event?.data).toMatchObject({ endpoint: 'https://search.env.test/v1/messages', apiVersion: '2023-06-01' })
  })

  it('prefers the selected credential service over the launch environment', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(ONE_RESULT))
    const bench = await boot({ processValues: { DEEPSEEK_API_KEY: 'env-key' }, credential: 'cred-key' })
    await bench.web.search({ query: 'news' }, recorder([]))
    expect(new Headers(fetchSpy.mock.calls[0]?.[1]?.headers).get('x-api-key')).toBe('cred-key')
  })

  it('does not dispatch when recording fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(ONE_RESULT))
    const bench = await boot({ config: { apiKey: 'literal' } })
    await expect(bench.web.search({ query: 'news' }, {
      signal: new AbortController().signal, appendEvent: () => Promise.reject(new Error('log unavailable')),
    })).rejects.toThrow('log unavailable')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('fails with credential setup guidance before recording or dispatch when no key exists', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(ONE_RESULT))
    const bench = await boot({})
    const operation = recorder([])
    await expect(bench.web.search({ query: 'news' }, operation)).rejects.toMatchObject({
      code: 'WEB_PROVIDER_CREDENTIAL_MISSING',
      message: expect.stringMatching(/store it through the credentials service.*Models page/s) as unknown,
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(operation.events).toEqual([])
  })

  it('serves a stored settings endpoint to the next search without re-registering', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(ONE_RESULT))
    const bench = await boot({ config: { apiKey: 'literal', baseURL: 'https://search.entry.test/v1' }, withSettings: true })
    await bench.web.search({ query: 'one' }, recorder([]))
    expect(requestUrl(fetchSpy.mock.calls.at(-1))).toBe('https://search.entry.test/v1/messages')
    const descriptor = bench.settings?.describe().find(entry => entry.namespace === 'web-search-deepseek')
    expect(descriptor).toMatchObject({ applies: 'live', base: { baseURL: 'https://search.entry.test/v1' } })
    expect(JSON.stringify(descriptor)).not.toContain('literal')
    await bench.settings?.mutate('web-search-deepseek', [{ op: 'set', path: ['baseURL'], value: 'https://search.stored.test/v1' }], descriptor?.revision ?? 0)
    await bench.web.search({ query: 'two' }, recorder([]))
    expect(requestUrl(fetchSpy.mock.calls.at(-1))).toBe('https://search.stored.test/v1/messages')
  })

  it('uses the default Messages route and resolves the current stored key on each search', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(ONE_RESULT))
    const { web, credentials } = await boot({ withCredentials: true })
    if (credentials === undefined) throw new Error('credential service unavailable')
    const ref = credentialRef('DEEPSEEK_API_KEY')
    await expect(web.search({ query: 'missing' }, recorder([]))).rejects.toMatchObject({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' })
    await credentials.set(ref, 'stored-key')
    await web.search({ query: 'stored' }, recorder([]))
    await credentials.set(ref, 'rotated-key')
    await web.search({ query: 'rotated' }, recorder([]))

    expect(fetchSpy.mock.calls.map(requestUrl)).toEqual([
      'https://api.deepseek.com/anthropic/v1/messages',
      'https://api.deepseek.com/anthropic/v1/messages',
    ])
    expect(fetchSpy.mock.calls.map(([, init]) => new Headers(init?.headers).get('x-api-key'))).toEqual(['stored-key', 'rotated-key'])
    const body = fetchSpy.mock.calls[0]?.[1]?.body
    if (typeof body !== 'string') throw new TypeError('expected JSON search request')
    expect(JSON.parse(body)).toMatchObject({ model: 'deepseek-v4-flash' })
  })

  it('redacts a stored literal key and releases the settings namespace when the search provider is removed', async () => {
    const bench = await boot({
      config: { apiKey: 'base-secret' }, withSettings: true,
      settingsYaml: 'web-search-deepseek:\n  apiKey: stored-secret\n',
    })
    const { settings } = bench
    if (settings === undefined) throw new Error('settings service unavailable')
    const namespace = 'web-search-deepseek'
    const descriptor = settings.describe().find(entry => entry.namespace === namespace)
    if (descriptor === undefined) throw new Error('search settings namespace unavailable')
    expect(JSON.stringify(descriptor)).not.toMatch(/base-secret|stored-secret/)
    expect(descriptor.secrets).toEqual([{ path: ['apiKey'], set: true }])
    await expect(settings.mutate(namespace, [{ op: 'set', path: ['apiKey'], value: 'updated-secret' }], descriptor.revision))
      .rejects.toThrow('secret fields cannot be edited through native Settings')
    await bench.remove()
    expect(settings.describe().map(entry => entry.namespace)).not.toContain(namespace)
  })

  it('removal cancels an admitted search and unregisters the provider', async () => {
    const started = Promise.withResolvers<undefined>()
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      started.resolve(undefined)
      init?.signal?.addEventListener('abort', () => { reject(init.signal?.reason as Error) }, { once: true })
    }))
    const bench = await boot({ config: { apiKey: 'literal' } })
    const pending = bench.web.search({ query: 'slow' }, recorder([]))
    const rejected = expect(pending).rejects.toThrow()
    await started.promise
    await bench.remove()
    await rejected
    await expect(bench.web.search({ query: 'again' }, recorder([]))).rejects.toMatchObject({ code: 'WEB_PROVIDER_UNAVAILABLE' })
  })

  it.each([
    [{ unknown: 1 }, /unknown native configuration field unknown/],
    [{ maxTokens: 0 }, /maxTokens expected number >= 1/],
    [{ maxUses: 0 }, /maxUses expected number >= 1/],
    [{ maxUses: 1.5 }, /maxUses expected number multiple of 1/],
    ['nope', /native configuration must be an object/],
  ])('rejects invalid configuration %j', (config, message) => {
    expect(() => plugin.resolve(config)).toThrow(message)
  })
})
