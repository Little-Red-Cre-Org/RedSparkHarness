import { expect, it, vi } from 'vitest'
import { deepseekApiBalance } from '../src/deepseek-api-balance.ts'

const key = async () => ({ status: 'ready' as const, key: 'fixture-api-key' })

it('reads decimal wallets using the Host key at the fixed official API origin', async () => {
  const transport = vi.fn<typeof fetch>(async () => Response.json({
    balance_infos: [{ currency: 'CNY', total_balance: '12.34' }, { currency: 'USD', total_balance: '0.01' }],
  }))
  const signal = new AbortController().signal
  await expect(deepseekApiBalance(key, signal, transport)).resolves.toEqual({
    status: 'ready', wallets: [{ currency: 'CNY', balance: '12.34' }, { currency: 'USD', balance: '0.01' }], bonusWallets: [],
  })
  expect(transport).toHaveBeenCalledWith('https://api.deepseek.com/user/balance', expect.objectContaining({
    headers: { Authorization: 'Bearer fixture-api-key' }, redirect: 'error',
  }))
  transport.mockClear()
  for (const status of ['signed-out', 'unsupported'] as const) {
    await expect(deepseekApiBalance(async () => ({ status }), signal, transport)).resolves.toEqual({ status })
  }
  expect(transport).not.toHaveBeenCalled()
})

it('contains denied, oversized, and malformed provider responses', async () => {
  const signal = new AbortController().signal
  for (const response of [new Response('denied', { status: 401 }), new Response(null, { status: 204 }),
    Response.json(null), new Response('x'.repeat(32_769)),
    Response.json({ balance_infos: [{ currency: 'CNY', total_balance: 'oops' }] })]) {
    await expect(deepseekApiBalance(key, signal, async () => response)).resolves.toEqual({ status: 'failed' })
  }
})

it('cancels before submitting a key when the owner has disconnected', async () => {
  const controller = new AbortController()
  const reason = new Error('fixture cancellation')
  const transport = vi.fn<typeof fetch>()
  controller.abort(reason)
  await expect(deepseekApiBalance(key, controller.signal, transport)).rejects.toBe(reason)
  expect(transport).not.toHaveBeenCalled()
})
