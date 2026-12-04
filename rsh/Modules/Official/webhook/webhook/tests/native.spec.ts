/** Trusted-rule admission and disposal through the Native Webhook registry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@redspark/rsh-brand'
import type { NativeRootRouteId } from '@redspark/rsh-native-session-execution/root-route'
import type { NativeRootExecutionOperations } from '@redspark/rsh-native-session-execution'
import { NativeWebhookRuleRegistry } from '../src/native.ts'
import { WebhookDeliveryId, WebhookRuleId, WebhookSourceId } from '../src/definition.ts'
import type { VerifiedWebhookDelivery } from '../src/types.ts'

const route = brandString<NativeRootRouteId>('root')
const registries: NativeWebhookRuleRegistry[] = []

afterEach(async () => {
  await Promise.all(registries.splice(0).map(registry => registry.close()))
})

function boot(): NativeWebhookRuleRegistry {
  // These rules return null. Only the root route lookup is admitted by the fixture.
  const root = { resolve: (id: NativeRootRouteId) => ({ id }) } as NativeRootExecutionOperations
  const registry = new NativeWebhookRuleRegistry(root, undefined!, undefined!, undefined!)
  registries.push(registry)
  return registry
}

function delivery() {
  return {
    kind: 'fixture', source: WebhookSourceId('primary'), deliveryId: WebhookDeliveryId('delivery-1'),
    event: { nested: { value: 1 } }, receivedAt: 1,
  } satisfies VerifiedWebhookDelivery<'fixture'>
}

describe('trusted Native Webhook rules', () => {
  it('passes each matching rule a detached delivery and handles a repeated delivery independently', async () => {
    const registry = boot()
    const handler = vi.fn((_delivery: VerifiedWebhookDelivery) => null)
    registry.register({ id: WebhookRuleId('matching'), kind: 'fixture', run: handler })
    const unrelated = vi.fn(() => null)
    registry.register({ id: WebhookRuleId('unrelated'), kind: 'other', run: unrelated })

    const original = delivery()
    const pending = registry.dispatch(original, route)
    original.event.nested.value = 2
    await pending
    await registry.dispatch(original, route)

    expect(handler).toHaveBeenCalledTimes(2)
    const first = handler.mock.calls[0]?.[0]
    expect(first?.event).toEqual({ nested: { value: 1 } })
    expect(Object.isFrozen(first?.event)).toBe(true)
    expect(unrelated).not.toHaveBeenCalled()
  })

  it('refuses malformed deliveries and duplicate rule registrations', async () => {
    const registry = boot()
    const rule = { id: WebhookRuleId('rule'), kind: 'fixture', run: vi.fn(() => null) }
    registry.register(rule)
    expect(() => registry.register(rule)).toThrow('already registered')
    await expect(registry.dispatch({ ...delivery(), receivedAt: -1 }, route)).rejects.toThrow('invalid verified delivery')
    expect(rule.run).not.toHaveBeenCalled()
  })

  it('withdraws a rule, cancels its callback and waits for the callback to finish', async () => {
    const registry = boot()
    const started = Promise.withResolvers<AbortSignal>()
    const finish = Promise.withResolvers<null>()
    const run = vi.fn((_delivery: VerifiedWebhookDelivery, signal: AbortSignal) => {
      started.resolve(signal)
      return finish.promise
    })
    const remove = registry.register({ id: WebhookRuleId('rule'), kind: 'fixture', run })
    const active = registry.dispatch(delivery(), route)
    const rejection = expect(active).rejects.toThrow('trusted rule dispatch failed')
    const signal = await started.promise
    let disposed = false
    const released = remove().then(() => { disposed = true })
    try {
      expect(signal.aborted).toBe(true)
      await registry.dispatch(delivery(), route)
      expect(run).toHaveBeenCalledTimes(1)
      expect(disposed).toBe(false)
    } finally {
      finish.resolve(null)
      await released
      await rejection
    }
  })
})
