/** Native domain Provider uses the shared validated facility and post-durability change facts. */
import { z } from 'zod'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-storage/native'
import { DomainFacilityCore, type DomainFacilityConfiguration } from './facility.ts'
import type { DomainChanged } from './event-types.ts'

import { registerInvariant } from './invariant.ts'

export * from './index.ts'

/**
 * Resolve the explicit default backend and per-domain routes before activation.
 * @param input - untrusted profile configuration.
 * @returns immutable validated routes; selected backend references are checked during activation.
 */
export function resolveNativeDomainConfiguration(input: unknown): DomainFacilityConfiguration {
  const value = z.object({ backend: z.string().min(1), routes: z.record(z.string().min(1), z.string().min(1)).default({}) })
    .strict().parse(input)
  return Object.freeze({ backend: value.backend, routes: Object.freeze(value.routes) })
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { storageDomain: DomainFacilityCore }
  interface NativeEvents {
    /**
     * Notify observers only after backend durability and authoritative memory publication.
     * @param change - exact committed domain/table/key and operation value.
     * @mode sync
     */
    'domain/changed': { mode: 'sync'; args: [change: DomainChanged]; result: void }
  }
}

/** Native domain Provider waits for the selected backend readiness authority rather than registration order. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-storage-domain', targets: ['host'],
  requires: ['storage', 'storageBackendsReady'], optional: ['invariants'], provides: ['storageDomain'],
  resolve(input) {
    const config = resolveNativeDomainConfiguration(input)
    return async (context) => {
      const registry = context.require('storage').backend
      if (context.require('storageBackendsReady').registry !== registry) throw new Error('Selected backend readiness belongs to another storage hub')
      for (const name of new Set([config.backend, ...Object.values(config.routes ?? {})])) registry.get(name)
      const facility = new DomainFacilityCore(registry, {
        changed: (change) => { context.events.emit(context.scope, 'domain/changed', change) },
        warning: (message) => { console.warn(message) },
        error: (message) => { console.error(message) },
      }, config, context.signal)
      context.own(() => facility.closeAll())
      const invariants = context.optional('invariants')
      if (invariants !== undefined) context.effect(await registerInvariant(invariants, facility))
      context.provide('storageDomain', facility)
    }
  },
}
