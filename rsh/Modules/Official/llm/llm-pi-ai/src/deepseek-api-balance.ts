/** Read wallet balances at DeepSeek's official API origin. */
import type { AccountBalance } from './accounts.ts'

/** Official origin shared by credential selection and the balance request. */
export const DEEPSEEK_API_ORIGIN = 'https://api.deepseek.com'

/** Availability of a credential scoped to the official DeepSeek API. */
export type DeepSeekApiCredential = { status: 'ready'; key: string } | { status: 'signed-out' | 'unsupported' }

function walletsFrom(payload: unknown): Extract<AccountBalance, { status: 'ready' }>['wallets'] | undefined {
  if (payload === null || typeof payload !== 'object' || !('balance_infos' in payload)
    || !Array.isArray(payload.balance_infos) || payload.balance_infos.length > 8) return undefined
  const raw: readonly unknown[] = payload.balance_infos
  const wallets: { currency: 'CNY' | 'USD'; balance: string }[] = []
  for (const value of raw) {
    if (value === null || typeof value !== 'object' || !('currency' in value) || !('total_balance' in value)
      || value.currency !== 'CNY' && value.currency !== 'USD' || typeof value.total_balance !== 'string'
      || !/^-?\d+(?:\.\d+)?$/u.test(value.total_balance)) return undefined
    wallets.push({ currency: value.currency, balance: value.total_balance })
  }
  return wallets
}

const maximumBytes = 32_768

/**
 * Fetch balances with an API key already resolved by the Host.
 * @param resolveApiKey - selected official-route credential resolver.
 * @param signal - caller and installation cancellation.
 * @param transport - fetch implementation used to read the official origin.
 * @returns detached balances or a safe failure status.
 */
export async function deepseekApiBalance(
  resolveApiKey: (signal: AbortSignal) => Promise<DeepSeekApiCredential>, signal: AbortSignal, transport = globalThis.fetch,
): Promise<AccountBalance> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  try {
    const credential = await resolveApiKey(requestSignal)
    requestSignal.throwIfAborted()
    if (credential.status !== 'ready') return credential
    const response = await transport(`${DEEPSEEK_API_ORIGIN}/user/balance`, {
      headers: { Authorization: `Bearer ${credential.key}` },
      redirect: 'error', signal: requestSignal,
    })
    if (!response.ok || response.body === null) {
      await response.body?.cancel()
      return { status: 'failed' }
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let bytes = 0
    let text = ''
    try {
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        bytes += next.value.byteLength
        if (bytes > maximumBytes) return { status: 'failed' }
        text += decoder.decode(next.value, { stream: true })
      }
      text += decoder.decode()
    } finally {
      try { await reader.cancel() } finally { reader.releaseLock() }
    }
    const wallets = walletsFrom(JSON.parse(text))
    return wallets === undefined ? { status: 'failed' } : { status: 'ready', wallets, bonusWallets: [] }
  } catch {
    signal.throwIfAborted()
    return { status: 'failed' }
  }
}
