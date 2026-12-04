/** Public URL policy, decoding, and installation lifetime of the Native fetch provider. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { plugin as webPlugin, type NativeWebOperation, type NativeWebService } from '@redspark/rsh-web/native'
import { publicHttpNetwork } from '../src/network.ts'
import { plugin } from '../src/native.ts'

let server: Server
let base: string
let body = 'hello'
const hosts: NativeHost[] = []

beforeEach(async () => {
  body = 'hello'
  server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/plain' }); response.end(body) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // The loopback fixture stands in for a public destination; no request leaves the machine.
  vi.spyOn(publicHttpNetwork, 'resolve').mockResolvedValue([{ address: '127.0.0.1', family: 4 }])
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of hosts.splice(0)) await host.stop()
  await new Promise<void>(resolve => server.close(() => { resolve() }))
})

function operation(signal = new AbortController().signal): NativeWebOperation {
  return { signal, appendEvent: () => Promise.reject(new Error('unexpected event')) }
}

async function boot(config: unknown) {
  const scope = new NativeScope()
  let web!: NativeWebService
  const capture: NativePlugin = {
    apiVersion: 1, name: 'fetch-capture', targets: ['host'], requires: ['web'], provides: [],
    resolve: () => (context) => { web = context.require('web') },
  }
  const installation = { plugin, scope, config }
  const host = new NativeHost(resolveInstallation([
    { plugin: launchEnvironmentProvider(createLaunchEnvironmentSnapshot([{ source: 'process', values: {} }])), scope, config: undefined },
    { plugin: webPlugin, scope, config: { fetchProvider: 'http' } },
    { plugin: capture, scope, config: undefined },
    installation,
  ], 'host'))
  hosts.push(host)
  await host.start()
  return { web, remove: () => host.remove(installation) }
}

describe('native web-fetch-http', () => {
  it('fetches through the selected http provider with the configured body cap', async () => {
    body = 'x'.repeat(50)
    const { web } = await boot({ maxBodyChars: 10 })
    const result = await web.fetch({ url: `${base}/page` }, operation())
    expect(result).toMatchObject({ statusCode: 200, truncated: true, body: { kind: 'text', content: 'x'.repeat(10) } })
  })

  it('rejects unsupported schemes and credentials in URLs', async () => {
    const { web } = await boot(undefined)
    await expect(web.fetch({ url: 'ftp://example.test' }, operation())).rejects.toMatchObject({ code: 'WEB_INVALID_URL' })
    await expect(web.fetch({ url: 'https://user:pass@example.test' }, operation())).rejects.toMatchObject({ code: 'WEB_BLOCKED_URL' })
  })

  it('accepts a zero redirect cap and removes the selected provider on unload', async () => {
    const { web, remove } = await boot({ maxRedirects: 0 })
    await expect(web.fetch({ url: base }, operation())).resolves.toMatchObject({ statusCode: 200 })
    await remove()
    await expect(web.fetch({ url: base }, operation())).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })
  })

  it.each([
    [{ unknown: 1 }, /unknown native configuration field unknown/],
    [{ maxResponseBytes: -1 }, /maxResponseBytes must be a positive finite number/],
    [{ timeoutMs: 0 }, /timeoutMs must be a positive finite number/],
    [{ timeoutMs: 2_147_483_648 }, /timeoutMs must be no greater than 2147483647/],
    [{ maxRedirects: 1.5 }, /maxRedirects must be a non-negative integer/],
    [{ maxRedirects: -1 }, /maxRedirects must be a non-negative integer/],
    ['nope', /native configuration must be an object/],
  ])('rejects invalid configuration %j', (config, message) => {
    expect(() => plugin.resolve(config)).toThrow(message)
  })
})
