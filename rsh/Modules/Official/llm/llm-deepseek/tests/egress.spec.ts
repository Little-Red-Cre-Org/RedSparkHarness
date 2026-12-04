import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installProxyFromEnvironment } from '@redspark/rsh-http-proxy'
import { nativeDeepSeekFixture } from './native-fixture.ts'
import { assemble } from './assemble.ts'

let seen: string[] = []
let proxy: Server
let proxyUrl: string

beforeAll(async () => {
  proxy = createServer((request, response) => {
    seen.push(`REQ ${request.url ?? ''}`)
    response.writeHead(502); response.end('fake-proxy')
  })
  proxy.on('connect', (request, socket) => {
    seen.push(`CONNECT ${request.url ?? ''}`)
    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); socket.end()
  })
  const a = await new Promise<AddressInfo>((r) => { proxy.listen(0, '127.0.0.1', () => { r(proxy.address() as AddressInfo) }) })
  proxyUrl = `http://127.0.0.1:${String(a.port)}`
})
afterAll(async () => { await new Promise<void>((r) => { proxy.close(() => { r() }) }) })

/** The launch environment of a user who exported one proxy for both schemes. */
function proxyEnv(): { get(name: string): { value: string } | undefined } {
  return { get: name => (name === 'HTTP_PROXY' || name === 'HTTPS_PROXY' ? { value: proxyUrl } : undefined) }
}
async function observe(run: () => Promise<unknown>): Promise<string[]> {
  seen = []
  const dispose = await installProxyFromEnvironment(proxyEnv(), () => undefined)
  try { await run() } finally { await dispose() }
  return seen
}
/** Drive the selected official adapter through the Native launch environment. */
async function streamOnce(): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'rsh-native-deepseek-egress-'))
  try {
    const fixture = await nativeDeepSeekFixture({
      home, config: { baseURL: 'http://deepseek-probe.invalid/v1', models: [{ id: 'm' }] },
      environment: { DEEPSEEK_API_KEY: 'probe-key' },
    })
    try {
      await expect(assemble(fixture.current.model, { model: 'm', messages: [] })).rejects.toMatchObject({ code: 'SERVER', failure: { status: 502 } })
    } finally {
      await fixture.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

describe('llm-deepseek egress', () => {
  it('sends the chat-completions request through the proxy', async () => {
    const observed = await observe(streamOnce)
    expect(observed.join('|')).toContain('deepseek-probe.invalid')
  })
})
