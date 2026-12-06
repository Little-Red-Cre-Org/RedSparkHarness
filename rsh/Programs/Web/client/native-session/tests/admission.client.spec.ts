/** A replaced Client attachment cannot revoke the same Host admission from its successor. */
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import { SessionId } from '@redspark/rsh-session/types'
import { expect, it, vi } from 'vitest'
import { createNativeSessionClient, type NativeWebHumanId } from '../src/native.ts'

it('keeps human input admitted when an older detach finishes after reattaching the same Host turn', async () => {
  const sessionId = SessionId('reattach')
  const admissionId = 'host-turn'
  const humanId = 'approval' as NativeWebHumanId
  const waiterFor = () => ({
    ready: Promise.withResolvers<undefined>(),
    reply: Promise.withResolvers<Awaited<ReturnType<ClientConnectionRpc['call']>>>(),
  })
  const waiters = [waiterFor(), waiterFor()] as const
  let nextWaiter = 0
  const call = vi.fn<ClientConnectionRpc['call']>().mockImplementation(async (_channel, endpoint) => {
    if (endpoint === 'session/attach') return { ok: true, value: { admissionId } }
    if (endpoint === 'session/answer-human') return { ok: true, value: { answered: true } }
    if (endpoint !== 'session/await') throw new Error(`Unexpected RPC ${endpoint}`)
    const waiter = waiters[nextWaiter++]
    if (waiter === undefined) throw new Error('Unexpected settlement waiter')
    waiter.ready.resolve(undefined)
    return waiter.reply.promise
  })
  const client = createNativeSessionClient({
    call,
    response: async (_channel, _endpoint, _payload, signal) => {
      signal?.throwIfAborted()
      const frames = [
        { type: 'baseline', sessionId, fromSeq: -1, throughSeq: -1 }, { type: 'settled' },
      ]
      return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } })
    },
  }, { maxFollowBufferChars: 1_024 })
  const firstDetach = new AbortController()
  const turn = { ok: true as const, value: { exitCode: 0 } }
  let latest: ReturnType<typeof client.attach> | undefined
  try {
    const first = client.attach(sessionId, -1, () => {}, undefined, undefined, firstDetach.signal)
    void first.catch(() => undefined)
    await waiters[0].ready.promise
    firstDetach.abort(new Error('old view detached'))
    latest = client.attach(sessionId, -1, () => {})
    void latest.catch(() => undefined)
    await waiters[1].ready.promise
    waiters[0].reply.reject(new Error('old carrier ended'))
    await expect(first).rejects.toThrow('old view detached')
    const answer = { kind: 'approval', outcome: 'allowed-once' } as const
    await client.answerHuman(sessionId, humanId, answer)
    expect(call).toHaveBeenCalledWith('/api', 'session/answer-human', { sessionId, admissionId, id: humanId, answer }, expect.any(AbortSignal))
  } finally {
    for (const waiter of waiters) waiter.reply.resolve(turn)
    await client.close()
  }
  await expect(latest).resolves.toEqual({ exitCode: 0 })
})
