import { createNativeHostConnectionRegistry } from '@redspark/rsh-client-connection/native-host'
import { bridge } from '@redspark/rsh-client-connection/native-http-bridge'
import { listenNativeHttpHost } from '@redspark/rsh-native-web-assets'
import { expect, it, vi } from 'vitest'

it('authenticates shared and dedicated RPC routes on the Native HTTP listener', async () => {
  const maxRequestBodyBytes = 256
  const registry = await createNativeHostConnectionRegistry({}, {
    async modifyRecord(_key, mutate) { return mutate(undefined) },
  }, { maxRequestBodyBytes })
  const host = await listenNativeHttpHost(registry, {
    requestBodyMode: () => 'buffered',
    fetch: async () => new Response('native page', { status: 404 }),
  }, bridge, { port: 0, maxRequestBodyBytes })

  try {
    const payload = { input: 'ping' }
    const envelope = { type: 'client-request', rpcId: 'rp1', method: 'probe', payload }
    const post = (path: string, cookie?: string, origin?: string): Promise<Response> => fetch(new URL(path, host.url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cookie === undefined ? {} : { cookie }),
        ...(origin === undefined ? {} : { origin }),
      },
      body: JSON.stringify(envelope),
    })
    const endpoint = vi.fn(async (_endpoint: string, value: unknown) => ({ ok: true as const, value }))
    const shared = host.connection.rpc.intercept('/api', name => name === 'probe', endpoint)
    const dedicated = host.connection.rpc.handle('/private-rpc', endpoint)

    expect((await post('api/probe')).status).toBe(401)
    expect((await post('private-rpc/probe')).status).toBe(401)
    expect(endpoint).not.toHaveBeenCalled()

    const token = await fetch(host.connection.authenticatedUrl(host.url), { redirect: 'manual' })
    expect(token.status).toBe(303)
    const cookie = token.headers.get('set-cookie')?.split(';', 1)[0]
    if (cookie === undefined) throw new Error('Native launch did not deliver the browser session cookie')
    await token.body?.cancel()

    expect((await post('api/probe', cookie, 'https://other.invalid')).status).toBe(403)
    expect(endpoint).not.toHaveBeenCalled()
    for (const path of ['api/probe', 'private-rpc/probe']) {
      const response = await post(path, cookie)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        type: 'server-response', rpcId: envelope.rpcId, result: { ok: true, value: payload },
      })
    }
    expect(endpoint).toHaveBeenCalledTimes(2)

    const oversized = await fetch(new URL('api/probe', host.url), {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ ...envelope, payload: 'x'.repeat(maxRequestBodyBytes) }),
    })
    expect(oversized.status).toBe(413)
    expect(endpoint).toHaveBeenCalledTimes(2)
    await oversized.body?.cancel()

    await shared()
    await dedicated()
    expect((await post('api/probe', cookie)).status).toBe(404)
    expect((await post('private-rpc/probe', cookie)).status).toBe(404)
  } finally {
    await host.close()
  }
})
