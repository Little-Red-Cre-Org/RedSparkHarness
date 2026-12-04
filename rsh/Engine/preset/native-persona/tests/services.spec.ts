import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { type NativePromptRegistry } from '@redspark/rsh-native-prompt'
import { plugin as promptPlugin } from '@redspark/rsh-native-prompt/native'
import { plugin, resolveNativePersonaConfig, type PersonaConfig } from '../src/index.ts'

const hosts: NativeHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

/** Install actual preset rows in sibling scopes of one deployment registry. */
async function start(configs: readonly PersonaConfig[]) {
  const root = new NativeScope()
  const rows = configs.map(config => ({ plugin, config, scope: new NativeScope(root) }))
  let prompt: NativePromptRegistry | undefined
  const observer: NativePlugin = {
    apiVersion: 1, name: 'persona-test-observer', targets: ['host'], requires: ['promptSections'], provides: [],
    resolve: () => (context) => {
      prompt = context.require('promptSections')
      context.effect(prompt.register({ name: 'guidance', order: 100, text: () => 'Use tools.' }, root))
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: promptPlugin, scope: root, config: { personaPrefix: 'Deployment.', personaSuffix: 'Global workspace.' } },
    { plugin: observer, scope: root, config: undefined },
    ...rows,
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (prompt === undefined) throw new Error('persona test: Native prompt registry unavailable')
  return { host, root, rows, prompt }
}

describe('Native scoped persona', () => {
  it('renders scoped templates, preserves deployment text in the parent, and restores both slots on unload', async () => {
    const { host, root, rows: [row], prompt } = await start([{ prefix: 'Preset.', suffix: 'Workspace {{cwd}}.' }])
    if (row === undefined) throw new Error('persona test: row unavailable')
    await expect(prompt.render(row.scope, { variables: { cwd: '/local' } })).resolves
      .toBe('Preset.\n\nUse tools.\n\nWorkspace /local.')
    await expect(prompt.render(root)).resolves.toBe('Deployment.\n\nUse tools.\n\nGlobal workspace.')
    await host.remove(row)
    await expect(prompt.render(row.scope)).resolves.toBe('Deployment.\n\nUse tools.\n\nGlobal workspace.')
  })

  it('isolates sibling rows and shadows empty or omitted template text', async () => {
    const { rows, prompt } = await start([{ prefix: 'First.' }, { prefix: 'Second.', suffix: '' }, { prefix: '' }])
    expect(await Promise.all(rows.map(row => prompt.render(row.scope)))).toEqual([
      'First.\n\nUse tools.', 'Second.\n\nUse tools.', 'Use tools.',
    ])
  })

  it('renders only the complete prefix and removes scoped runtime-context suppression on unload', async () => {
    const { host, root, rows: [row], prompt } = await start([{
      prefix: 'Only this.', suffix: '{{unregistered}}', complete: true, includeRuntimeContext: false,
    }])
    if (row === undefined) throw new Error('persona test: row unavailable')
    expect(prompt.hasCompleteSection(row.scope)).toBe(true)
    expect(prompt.runtimeContextSuppressed(row.scope)).toBe(true)
    expect(prompt.runtimeContextSuppressed(root)).toBe(false)
    await expect(prompt.render(row.scope)).resolves.toBe('Only this.')
    await host.remove(row)
    expect(prompt.runtimeContextSuppressed(row.scope)).toBe(false)
    expect(prompt.hasCompleteSection(row.scope)).toBe(false)
  })

  it('keeps runtime context by default and rejects unresolved visible variables', async () => {
    const { rows: [row], prompt } = await start([{ prefix: 'Model {{model}}' }])
    if (row === undefined) throw new Error('persona test: row unavailable')
    expect(prompt.runtimeContextSuppressed(row.scope)).toBe(false)
    await expect(prompt.render(row.scope)).rejects.toThrow(/model/)
  })

  it('rejects missing persona text and unknown configuration fields', () => {
    expect(() => resolveNativePersonaConfig({ suffix: 'text' })).toThrow()
    expect(() => resolveNativePersonaConfig({ prefix: 'text', unknown: true })).toThrow()
  })
})
