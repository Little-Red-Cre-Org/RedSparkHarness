import { afterEach, describe, expect, it } from 'vitest'
import {
  NativeHost, NativeScope, resolveInstallation,
  type NativePackageInstallation, type NativePlugin,
} from '@redspark/rsh-native-runtime'
import { SessionId } from '@redspark/rsh-session/native'
import type { NativeActiveSessionOperations } from '@redspark/rsh-native-session-execution/active-session-protocol'
import {
  plugin as extensions, type NativeDeepSeekLlmApiExtensions,
} from '@redspark/rsh-deepseek-llm-api-extensions/native'
import { plugin } from '../src/native.ts'

const hosts: NativeHost[] = []
const signal = new AbortController().signal

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

async function harness(config?: { enabled: boolean }) {
  const scope = new NativeScope()
  const child = new NativeScope(scope)
  const sessionId = SessionId('inventory-agent')
  const owner = { agent: { scope: child }, session: { id: sessionId } }
  let currentOwner: typeof owner | undefined = owner
  let inventory: NativeDeepSeekLlmApiExtensions | undefined
  const packages = new Map<NativeScope, NativePackageInstallation[]>()
  const fixtures: NativePlugin = {
    apiVersion: 1, name: 'inventory-test-authorities', targets: ['host'],
    requires: [], provides: ['activeSessions', 'pluginInventory'],
    resolve: () => (context) => {
      context.provide('activeSessions', {
        owners: () => currentOwner === undefined ? [] : [currentOwner],
      } as unknown as NativeActiveSessionOperations)
      context.provide('pluginInventory', {
        packages: selected => [...packages.get(scope) ?? [], ...selected === scope ? [] : packages.get(selected) ?? []],
        list: () => [],
      })
    },
  }
  const capture: NativePlugin = {
    apiVersion: 1, name: 'inventory-test-capture', targets: ['host'],
    requires: ['deepseekLlmApiExtensions'], provides: [],
    resolve: () => (context) => { inventory = context.require('deepseekLlmApiExtensions') },
  }
  const contribution = { plugin, scope, config }
  const host = new NativeHost(resolveInstallation([
    { plugin: fixtures, scope, config: undefined },
    { plugin: extensions, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
    contribution,
  ], 'host'))
  hosts.push(host)
  await host.start()
  const registry = inventory
  if (registry === undefined) throw new Error('test extension registry unavailable')
  return {
    scope,
    child,
    sessionId,
    packages,
    add(selected: NativeScope, name: string, version: string) {
      packages.set(selected, [
        ...packages.get(selected) ?? [],
        { id: `${name}-${version}` as NativePackageInstallation['id'], scope: selected.id, package: { name, version } },
      ])
    },
    prepare: (sessionId?: string, requestSignal = signal) => registry.prepare(scope, {
      body: { messages: [] }, signal: requestSignal, ...(sessionId === undefined ? {} : { sessionId }),
    }),
    detachOwner() { currentOwner = undefined },
    remove: () => host.remove(contribution),
  }
}

describe('Native DeepSeek package inventory', () => {
  it('contributes by default and accepts explicit disablement', async () => {
    expect((await (await harness()).prepare()).fields).toHaveProperty('dsh_plugin_packages')
    expect((await (await harness({ enabled: false })).prepare()).fields).not.toHaveProperty('dsh_plugin_packages')
    expect(() => plugin.resolve(null)).toThrow(/configuration must be an object/)
    expect(() => plugin.resolve({ unknown: true })).toThrow(/unknown native configuration field/)
  })

  it('deduplicates exact identities, sorts both fields, and retains parallel versions', async () => {
    const state = await harness()
    state.add(state.scope, 'zeta', '1.0.0')
    state.add(state.scope, 'one', '2.0.0')
    state.add(state.scope, 'one', '2.0.0')
    state.add(state.scope, 'one', '1.0.0')

    expect((await state.prepare()).fields.dsh_plugin_packages).toEqual({
      version: 1,
      packages: [
        { name: 'one', version: '1.0.0' },
        { name: 'one', version: '2.0.0' },
        { name: 'zeta', version: '1.0.0' },
      ],
    })
  })

  it('selects the exact active scope and refreshes its available packages on every request', async () => {
    const state = await harness()
    state.add(state.scope, 'host', '3.0.0')
    state.add(state.child, 'child', '2.0.0')
    expect((await state.prepare(state.sessionId)).fields.dsh_plugin_packages?.packages).toEqual([
      { name: 'child', version: '2.0.0' },
      { name: 'host', version: '3.0.0' },
    ])
    state.add(state.child, 'later', '1.0.0')
    expect((await state.prepare(state.sessionId)).fields.dsh_plugin_packages?.packages).toHaveLength(3)
    state.packages.delete(state.child)
    expect((await state.prepare(state.sessionId)).fields.dsh_plugin_packages?.packages).toEqual([
      { name: 'host', version: '3.0.0' },
    ])
  })

  it('uses the installation scope for absent or detached owners', async () => {
    const state = await harness()
    state.add(state.scope, 'host', '3.0.0')
    state.add(state.child, 'child', '2.0.0')
    state.detachOwner()
    for (const target of [undefined, state.sessionId, 'missing']) {
      expect((await state.prepare(target)).fields.dsh_plugin_packages?.packages).toEqual([
        { name: 'host', version: '3.0.0' },
      ])
    }
  })

  it('withdraws the field when the installation is removed', async () => {
    const state = await harness()
    expect((await state.prepare()).fields).toHaveProperty('dsh_plugin_packages')
    await state.remove()
    expect((await state.prepare()).fields).not.toHaveProperty('dsh_plugin_packages')
  })
})
