/** Replays the search endpoint-guidance snapshot through a deterministic failing endpoint. */
import { createServer } from 'node:http'

/** Model-visible endpoint retained by the recorded session. */
const RECORDED_ENDPOINT = 'http://127.0.0.1:43118/anthropic/v1/messages'
const RECORDED_URL = new URL(RECORDED_ENDPOINT)

function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input instanceof Request) return input.url
  return undefined
}

function transportInput(input, transportEndpoint) {
  const url = requestUrl(input)
  if (url === RECORDED_ENDPOINT) {
    return input instanceof Request ? new Request(transportEndpoint, input) : transportEndpoint
  }
  if (url === undefined) return input
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return input
  }
  if (parsed.host === RECORDED_URL.host) {
    throw new Error(`web-search-error-fixture: unexpected URL for recorded authority: ${url}`)
  }
  return input
}

/** Native plugin name. */
export const plugin = {
  apiVersion: 1, name: 'native-web-search-error-fixture', targets: ['host'],
  requires: [], optional: [], provides: [],
  resolve: () => async (context) => {
    const server = createServer((request, response) => {
      if (request.method === 'POST' && request.url === '/anthropic/v1/messages') {
        response.writeHead(401, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'invalid snapshot API key' } }))
        return
      }
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
    })
    let restoreFetch = () => {}
    context.own(async () => {
      try { restoreFetch() } finally {
        if (server.listening) await new Promise((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve())
          server.closeAllConnections()
        })
      }
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('search fixture requires a TCP address')
    server.unref()
    const endpoint = `http://127.0.0.1:${address.port}/anthropic/v1/messages`
    const previousFetch = globalThis.fetch
    const ownedFetch = async (input, init) => previousFetch(transportInput(input, endpoint), init)
    globalThis.fetch = ownedFetch
    restoreFetch = () => {
      if (globalThis.fetch !== ownedFetch) throw new Error('web-search-error-fixture: global fetch owner changed before cleanup')
      globalThis.fetch = previousFetch
    }
  },
}
