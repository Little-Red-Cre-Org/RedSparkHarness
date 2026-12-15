/** Allowlisted browser operations for native credential authorization. */
import { z } from 'zod'
import { credentialKey, parseCredentialKey, type CredentialKey, type NativeCredentials } from '@redspark/rsh-credentials/native'
import type { AuthorizationFrame, AuthorizationPromptId, NativeAuthorization, NativeAuthorizationAttempt } from '@redspark/rsh-authorization/native'
import { AuthorizationError } from '@redspark/rsh-authorization/native'
import type { ConnectionRpcResult } from '@redspark/rsh-client-connection/native-host'
import type { NativeAccounts } from '@redspark/rsh-llm-pi-ai/native'

const listRequest = z.strictObject({})
const beginRequest = z.strictObject({ key: z.string(), method: z.string().optional() })
const answerRequest = z.strictObject({
  key: z.string(), attemptId: z.string(), promptId: z.string(), value: z.string(),
})
const declineRequest = z.strictObject({ key: z.string(), attemptId: z.string(), promptId: z.string() })
const cancelRequest = z.strictObject({ key: z.string(), attemptId: z.string() })
const accountsListRequest = z.strictObject({})
const accountKeyRequest = z.strictObject({ key: z.string() })
const AUTHORIZATION_HEARTBEAT_HEADER = 'X-RSH-Authorization-Heartbeat-Ms'

/** Restrict browser authorization to configured credential keys and safe flow metadata. */
export class NativeWebAuthorization {
  /**
   * @param providers - selected authorization and credential providers.
   * @param keys - credential keys the browser may authorize.
   * @param lifetime - plugin installation cancellation.
   * @param heartbeatMs - interval between transport-only SSE comments while waiting for frames.
   */
  constructor(
    private readonly providers: { authorization: NativeAuthorization; credentials: NativeCredentials } | undefined,
    private readonly keys: readonly CredentialKey[],
    private readonly lifetime: AbortSignal,
    private readonly heartbeatMs: number,
  ) {}

  /** Handle one authenticated authorization RPC request.
   * @param endpoint - authorization RPC endpoint.
   * @param payload - unknown request fields.
   * @returns safe flow metadata or a command acknowledgement, wrapped in a Connection result.
   */
  async handle(endpoint: string, payload: unknown): Promise<ConnectionRpcResult<unknown>> {
    try {
      if (endpoint === 'authorization/list') {
        listRequest.parse(payload)
        const providers = this.providers
        if (providers === undefined) return { ok: true, value: [] }
        const entries = providers.authorization.list().filter(entry => this.keys.includes(entry.key))
        return { ok: true, value: await Promise.all(entries.map(async (entry) => {
          const record = await providers.credentials.describeRecord(entry.key)
          const attemptId = providers.authorization.current(entry.key)?.id
          return { key: entry.key, label: entry.label, methods: entry.methods, configured: record.configured,
            writable: record.writable, ...(attemptId === undefined ? {} : { attemptId }) }
        })) }
      }
      if (endpoint === 'authorization/begin') {
        const request = beginRequest.parse(payload)
        const key = this.requireKey(request.key)
        const attempt = this.requireAuthorization().begin({ key, ...(request.method === undefined ? {} : { method: request.method }) })
        return { ok: true, value: { attemptId: attempt.id } }
      }
      if (endpoint === 'authorization/answer') {
        const request = answerRequest.parse(payload)
        const attempt = this.requireAttempt(request.key, request.attemptId)
        attempt.answer(request.promptId as AuthorizationPromptId, request.value)
        return { ok: true, value: { answered: true } }
      }
      if (endpoint === 'authorization/decline') {
        const request = declineRequest.parse(payload)
        const attempt = this.requireAttempt(request.key, request.attemptId)
        attempt.decline(request.promptId as AuthorizationPromptId)
        return { ok: true, value: { declined: true } }
      }
      if (endpoint === 'authorization/cancel') {
        const request = cancelRequest.parse(payload)
        const attempt = this.requireAttempt(request.key, request.attemptId)
        await attempt.cancel()
        return { ok: true, value: { cancelled: true } }
      }
      throw new Error(`native authorization: unsupported endpoint "${endpoint}"`)
    } catch (error: unknown) {
      return { ok: false, error: { code: 'native/authorization', message: 'Authorization request failed.',
        details: error instanceof AuthorizationError ? { authorizationCode: error.code } : {} } }
    }
  }

