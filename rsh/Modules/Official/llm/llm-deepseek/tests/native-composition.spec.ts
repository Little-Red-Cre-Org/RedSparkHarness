/** Native Provider credential reload, restart, and request contribution composition. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@redspark/rsh-brand'
import { credentialRef } from '@redspark/rsh-credentials/native'
import { plugin as extensions } from '@redspark/rsh-deepseek-llm-api-extensions/native'
import { plugin as inventory } from '@redspark/rsh-plugin-package-inventory-deepseek/native'
import type { NativeInstallationId, NativePlugin } from '@redspark/rsh-native-runtime'
import { SessionId } from '@redspark/rsh-session/native'
import { plugin as sessionLog } from '@redspark/rsh-session-log-deepseek/native'
import { assemble } from './assemble.ts'
import { mockServer, closeMockServers, textEvents } from './mock-server.ts'
import { nativeDeepSeekFixture } from './native-fixture.ts'
import { nativeDeepSeekHeadless } from './native-headless-fixture.ts'

const cleanup: Array<() => Promise<void>> = []
const credential = credentialRef('DEEPSEEK_API_KEY')

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  await closeMockServers()
})

async function home(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rsh-deepseek-composition-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return root
}

async function boot(...options: Parameters<typeof nativeDeepSeekFixture>) {
  const fixture = await nativeDeepSeekFixture(...options)
  cleanup.push(fixture.close)
  return fixture
}

function prompt(fixture: Awaited<ReturnType<typeof boot>>) {
  return assemble(fixture.current.model, { model: 'deepseek-v4-flash', messages: [] })
}

it.each([false, true])('composes package inventory and obeys the Session upload setting %s', async (enabled) => {
  const server = await mockServer([{ kind: 'sse', events: textEvents }])
  const root = await home()
  const provenance = [
    { name: '@redspark/rsh-deepseek-llm-api-extensions', version: '1.0.0' },
    { name: '@redspark/rsh-llm-deepseek', version: '1.0.0' },
  ]
  const inventoryProvider: NativePlugin = {
    apiVersion: 1, name: 'deepseek-composition-inventory', targets: ['host'], requires: [], provides: ['pluginInventory'],
    resolve: () => (context) =>{  context.provide('pluginInventory', {
      list: () => [],
      packages: (scope) => {
        expect(context.scope.contains(scope)).toBe(true)
        return provenance.map(pkg => ({
          id: brandString<NativeInstallationId>(pkg.name), scope: context.scope.id, package: pkg,
        }))
      },
    }) },
  }
  const fixture = await nativeDeepSeekHeadless({
    home: root, cwd: root, systemPrompt: 'Reply briefly.',
    environment: { DEEPSEEK_API_KEY: 'launch-key' }, modelConfig: { baseURL: server.url },
    plugins: [
      { plugin: extensions, config: undefined },
      { plugin: inventoryProvider, config: undefined },
      { plugin: inventory, config: undefined },
      { plugin: sessionLog, config: enabled ? { enabled } : undefined },
    ],
  })
  cleanup.push(fixture.close)

  const id = SessionId('extension-composition')
  const result = await fixture.turn('Reply to the fixture.', { id, resume: false })
  const request = server.requests[0]
  expect(request).toMatchObject({ dsh_plugin_packages: { version: 1, packages: provenance } })
  const accepted = result.events.find(event => event.type === 'session-log-deepseek/delivery-accepted')
  if (enabled) {
    expect(request).toMatchObject({ dsh_session_log: {
      version: 1, session: { id }, afterSeq: -1, throughSeq: accepted?.data.throughSeq,
    } })
    expect(accepted).toBeDefined()
  } else {
    expect(request).not.toHaveProperty('dsh_session_log')
    expect(accepted).toBeUndefined()
  }
  expect(result.exitCode).toBe(0)
})

it('uses the externally rotated credential on the next request without replacing the Provider', async () => {
  const root = await home()
  const credentialsPath = join(root, '.credentials.yaml')
  const server = await mockServer([{ kind: 'sse', events: textEvents }, { kind: 'sse', events: textEvents }])
  await writeFile(credentialsPath, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: initial-key\n', { mode: 0o600 })
  const fixture = await boot({ home: root, watchCredentials: true, config: { baseURL: server.url } })
  await prompt(fixture)
  await writeFile(credentialsPath, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: rotated-key\n', { mode: 0o600 })
  await vi.waitFor(async () => {
    await expect(fixture.current.credentials.resolve(credential)).resolves.toEqual({ value: 'rotated-key', source: 'file' })
  })
  await prompt(fixture)
  expect(server.headers.map(headers => headers.authorization)).toEqual(['Bearer initial-key', 'Bearer rotated-key'])
  const [before, after] = server.headers.map(headers => headers['x-redspark-harness-user-id'])
  expect(before).toBeDefined()
  expect(after).toBe(before)
})

it('keeps the stored credential writable and rotatable on Native restart', async () => {
  const root = await home()
  const first = await mockServer([{ kind: 'sse', events: textEvents }])
  const second = await mockServer([{ kind: 'sse', events: textEvents }])
  const initial = await boot({ home: root, config: { baseURL: first.url } })
  await initial.current.credentials.set(credential, 'stored-credential')
  await prompt(initial)
  await initial.close()

  const restarted = await boot({ home: root, config: { baseURL: second.url } })
  const current = restarted.current.credentials
  await expect(current.describe(credential)).resolves.toMatchObject({ configured: true, source: 'file', writable: true })
  await expect(current.resolve(credential)).resolves.toEqual({ value: 'stored-credential', source: 'file' })
  await current.set(credential, 'rotated-after-restart')
  await prompt(restarted)
  expect(first.headers[0]?.authorization).toBe('Bearer stored-credential')
  expect(second.headers[0]?.authorization).toBe('Bearer rotated-after-restart')
})
