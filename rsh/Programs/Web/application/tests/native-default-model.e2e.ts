/** Native Web keeps a model switch inside the Session that made it. */
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, webSnapshotMode,
} from './scaffold.ts'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/default-model', import.meta.url))
const MENU_EXPECTED = join(SNAPSHOT_DIR, 'menu.expected.md')
const MODE = webSnapshotMode()
const START_ROUTE = 'origin-gateway'
const START_MODEL = 'origin-large'
const ROUTE = 'acme-gateway'
const MODEL = 'acme-large'

/** Two declared pi-ai routes plus the deployment default the profile starts on. */
const SETTINGS = [
  'llm-pi-ai:',
  '  providers:',
  '    origin-gateway:',
  '      displayName: Origin Gateway',
  '      api: openai-completions',
  '      baseURL: https://gateway.origin.example/v1',
  '      models:',
  '        - id: origin-large',
  '          name: Origin Large',
  '    acme-gateway:',
  '      displayName: Acme Gateway',
  '      api: openai-completions',
  '      baseURL: https://gateway.acme.example/v1',
  '      models:',
  '        - id: acme-large',
  '          name: Acme Large',
  'agent-default-model:',
  `  provider: ${START_ROUTE}`,
  `  model: ${START_MODEL}`,
  '',
].join('\n')

it.skipIf(MODE === 'record')('records the pick in the Session and leaves the deployment default', async () => {
  const scaffold = await launchNativeWeb({
    silentModel: false,
    prepareProfile: (profileDir) => {
      writeFileSync(join(dirname(dirname(profileDir)), 'settings.yaml'), SETTINGS)
    },
  })
  onTestFailed(() => saveFailureShot(scaffold.page, 'native-default-model'))
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd, 'en')
    const trigger = page.getByRole('button', { name: /^Select model, current /u })
    await expect.poll(() => trigger.getAttribute('aria-label'), { timeout: 20_000 })
      .toBe('Select model, current Origin Large')

    await trigger.click()
    const choice = page.getByRole('menuitemradio', { name: 'Acme Large', exact: true })
    await expect.poll(() => choice.isEnabled()).toBe(true)
    const menu = await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(MENU_EXPECTED, menu, MODE)
    expect(menu).toContain('Acme Large')
    expect(menu).toContain('Origin Large')
    await choice.click()
    await expect.poll(() => trigger.getAttribute('aria-label'), { timeout: 15_000 })
      .toBe('Select model, current Acme Large')

    // The pick is durable in the Session log; Native mounts no settings-backed
    // Agent default, so the deployment document still names the start route.
    const logs = globSync(join(scaffold.sessionRoot, '**', '*.jsonl'))
    expect(logs).toHaveLength(1)
    const events = readFileSync(logs[0] as string, 'utf8')
    expect(events).toContain('"type":"model/selection"')
    expect(events).toContain(`"provider":"${ROUTE}"`)
    expect(events).toContain(`"model":"${MODEL}"`)
    expect(readFileSync(join(scaffold.home, 'settings.yaml'), 'utf8')).toBe(SETTINGS)

    // The Host still publishes the deployment default, so a Session started
    // afterwards does not inherit this pick.
    const controls = await scaffold.rpc<{
      readonly catalog: { readonly default: { readonly provider: string; readonly model: string } }
    }>('session/model-controls', {})
    if (!controls.ok) throw new Error('session/model-controls failed: ' + controls.error.message)
    expect(controls.value.catalog.default).toEqual({ provider: START_ROUTE, model: START_MODEL })
    expect(readFileSync(join(scaffold.home, 'settings.yaml'), 'utf8')).toBe(SETTINGS)
    expect(scaffold.pageErrors).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['menu.expected.md'], 'native-web')
  } finally {
    await scaffold.close()
  }
}, 180_000)
