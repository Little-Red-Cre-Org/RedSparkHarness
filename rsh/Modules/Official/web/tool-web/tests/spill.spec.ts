/** Native web retrieval with a bounded tool result and a file-backed copy of the full text. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LOCAL_FETCH_PROVIDER_ID, plugin as fetchPlugin } from '@redspark/rsh-web-fetch-http/native'
import { plugin as spillStorePlugin } from '@redspark/rsh-spill-local/native'
import { plugin as spillPolicyPlugin } from '@redspark/rsh-spill-policy/native'
import { publicHttpNetwork } from '../../web-fetch-http/src/network.ts'
import { mountWebTools } from './native-fixture.ts'

type Handler = (req: IncomingMessage, res: ServerResponse) => void

let server: Server
let base: string
let handler: Handler
let spillRoot: string
let bench: Awaited<ReturnType<typeof mountWebTools>>

const BODY = 'X'.repeat(4000) // formatted result is well over the policy cap
const MAX_INLINE_BYTES = 1000 // leaves room for a head/tail preview beside the notice

beforeEach(async () => {
  vi.spyOn(publicHttpNetwork, 'resolve').mockResolvedValue([{ address: '127.0.0.1', family: 4 }])
  handler = (_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(BODY) }
  server = createServer((req, res) => { handler(req, res) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  spillRoot = mkdtempSync(join(tmpdir(), 'dsh-spill-web-'))

  bench = await mountWebTools({
    webConfig: { fetchProvider: LOCAL_FETCH_PROVIDER_ID },
    extra: [
      { plugin: fetchPlugin, config: { maxBodyChars: 500_000 } },
      { plugin: spillStorePlugin, config: { root: spillRoot } },
      { plugin: spillPolicyPlugin, config: { maxInlineBytes: MAX_INLINE_BYTES } },
    ],
  })
})

afterEach(async () => {
  await bench?.stop()
  vi.restoreAllMocks()
  await new Promise<void>(resolve => server.close(() => { resolve() }))
  rmSync(spillRoot, { recursive: true, force: true })
})

describe('web_fetch spill showcase', () => {
  it('spills a large formatted result and returns a preview + spill locator', async () => {
    const out = await bench.call('web_fetch', { url: base })
    expect(out.isError).toBe(false)
    const text = out.content.map(block => block.type === 'text' ? block.text : '').join('')

    // Model-facing text is a preview + notice within the cap, NOT the full body.
    expect(text.length).toBeLessThan(BODY.length)
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(MAX_INLINE_BYTES)
    expect(text).toContain(`Fetched ${base}`) // the head of the formatted result survives
    expect(text).toContain('Full formatted result stored at:')
    expect(text).toContain('Use read with offset/limit, or grep this path')

    // The spill file holds the FULL formatted result the tool returned.
    const match = /stored at: (\S+?)\. Use read/.exec(text)
    expect(match).not.toBeNull()
    const spillPath = match![1]!
    const saved = readFileSync(spillPath, 'utf8')
    // The provider cap was generous, so the tool did not truncate: the spill file
    // holds the full formatted result (header + the complete body), far larger
    // than the model-facing preview.
    expect(saved).toContain('(HTTP 200)')
    expect(saved).toContain(BODY)
    expect(saved.length).toBeGreaterThan(text.length)
  })
})
