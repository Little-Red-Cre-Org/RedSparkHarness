/** Native source control uses validated Session RPCs and the selected Connection lifetime. */
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import { SessionId } from '@redspark/rsh-session/types'
import { expect, it, vi } from 'vitest'
import { NativeSessionRpcError } from '../src/native.ts'
import { createNativeSourceControlClient } from '../src/source-control.ts'

const sessionId = SessionId('scm-client')

it('sends the Session id and exact status row over the selected Connection', async () => {
  const change = { path: '中文.txt', originalPath: 'a.txt', group: 'staged', status: 'R' } as const
  const status = { kind: 'git', branch: 'trial', changes: [change], truncated: false }
  const patch = { text: 'rename from a.txt', truncated: false }
  const call = vi.fn<ClientConnectionRpc['call']>()
    .mockResolvedValueOnce({ ok: true, value: status })
    .mockResolvedValueOnce({ ok: true, value: patch })
    .mockResolvedValueOnce({ ok: true, value: { kind: 'unavailable', reason: 'not-repository' } })
  const client = createNativeSourceControlClient({ call }, new AbortController().signal)
  await expect(client.status(sessionId)).resolves.toEqual(status)
  await expect(client.diff(sessionId, change)).resolves.toEqual(patch)
  await expect(client.status(sessionId)).resolves.toEqual({ kind: 'unavailable', reason: 'not-repository' })
  expect(call).toHaveBeenNthCalledWith(1, '/api', 'session/scm/status', { sessionId }, expect.any(AbortSignal))
  expect(call).toHaveBeenNthCalledWith(2, '/api', 'session/scm/diff', { sessionId, change }, expect.any(AbortSignal))
})

it('validates both reply types and projects the Host RPC error', async () => {
  const call = vi.fn<ClientConnectionRpc['call']>()
    .mockResolvedValueOnce({ ok: true, value: { kind: 'git', changes: [{ path: 'file', group: 'unknown' }], truncated: false } })
    .mockResolvedValueOnce({ ok: true, value: { text: 'patch', truncated: 'yes' } })
    .mockResolvedValueOnce({ ok: false, error: { code: 'native/session-scm', message: 'Source control failed.', details: {} } })
  const client = createNativeSourceControlClient({ call }, new AbortController().signal)
  await expect(client.status(sessionId)).rejects.toMatchObject({ name: 'ZodError' })
  await expect(client.diff(sessionId, { path: 'file', group: 'working', status: 'M' })).rejects.toMatchObject({ name: 'ZodError' })
  await expect(client.status(sessionId)).rejects.toBeInstanceOf(NativeSessionRpcError)
})

it.each(['caller', 'installation'] as const)('passes %s cancellation to the transport and rejects late replies', async (source) => {
  const lifetime = new AbortController()
  const caller = new AbortController()
  const call = vi.fn<ClientConnectionRpc['call']>()
    .mockImplementation(async (_channel, _endpoint, _payload, signal) => {
      const controller = source === 'caller' ? caller : lifetime
      controller.abort(new Error('cancelled'))
      expect(signal?.aborted).toBe(true)
      return { ok: true, value: { kind: 'git', changes: [], truncated: false } }
    })
  const client = createNativeSourceControlClient({ call }, lifetime.signal)
  await expect(client.status(sessionId, caller.signal)).rejects.toThrow('cancelled')
  await expect(client.status(sessionId, caller.signal)).rejects.toThrow('cancelled')
  expect(call).toHaveBeenCalledTimes(1)
})
