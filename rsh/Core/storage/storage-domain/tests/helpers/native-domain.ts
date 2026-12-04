import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as storage } from '@redspark/rsh-storage/native'
import { plugin as invariants } from '@redspark/rsh-invariants/native'
import { plugin as domain, type DomainFacilityCore } from '../../src/native.ts'
import { MemoryStorageBackend } from './memory-backend.ts'

export async function startMemoryDomain(config: unknown = { backend: 'memory' }) {
  const scope = new NativeScope()
  let facility: DomainFacilityCore | undefined
  const memory: NativePlugin = {
    apiVersion: 1, name: 'domain-test-memory-backend', targets: ['host'],
    requires: ['storage'], provides: ['storageBackendsReady'],
    resolve: () => (context) => {
      const registry = context.require('storage').backend
      const backend = new MemoryStorageBackend()
      context.own(() => backend.close())
      context.effect(registry.register('memory', backend))
      context.provide('storageBackendsReady', { registry })
    },
  }
  const consumer: NativePlugin = {
    apiVersion: 1, name: 'domain-test-consumer', targets: ['host'],
    requires: ['storageDomain'], provides: [],
    resolve: () => (context) => { facility = context.require('storageDomain') },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: consumer, scope, config: undefined },
    { plugin: domain, scope, config },
    { plugin: memory, scope, config: undefined },
    { plugin: invariants, scope, config: undefined },
    { plugin: storage, scope, config: undefined },
  ], 'host'))
  await host.start()
  if (facility === undefined) { await host.stop(); throw new Error('Missing Native domain facility') }
  return { host, scope, facility }
}
