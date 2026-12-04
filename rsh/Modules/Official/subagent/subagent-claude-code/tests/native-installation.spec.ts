/** Scoped Native Claude providers and installation-time validation without spawning a child. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as credentials } from '@redspark/rsh-credentials-local/native'
import { plugin as sandbox } from '@redspark/rsh-sandbox-local/native'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import type { NativeExternalSubagentDriver } from '@redspark/rsh-native-subagent/native'
import { plugin } from '../src/native.ts'

it.each([
  [undefined, /configuration must be an object/],
  [{}, /model must be an explicit nonempty string/],
  [{ model: 'fixture', name: ' ' }, /name must be a nonempty trimmed string/],
  [{ model: 'fixture', apiKeyEnv: 'OTHER_KEY' }, /apiKeyEnv/],
  [{ model: 'fixture', baseUrl: 'https://user@example.test' }, /without credentials/],
  [{ model: 'fixture', disposeGraceMs: 0 }, /must be positive/],
  [{ model: 'fixture', permissionMode: 'plan' }, /unsupported Native configuration field/],
] as const)('rejects malformed configuration at installation', (config, error) => {
  expect(() => plugin.resolve(config)).toThrow(error)
})

it('selects the provider in each scope without launching a child', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-claude-native-activation-'))
  const root = new NativeScope()
  const first = new NativeScope(root)
  const second = new NativeScope(root)
  const selected = new Map<NativeScope, NativeExternalSubagentDriver>()
  const capture: NativePlugin = {
    apiVersion: 1, name: 'inspect-claude', targets: ['host'],
    requires: ['externalSubagentDriver'], provides: [],
    resolve: () => (context) => { selected.set(context.scope, context.require('externalSubagentDriver')) },
  }
  const spawn = vi.fn(() => { throw new Error('Claude activation attempted to spawn') })
  const subprocess: NativePlugin = {
    apiVersion: 1, name: 'reject-subprocess-launch', targets: ['host'], requires: [], provides: ['subprocess'],
    resolve: () => (context) => { context.provide('subprocess', { resolveExecutable: spawn, spawn, spawnTerminal: spawn }) },
  }
  const env = createLaunchEnvironmentSnapshot([{ source: 'process', values: { RSH_HOME: directory } }])
  const installed = [
    { plugin: launchEnvironmentProvider(env), scope: root, config: undefined },
    { plugin: credentials, scope: root, config: { watch: false } },
    { plugin: subprocess, scope: root, config: undefined },
    { plugin: sandbox, scope: root, config: undefined },
    { plugin, scope: first, config: { model: 'first-model' } },
    { plugin, scope: second, config: { name: 'claude-secondary', model: 'second-model' } },
    { plugin: capture, scope: first, config: undefined },
    { plugin: capture, scope: second, config: undefined },
  ]
  const host = new NativeHost(resolveInstallation(installed, 'host'))
  try {
    await host.start()
    expect(selected.get(first)).toMatchObject({
      name: 'claude-code', routeFields: [],
      capabilities: { persona: false, toolFilter: false, outputSchema: false, approvalRelay: false },
    })
    expect(selected.get(second)).toMatchObject({ name: 'claude-secondary', routeFields: [] })
    expect(selected.get(first)).not.toBe(selected.get(second))
    expect(spawn).not.toHaveBeenCalled()
  } finally {
    try { await host.stop() } finally { await rm(directory, { recursive: true, force: true }) }
  }
})
