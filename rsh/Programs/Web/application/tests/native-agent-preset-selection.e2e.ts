/** Native Web preset selection: the blank-session chip, the Host default, and a resumed header. */
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, webSnapshotMode,
} from './scaffold.ts'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/agent-preset-selection', import.meta.url))
const MENU_EXPECTED = join(SNAPSHOT_DIR, 'menu.expected.md')
const MODE = webSnapshotMode()
const SEED_ID = 'native-agent-preset-selection'

/** A recorded Session the resumed-header arm cold-opens. */
const SEED = fileURLToPath(new URL('../../../../../snapshots/web/seeded-history/session.v3.jsonl',
  import.meta.url))
const SEED_TITLE = 'Use the read tool twice'

it.skipIf(MODE === 'record')('switches the blank Session preset and labels a resumed one', async () => {
  const scaffold = await launchNativeWeb({
    silentModel: false,
    credentials: { DEEPSEEK_API_KEY: '{{SECRET_preset_selection}}' },
    seed: { fixture: SEED, seedId: SEED_ID, agentPreset: 'minimal',
      systemPrompt: 'You are a helpful software engineer assistant.' },
  })
  onTestFailed(() => saveFailureShot(scaffold.page, 'native-agent-preset-selection'))
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd, 'en')

    const trigger = page.getByRole('button', { name: 'Mode: Standard', exact: true })
    await trigger.waitFor({ timeout: 20_000 })
    await trigger.click()
    const menu = await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(MENU_EXPECTED, menu, MODE)
    expect(await page.getByRole('menuitem').allTextContents()).toEqual(expect.arrayContaining([
      'Standard', 'Minimal', 'PTC 模式', '创造模式',
    ]))
    await page.getByRole('menuitem', { name: 'Minimal', exact: true }).click()
    // The chip reports what the Host accepted, not the click.
    await page.getByRole('button', { name: 'Mode: Minimal', exact: true }).waitFor({ timeout: 15_000 })
    const selected = globSync(join(scaffold.sessionRoot, '**', '*.jsonl'))
      .map(path => readFileSync(path, 'utf8'))
      .filter(text => text.includes('"type":"agent-preset/selected"'))
    expect(selected).toHaveLength(1)
    expect(selected[0]).toContain('"agentPreset":"minimal"')

    // The settings section owns the default for new Sessions; the chip's pick
    // is Session-local and does not move it.
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await dialog.getByRole('button', { name: 'Agent presets', exact: true }).click()
    await dialog.getByRole('button', { name: 'Default for new tasks: Standard', exact: true })
      .waitFor({ timeout: 15_000 })
    expect(await dialog.getByRole('switch', { name: 'Allow switching Agent modes' })
      .getAttribute('aria-checked')).toBe('true')
    await dialog.getByRole('button', { name: 'Set as default: PTC 模式', exact: true }).click()
    await dialog.getByRole('button', { name: 'Default for new tasks: PTC 模式', exact: true })
      .waitFor({ timeout: 15_000 })
    await expect.poll(() => readFileSync(join(scaffold.home, 'settings.yaml'), 'utf8')
      .includes('default: ptc'), { timeout: 10_000 }).toBe(true)
    await dialog.getByRole('button', { name: 'Close settings', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })

    // A resumed Session reports the composition it was created under and has
    // no control, because the Host refuses a change after the first turn.
    await page.getByRole('treeitem', { name: new RegExp(SEED_TITLE, 'u') }).click()
    const header = page.locator('header')
    await header.getByText(SEED_TITLE, { exact: false }).waitFor({ timeout: 20_000 })
    await expect.poll(async () => page.getByRole('button', { name: /^Mode: /u }).count(), { timeout: 15_000 }).toBe(0)
    await expect.poll(async () => header.getByText('Minimal', { exact: true }).count(), { timeout: 15_000 }).toBe(1)
    expect(scaffold.pageErrors).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['menu.expected.md'], 'native-web')
  } finally {
    await scaffold.close()
  }
}, 180_000)