  /** Stream replayable, secret-free frames for one current attempt.
   * @param request - authenticated Fetch request.
   * @returns an SSE response, or 409 when the requested attempt is unavailable.
   */
  async frames(request: Request): Promise<Response> {
    const body = z.strictObject({ key: z.string(), attemptId: z.string() }).parse(await request.json())
    let attempt: NativeAuthorizationAttempt
    try { attempt = this.requireAttempt(body.key, body.attemptId) }
    catch { return new Response('native authorization: unavailable attempt', { status: 409 }) }
    const stop = new AbortController()
    const signal = AbortSignal.any([request.signal, this.lifetime, stop.signal])
    const iterator = attempt.frames(signal)[Symbol.asyncIterator]()
    const encoder = new TextEncoder()
    const heartbeatMs = this.heartbeatMs
    type PendingFrame =
      | { readonly kind: 'frame'; readonly frame: IteratorResult<AuthorizationFrame> }
      | { readonly kind: 'error'; readonly error: unknown }
    let pending: PendingFrame | undefined
    let readActive = false
    let wakeWait: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let closed = false
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
    const isClosed = (): boolean => closed
    const disarm = (): void => {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
    }
    const wake = (): void => {
      const current = wakeWait
      wakeWait = undefined
      current?.()
    }
    const startRead = (): void => {
      if (readActive || pending !== undefined) return
      readActive = true
      void iterator.next().then((frame) => {
        readActive = false
        pending = { kind: 'frame', frame }
        wake()
      }, (error: unknown) => {
        readActive = false
        pending = { kind: 'error', error }
        wake()
      })
    }
    const onAbort = (): void => {
      closed = true
      disarm()
      signal.removeEventListener('abort', onAbort)
      wake()
      streamController?.close()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
        if (signal.aborted) onAbort()
      },
      async pull(controller) {
        for (;;) {
          startRead()
          if (pending !== undefined) {
            const outcome = pending
            pending = undefined
            if (outcome.kind === 'error') {
              closed = true
              disarm()
              signal.removeEventListener('abort', onAbort)
              wake()
              controller.error(outcome.error)
              return
            }
            if (outcome.frame.done) {
              closed = true
              disarm()
              signal.removeEventListener('abort', onAbort)
              wake()
              controller.close()
              await iterator.return?.()
              return
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(outcome.frame.value)}\n\n`))
            if (outcome.frame.value.type === 'settled') {
              closed = true
              disarm()
              signal.removeEventListener('abort', onAbort)
              wake()
              controller.close()
              await iterator.return?.()
            }
            return
          }
          const event = await new Promise<'ready' | 'heartbeat'>((resolve) => {
            const finish = (result: 'ready' | 'heartbeat'): void => {
              disarm()
              if (wakeWait === ready) wakeWait = undefined
              resolve(result)
            }
            const ready = (): void => { finish('ready') }
            wakeWait = ready
            timer = setTimeout(() => {
              timer = undefined
              finish('heartbeat')
            }, heartbeatMs)
          })
          if (isClosed()) return
          if (event === 'heartbeat') {
            controller.enqueue(encoder.encode(': heartbeat\n\n'))
            return
          }
        }
      },
      async cancel() {
        closed = true
        disarm()
        signal.removeEventListener('abort', onAbort)
        wake()
        stop.abort()
        await iterator.return?.()
      },
    }, { highWaterMark: 0 })
    return new Response(stream, { headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      [AUTHORIZATION_HEARTBEAT_HEADER]: String(heartbeatMs),
    } })
  }

  private requireKey(value: string): CredentialKey {
    const key = parseCredentialKey(value)
    if (!this.keys.includes(key)) throw new Error('native authorization: credential key is not allowlisted')
    return key
  }

  private requireAuthorization(): NativeAuthorization {
    if (this.providers === undefined) throw new Error('native authorization: provider is unavailable')
    return this.providers.authorization
  }

  private requireAttempt(keyValue: string, attemptId: string) {
    const key = this.requireKey(keyValue)
    const attempt = this.requireAuthorization().current(key)
    if (attempt?.id !== attemptId) throw new Error('native authorization: unavailable attempt')
    return attempt
  }
}

/** Allowlisted browser operations for account metadata and usage. */
export class NativeWebAccounts {
  /**
   * @param accounts - selected account provider, when installed.
   * @param keys - credential keys the browser may address.
   */
  constructor(
    private readonly accounts: NativeAccounts | undefined,
    private readonly keys: readonly CredentialKey[],
  ) {}

  /** Handle one authenticated account RPC request.
   * @param endpoint - account RPC endpoint.
   * @param payload - unknown request fields.
   * @param signal - caller cancellation.
   * @returns a safe account result or command acknowledgement.
   */
  async handle(endpoint: string, payload: unknown, signal?: AbortSignal): Promise<ConnectionRpcResult<unknown>> {
    try {
      if (endpoint === 'accounts/list') {
        accountsListRequest.parse(payload)
        const entries = await this.accounts?.list(signal) ?? []
        return { ok: true, value: entries.filter(entry => this.keys.includes(entry.key)) }
      }
      if (endpoint === 'accounts/deepseek-api-balance') {
        accountsListRequest.parse(payload)
        if (!this.keys.includes(credentialKey('deepseek-account', 'default'))) throw new Error('DeepSeek balances are not allowlisted')
        const value = await this.accounts?.deepseekApiBalance?.(signal) ?? { status: 'unsupported' }
        return { ok: true, value }
      }
      const { key: rawKey } = accountKeyRequest.parse(payload)
      const key = parseCredentialKey(rawKey)
      if (!this.keys.includes(key)) throw new Error('account key is not allowlisted')
      if (endpoint === 'accounts/usage') {
        return { ok: true, value: this.accounts === undefined ? { status: 'unsupported' } : await this.accounts.usage(key, signal) }
      }
      if (endpoint === 'accounts/balance') {
        return { ok: true, value: this.accounts === undefined ? { status: 'unsupported' } : await this.accounts.balance(key, signal) }
      }
      if (endpoint === 'accounts/sign-out') {
        await this.accounts?.signOut(key, signal)
        return { ok: true, value: { updated: true } }
      }
      throw new Error('unsupported endpoint')
    } catch {
      return { ok: false, error: { code: 'native/accounts', message: 'Account request failed.', details: {} } }
    }
  }
}
