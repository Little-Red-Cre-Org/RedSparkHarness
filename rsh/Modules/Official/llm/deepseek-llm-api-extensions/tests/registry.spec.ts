import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin, type NativeDeepSeekLlmApiExtensions } from '../src/native.ts'

declare module '@redspark/rsh-deepseek-llm-api-extensions/types' {
  interface DeepSeekLlmApiExtensionMap {
    test_alpha: { readonly value: string }
    test_beta: number[]
  }
}

const hosts: NativeHost[] = []
const SIGNAL = new AbortController().signal

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

async function harness() {
  const scope = new NativeScope()
  let registry: NativeDeepSeekLlmApiExtensions | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'test-deepseek-fields', targets: ['host'], requires: ['deepseekLlmApiExtensions'], provides: [],
    resolve: () => (context) => { registry = context.require('deepseekLlmApiExtensions') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (registry === undefined) throw new Error('missing Native request extension registry')
  return { scope, registry }
}

describe('Native DeepSeek request extensions', () => {
  it('prepares detached fields and accepts every provider exactly once', async () => {
    const { registry, scope } = await harness()
    const first = vi.fn()
    const second = vi.fn()
    const mutable = { value: 'original' }
    registry.register(scope, 'test_alpha', {
      prepare: () => ({
        value: mutable,
        accept: first,
      }),
    })
    registry.register(scope, 'test_beta', {
      prepare: async request => ({
        value: [request.body.messages === undefined ? 0 : 1],
        accept: async () => { second() },
      }),
    })

    const prepared = await registry.prepare(scope, { body: { messages: [] }, signal: SIGNAL, sessionId: 's' })
    mutable.value = 'changed'
    expect(prepared.fields).toEqual({ test_alpha: { value: 'original' }, test_beta: [1] })
    expect(Object.isFrozen(prepared.fields)).toBe(true)
    expect(Object.isFrozen(prepared.fields.test_alpha)).toBe(true)

    await Promise.all([prepared.accept(), prepared.accept()])
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('preserves the prepared result as an acceptance method receiver', async () => {
    const { registry, scope } = await harness()
    const result = {
      value: { value: 'receiver' },
      accepted: 0,
      accept(): void {
        this.accepted += 1
      },
    }
    registry.register(scope, 'test_alpha', { prepare: () => result })

    const prepared = await registry.prepare(scope, { body: {}, signal: SIGNAL })
    await prepared.accept()
    expect(result.accepted).toBe(1)
  })

  it('rejects duplicate fields and releases ownership when the registration is disposed', async () => {
    const { registry, scope } = await harness()
    const dispose = registry.register(scope, 'test_alpha', {
      prepare: () => ({ value: { value: 'one' } }),
    })
    expect(() => registry.register(scope, 'test_alpha', {
      prepare: () => ({ value: { value: 'two' } }),
    })).toThrow(/duplicate contribution test_alpha/)

    dispose()
    registry.register(scope, 'test_alpha', {
      prepare: () => ({ value: { value: 'replacement' } }),
    })
    await expect(registry.prepare(scope, { body: {}, signal: SIGNAL }))
      .resolves.toMatchObject({ fields: { test_alpha: { value: 'replacement' } } })
  })

  it('settles every acceptance callback before reporting one or several failures', async () => {
    const { registry, scope } = await harness()
    const later = vi.fn()
    registry.register(scope, 'test_alpha', {
      prepare: () => ({
        value: { value: 'x' },
        accept: () => { throw new Error('alpha failed') },
      }),
    })
    registry.register(scope, 'test_beta', {
      prepare: () => ({
        value: [2],
        accept: () => { later(); throw new Error('beta failed') },
      }),
    })
    const prepared = await registry.prepare(scope, { body: {}, signal: SIGNAL })
    await expect(prepared.accept()).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: 'alpha failed' }), expect.objectContaining({ message: 'beta failed' })],
    })
    expect(later).toHaveBeenCalledOnce()
  })

  it('reports a single acceptance failure verbatim and omits an undefined contribution', async () => {
    const { registry, scope } = await harness()
    const failure = new Error('single failure')
    registry.register(scope, 'test_alpha', {
      prepare: () => ({ value: { value: 'x' }, accept: () => { throw failure } }),
    })
    registry.register(scope, 'test_beta', { prepare: () => undefined })
    const prepared = await registry.prepare(scope, { body: {}, signal: SIGNAL })
    expect(prepared.fields).toEqual({ test_alpha: { value: 'x' } })
    await expect(prepared.accept()).rejects.toBe(failure)
  })

  it('rejects invalid field names and preparation failures before returning fields', async () => {
    const { registry, scope } = await harness()
    expect(() => registry.register(scope, '' as 'test_alpha', {
      prepare: () => ({ value: { value: 'x' } }),
    })).toThrow(/non-blank trimmed/)
    registry.register(scope, 'test_alpha', {
      prepare: () => { throw new Error('prepare failed') },
    })
    await expect(registry.prepare(scope, { body: {}, signal: SIGNAL })).rejects.toThrow('prepare failed')
  })

  it('stops waiting for a provider that ignores request cancellation', async () => {
    const { registry, scope } = await harness()
    const controller = new AbortController()
    const started = Promise.withResolvers<undefined>()
    registry.register(scope, 'test_alpha', {
      prepare: () => {
        started.resolve(undefined)
        return new Promise(() => {})
      },
    })

    const pending = registry.prepare(scope, {
      body: {},
      signal: controller.signal,
    })
    await started.promise
    controller.abort(new Error('cancelled during extension preparation'))
    await expect(pending).rejects.toBe(controller.signal.reason)
  }, 500)
})
