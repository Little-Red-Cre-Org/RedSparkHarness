/** Authorization frame streaming tolerates old Hosts, uses declared heartbeats, and recovers by reconnecting. */
import { afterEach, expect, it, vi } from 'vitest'
import type { ClientConnectionRpc } from '@redspark/rsh-client-connection/native'
import type { AuthorizationFrame } from '@redspark/rsh-authorization/types'
import { createNativeSessionClient } from '../src/native.ts'

const HEARTBEAT_HEADER = 'X-RSH-Authorization-Heartbeat-Ms'
const KEY = 'llm-pi-ai/openai-codex'
const ATTEMPT = 'synthetic-attempt'
const encoder = new TextEncoder()
const NOTICE: AuthorizationFrame = {
  type: 'notice',
  notice: { message: 'Continue in the synthetic browser', url: 'https://example.invalid/authorize', code: 'SYNTH' },
}
const SETTLED: AuthorizationFrame = { type: 'settled', settlement: 'authorized' }

afterEach(() => { vi.useRealTimers() })

function dataBytes(frame: AuthorizationFrame): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(frame)}\n\n`)
}

function controlledResponse(headers: Record<string, string> = {}, cancelError = false) {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    start(next) { controller = next },
    cancel() {
      if (cancelError) throw new Error('synthetic cancel failure')
      cancelled = true
    },
  })
  return {
    response: new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream', ...headers },
    }),
    enqueue(bytes: Uint8Array) { controller.enqueue(bytes) },
    close() { controller.close() },
    isCancelled: () => cancelled,
  }
}

function rpcWithResponses(
  open: (call: number) => Response | Promise<Response>,
  calls: { readonly endpoint: string }[] = [],
  signals: AbortSignal[] = [],
): ClientConnectionRpc {
  return {
    async call(_channel, endpoint) {
      calls.push({ endpoint })
      return { ok: true, value: undefined }
    },
    async response(_channel, endpoint, _payload, signal) {
      calls.push({ endpoint })
      signals.push(signal)
      return open(signals.length - 1)
    },
  }
}

function observe(promise: Promise<IteratorResult<AuthorizationFrame>>) {
  const state = { done: false, error: undefined as unknown }
  void promise.then(() => { state.done = true }, (error: unknown) => {
    state.done = true
    state.error = error
  })
  return state
}

it('keeps an undeclared old-Host stream open through long waits', async () => {
  vi.useFakeTimers()
  const stream = controlledResponse()
  const signals: AbortSignal[] = []
  const client = createNativeSessionClient(rpcWithResponses(() => stream.response, [], signals), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  const abort = new AbortController()
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, abort.signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    const observed = observe(next)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(observed.done).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    stream.enqueue(dataBytes(NOTICE))
    expect(await next).toEqual({ done: false, value: NOTICE })
    abort.abort()
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
    expect(signals[0]?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    abort.abort()
    await client.close()
  }
})

it('uses raw SSE comment heartbeats to keep a declared-heartbeat stream alive', async () => {
  vi.useFakeTimers()
  const stream = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const client = createNativeSessionClient(rpcWithResponses(() => stream.response), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  const abort = new AbortController()
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, abort.signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    const observed = observe(next)
    await vi.advanceTimersByTimeAsync(0)
    for (let step = 0; step < 4; step++) {
      await vi.advanceTimersByTimeAsync(20)
      expect(observed.done).toBe(false)
      stream.enqueue(encoder.encode(': heartbeat\n\n'))
      await vi.advanceTimersByTimeAsync(0)
    }
    stream.enqueue(dataBytes(NOTICE))
    expect(await next).toEqual({ done: false, value: NOTICE })
    expect(vi.getTimerCount()).toBe(0)
    abort.abort()
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    abort.abort()
    await client.close()
  }
})

it('times out a silent declared-heartbeat stream without cancelling and replays on reconnect', async () => {
  vi.useFakeTimers()
  const first = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const second = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const calls: { readonly endpoint: string }[] = []
  const signals: AbortSignal[] = []
  const client = createNativeSessionClient(rpcWithResponses(
    call => call === 0 ? first.response : second.response, calls, signals,
  ), { maxFollowBufferChars: 1000, authorizationIdleTimeoutMs: 50 })
  try {
    const firstIterator = client.authorizationFrames(KEY, ATTEMPT, new AbortController().signal)[Symbol.asyncIterator]()
    const failure = firstIterator.next().then(() => undefined, (error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(40)
    first.enqueue(new Uint8Array(0))
    await vi.advanceTimersByTimeAsync(10)
    const idleFailure = await failure
    expect(idleFailure).toBeInstanceOf(Error)
    expect((idleFailure as Error).message).toBe('native authorization frames: idle timeout')
    await vi.advanceTimersByTimeAsync(0)
    expect(signals[0]?.aborted).toBe(true)
    expect(first.isCancelled()).toBe(true)
    expect(calls.some(call => call.endpoint === 'authorization/cancel')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    const secondIterator = client.authorizationFrames(KEY, ATTEMPT, new AbortController().signal)[Symbol.asyncIterator]()
    const replayed = secondIterator.next()
    const late = secondIterator.next()
    await vi.advanceTimersByTimeAsync(0)
    second.enqueue(dataBytes(NOTICE))
    second.enqueue(dataBytes(SETTLED))
    expect(await replayed).toEqual({ done: false, value: NOTICE })
    expect(await late).toEqual({ done: false, value: SETTLED })
    expect(await secondIterator.next()).toEqual({ done: true, value: undefined })
    expect(await firstIterator.next()).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    await client.close()
  }
})

it('ends a response that arrives after caller cancellation and cancels its body', async () => {
  const stream = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const pending = Promise.withResolvers<Response>()
  const client = createNativeSessionClient(rpcWithResponses(() => pending.promise), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  const abort = new AbortController()
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, abort.signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await Promise.resolve()
    abort.abort()
    pending.resolve(stream.response)
    expect(await next).toEqual({ done: true, value: undefined })
    expect(stream.isCancelled()).toBe(true)
  } finally {
    abort.abort()
    await client.close()
  }
})

it('ends a null response that arrives after caller cancellation', async () => {
  const pending = Promise.withResolvers<Response>()
  const client = createNativeSessionClient(rpcWithResponses(() => pending.promise), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  const abort = new AbortController()
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, abort.signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await Promise.resolve()
    abort.abort()
    pending.resolve(new Response(null, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    expect(await next).toEqual({ done: true, value: undefined })
  } finally {
    abort.abort()
    await client.close()
  }
})

it('ends silently when the carrier aborts while opening the stream', async () => {
  const client = createNativeSessionClient({
    call: async () => ({ ok: true, value: undefined }),
    response: (_channel, _endpoint, _payload, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('synthetic carrier abort')) }, { once: true })
    }),
  }, { maxFollowBufferChars: 1000 })
  const abort = new AbortController()
  try {
    const next = client.authorizationFrames(KEY, ATTEMPT, abort.signal)[Symbol.asyncIterator]().next()
    await Promise.resolve()
    abort.abort()
    expect(await next).toEqual({ done: true, value: undefined })
  } finally {
    abort.abort()
    await client.close()
  }
})

it('requires a response carrier for authorization frames', async () => {
  const client = createNativeSessionClient({ call: async () => ({ ok: true, value: undefined }) }, {
    maxFollowBufferChars: 1000,
  })
  try {
    await expect(client.authorizationFrames(KEY, ATTEMPT, new AbortController().signal)[Symbol.asyncIterator]().next())
      .rejects.toThrow('selected carrier has no Fetch response operation')
  } finally {
    await client.close()
  }
})

it.each([
  { name: 'HTTP failure', response: () => new Response('nope', { status: 500, headers: { 'content-type': 'text/plain' } }) },
  { name: 'missing body', response: () => new Response(null, { status: 200, headers: { 'content-type': 'text/event-stream' } }) },
  { name: 'non-event-stream', response: () => new Response('data: {}\n\n', {
    status: 200, headers: { 'content-type': 'text/plain' },
  }) },
  { name: 'failing body cancellation', response: () => controlledResponse({ 'content-type': 'text/plain' }, true).response },
])('rejects an invalid authorization response ($name)', async ({ response }) => {
  const client = createNativeSessionClient(rpcWithResponses(() => response()), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, new AbortController().signal)[Symbol.asyncIterator]()
    await expect(iterator.next()).rejects.toThrow('native authorization frames: invalid response HTTP')
  } finally {
    await client.close()
  }
})

it('ends cleanly when the Host closes before a settlement frame', async () => {
  vi.useFakeTimers()
  const stream = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const client = createNativeSessionClient(rpcWithResponses(() => stream.response), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, new AbortController().signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await vi.advanceTimersByTimeAsync(0)
    stream.close()
    expect(await next).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    await client.close()
  }
})

it('ends a paused subscriber when the caller aborts before the next read', async () => {
  vi.useFakeTimers()
  const stream = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const client = createNativeSessionClient(rpcWithResponses(() => stream.response), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  const abort = new AbortController()
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, abort.signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await vi.advanceTimersByTimeAsync(0)
    stream.enqueue(dataBytes(NOTICE))
    expect(await next).toEqual({ done: false, value: NOTICE })
    abort.abort()
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    abort.abort()
    await client.close()
  }
})

it('does not time out a paused subscriber while heartbeats and frames are buffered', async () => {
  vi.useFakeTimers()
  const stream = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const client = createNativeSessionClient(rpcWithResponses(() => stream.response), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, new AbortController().signal)[Symbol.asyncIterator]()
    const first = iterator.next()
    await vi.advanceTimersByTimeAsync(0)
    stream.enqueue(dataBytes(NOTICE))
    expect(await first).toEqual({ done: false, value: NOTICE })

    stream.enqueue(encoder.encode(': heartbeat\n\n'))
    stream.enqueue(dataBytes(SETTLED))
    await vi.advanceTimersByTimeAsync(200)
    expect(await iterator.next()).toEqual({ done: false, value: SETTLED })
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    await client.close()
  }
})

it('ends a subscriber on caller cancellation and ignores pre-aborted reads', async () => {
  vi.useFakeTimers()
  const stream = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const calls: { readonly endpoint: string }[] = []
  const client = createNativeSessionClient(rpcWithResponses(() => stream.response, calls), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  const abort = new AbortController()
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, abort.signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(10)
    abort.abort()
    expect(await next).toEqual({ done: true, value: undefined })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(stream.isCancelled()).toBe(true)

    const before = calls.length
    const preAborted = client.authorizationFrames(KEY, ATTEMPT, AbortSignal.abort())[Symbol.asyncIterator]()
    expect(await preAborted.next()).toEqual({ done: true, value: undefined })
    expect(calls).toHaveLength(before)
  } finally {
    abort.abort()
    await client.close()
  }
})

it('closes after a settled frame without waiting for the Host to end the stream', async () => {
  vi.useFakeTimers()
  const stream = controlledResponse({ [HEARTBEAT_HEADER]: '10' })
  const client = createNativeSessionClient(rpcWithResponses(() => stream.response), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, new AbortController().signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await vi.advanceTimersByTimeAsync(0)
    stream.enqueue(dataBytes(SETTLED))
    expect(await next).toEqual({ done: false, value: SETTLED })
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
    await vi.advanceTimersByTimeAsync(0)
    expect(stream.isCancelled()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    await client.close()
  }
})

it.each([
  { header: 'not-a-number', error: 'native authorization frames: invalid heartbeat header' },
  { header: '50', error: 'native authorization frames: heartbeat interval must be shorter than the idle timeout' },
])('rejects a malformed or incompatible heartbeat header ($header)', async ({ header, error }) => {
  vi.useFakeTimers()
  const stream = controlledResponse({ [HEARTBEAT_HEADER]: header })
  const client = createNativeSessionClient(rpcWithResponses(() => stream.response), {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 50,
  })
  try {
    const iterator = client.authorizationFrames(KEY, ATTEMPT, new AbortController().signal)[Symbol.asyncIterator]()
    const next = iterator.next()
    await expect(next).rejects.toThrow(error)
    expect(stream.isCancelled()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    await client.close()
  }
})

it('rejects an invalid authorization idle timeout at construction', () => {
  const rpc = rpcWithResponses(() => controlledResponse().response)
  expect(() => createNativeSessionClient(rpc, {
    maxFollowBufferChars: 1000,
    authorizationIdleTimeoutMs: 0,
  })).toThrow('invalid authorization idle timeout')
})
