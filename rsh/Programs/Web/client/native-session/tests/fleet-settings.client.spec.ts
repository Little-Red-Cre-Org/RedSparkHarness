/** Fleet settings reads and writes use the Session RPC and reject a global clear. */
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import { SessionId } from '@redspark/rsh-session/types'
import { expect, it, vi } from 'vitest'
import { createNativeSessionClient } from '../src/native.ts'

const sessionId = SessionId('fleet-root')
const defaults = { maxLayers: 4, maxAgents: 4, allowManagement: true }
const override = { maxLayers: 2, maxAgents: 1, allowManagement: false }

it('reads global and Session Fleet settings, including optional override and archive ids', async () => {
  const call = vi.fn<ClientConnectionRpc['call']>()
    .mockResolvedValueOnce({ ok: true, value: { defaults, active: 0 } })
    .mockResolvedValueOnce({ ok: true, value: { defaults, override, active: 2, archived: [sessionId] } })
  const client = createNativeSessionClient({ call }, { maxFollowBufferChars: 1000 })
  try {
    await expect(client.fleetSettings(undefined)).resolves.toEqual({ defaults, active: 0 })
    await expect(client.fleetSettings(sessionId)).resolves.toEqual({
      defaults, override, active: 2, archived: [sessionId],
    })
    expect(call).toHaveBeenNthCalledWith(1, '/api', 'fleet/settings', {}, expect.any(AbortSignal))
    expect(call).toHaveBeenNthCalledWith(2, '/api', 'fleet/settings', { sessionId }, expect.any(AbortSignal))
  } finally {
    await client.close()
  }
})

it('updates a global override, clears a Session override, and refuses to clear defaults', async () => {
  const call = vi.fn<ClientConnectionRpc['call']>()
    .mockResolvedValueOnce({ ok: true, value: { defaults: override, active: 1 } })
    .mockResolvedValueOnce({ ok: true, value: { defaults, active: 0, archived: [] } })
  const client = createNativeSessionClient({ call }, { maxFollowBufferChars: 1000 })
  try {
    await expect(client.fleetSettingsUpdate(undefined, override)).resolves.toEqual({ defaults: override, active: 1 })
    await expect(client.fleetSettingsUpdate(sessionId, null)).resolves.toEqual({ defaults, active: 0, archived: [] })
    expect(call).toHaveBeenNthCalledWith(1, '/api', 'fleet/settings-update', { settings: override }, expect.any(AbortSignal))
    expect(call).toHaveBeenNthCalledWith(2, '/api', 'fleet/settings-update', { sessionId, settings: null }, expect.any(AbortSignal))
    expect(() => client.fleetSettingsUpdate(undefined, null)).toThrow('Fleet defaults cannot be cleared')
    expect(() => client.fleetSettingsUpdate(sessionId, { ...override, maxLayers: 9 })).toThrow(/Too big/u)
  } finally {
    await client.close()
  }
})
