/** Native Web Agent-preset authoring: view, duplicate, reveal, and delete Host files. */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFailed } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, webSnapshotMode,
} from './scaffold.ts'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/agent-preset-authoring', import.meta.url))
const SECTION_EXPECTED = join(SNAPSHOT_DIR, 'section.expected.md')
const COPY_DIALOG_EXPECTED = join(SNAPSHOT_DIR, 'copy-dialog.expected.md')
const CREATED_EXPECTED = join(SNAPSHOT_DIR, 'created.expected.md')
const DAMAGED_EXPECTED = join(SNAPSHOT_DIR, 'damaged.expected.md')
const MODE = webSnapshotMode()
/** The shipped preset that owns a Native composition file. */
const STANDARD_COMPOSITION = fileURLToPath(
  new URL('../../../../Engine/preset/agent-presets/presets/standard/agent.native.json', import.meta.url))

it.skipIf(MODE === 'record')('authors user presets on the Host and reports damaged ones', async () => {
  const scaffold = await launchNativeWeb({
    // Pin headless location behavior so desktop hosts reveal the directory path as text too.
    configure: row => row.id === 'session-controller'
      ? { ...row, config: { ...row.config as object, nativeOpen: false } }
      : row,
    silentModel: false,
    credentials: { DEEPSEEK_API_KEY: '{{SECRET_preset_authoring}}' },
  })
  onTestFailed(() => saveFailureShot(scaffold.page, 'native-agent-preset-authoring'))
  const presetRoot = join(scaffold.home, '.agent-presets')
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd, 'en')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await dialog.getByRole('button', { name: 'Agent presets', exact: true }).click()
    await dialog.getByRole('button', { name: 'Duplicate: 工作', exact: true }).waitFor({ timeout: 20_000 })

    const section = await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(SECTION_EXPECTED, section, MODE)
    expect(await dialog.getByRole('switch', { name: 'Allow switching Agent modes' })
      .getAttribute('aria-checked')).toBe('true')
    // Both built-in folders are copyable. Neither offers delete or a folder reveal.
    expect(section).toContain('button "Default for new tasks: 工作"')
    expect(section).toContain('button "View: 工作"')
    expect(section).toContain('button "Duplicate: 工作"')
    expect(section).not.toContain('Delete: 工作')
    expect(section).not.toContain('Open folder: 工作')
    expect(section).toContain('button "Set as default: 创造"')
    expect(section).toContain('button "View: 创造"')
    expect(section).toContain('button "Duplicate: 创造"')
    expect(section).not.toContain('Delete: 创造')
    expect(section).not.toContain('Open folder: 创造')

    // A folder composition opens read-only, with its files rather than an editor.
    await dialog.getByRole('button', { name: 'View: 工作', exact: true }).click()
    // The roster name comes from the profile standing; the document name comes
    // from the folder's own `preset.yml`.
    const viewer = page.getByRole('dialog', { name: 'View · 标准模式' })
    await viewer.waitFor({ timeout: 10_000 })
    const shipped = await readFile(STANDARD_COMPOSITION, 'utf8')
    expect((await viewer.locator('code').last().textContent())?.trimEnd()).toBe(shipped.trimEnd())
    expect(await viewer.getByRole('textbox').count()).toBe(0)
    expect(await viewer.getByText('Source: Built-in', { exact: true }).count()).toBe(1)
    await viewer.getByRole('button', { name: 'Close' }).last().click()
    await viewer.waitFor({ state: 'detached', timeout: 10_000 })

    // Duplicate collects the id and an optional display name, copies the whole
    // folder, and reveals the destination because it is the point of the action.
    await dialog.getByRole('button', { name: 'Duplicate: 工作', exact: true }).click()
    const copyDialog = page.getByRole('dialog', { name: 'Duplicate preset' })
    await copyDialog.waitFor({ timeout: 10_000 })
    const copy = await captureStableAria(page, '[role="dialog"][aria-label="Duplicate preset"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(COPY_DIALOG_EXPECTED, copy, MODE)
    expect(copy).toContain('textbox "Identifier"')
    expect(copy).toContain('textbox "Name"')
    await copyDialog.getByPlaceholder('my-agent').fill('my-agent')
    await copyDialog.getByPlaceholder('Shown in the picker; defaults to the identifier').fill('My mode')
    await copyDialog.getByRole('button', { name: 'Create', exact: true }).click()
    await copyDialog.waitFor({ state: 'detached', timeout: 15_000 })

    await dialog.getByText('My mode').first().waitFor({ timeout: 10_000 })
    await dialog.getByText('Preset files:').waitFor({ timeout: 10_000 })
    const created = await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd, {
      replacements: [[presetRoot, '{{presetRoot}}']],
    })
    await compareOrRefreshGolden(CREATED_EXPECTED, created, MODE)
    expect(created).toContain('{{presetRoot}}/my-agent')
    expect(await readFile(join(presetRoot, 'my-agent', 'agent.native.json'), 'utf8')).toBe(shipped)
    const metadata = await readFile(join(presetRoot, 'my-agent', 'preset.yml'), 'utf8')
    expect(metadata).toContain('name: My mode')
    expect(metadata).toContain('description: 功能完整的编码 Agent')

    await dialog.getByRole('button', { name: 'Delete: My mode', exact: true }).click()
    const confirm = page.getByRole('dialog', { name: 'Delete this preset?' })
    await confirm.waitFor({ timeout: 10_000 })
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
    await confirm.waitFor({ state: 'detached', timeout: 10_000 })
    await expect.poll(async () => dialog.getByText('My mode').count(), { timeout: 10_000 }).toBe(0)
    expect(existsSync(join(presetRoot, 'my-agent'))).toBe(false)
    // Native renders the custom group only while it has a ready member.
    expect(await dialog.getByRole('heading', { name: 'Custom' }).count()).toBe(0)
    expect(await dialog.getByText('工作').count()).toBeGreaterThan(0)

    // Retired system minimal and ptc stay off this roster. Hand-edited damage
    // and a ghost still surface here, and the ghost's own delete frees its id.
    await mkdir(join(presetRoot, 'broken-yaml'), { recursive: true })
    await writeFile(join(presetRoot, 'broken-yaml', 'agent.native.json'), '{ not json\n')
    await mkdir(join(presetRoot, 'ghost'), { recursive: true })
    await writeFile(join(presetRoot, 'ghost', 'preset.yml'), 'name: Ghost preset\n')
    await dialog.getByRole('button', { name: 'General', exact: true }).click()
    await dialog.getByRole('button', { name: 'Agent presets', exact: true }).click()
    await dialog.getByText('Unavailable presets (2)').waitFor({ timeout: 15_000 })
    await dialog.getByText('Unavailable presets (2)').click()

    const damaged = await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd, {
      replacements: [[presetRoot, '{{presetRoot}}']],
    })
    await compareOrRefreshGolden(DAMAGED_EXPECTED, damaged, MODE)
    expect(damaged).toContain('agent.native.json is not valid JSON')
    expect(damaged).toContain('Needs migration')
    expect(await dialog.getByRole('button', { name: /^View: broken-yaml/ }).count()).toBe(1)
    expect(await dialog.getByRole('button', { name: 'Set as default: broken-yaml' }).count()).toBe(0)
    expect(await dialog.getByRole('button', { name: 'Duplicate: broken-yaml' }).count()).toBe(0)

    await dialog.getByRole('button', { name: 'Delete: Ghost preset', exact: true }).click()
    const ghostConfirm = page.getByRole('dialog', { name: 'Delete this preset?' })
    await ghostConfirm.waitFor({ timeout: 10_000 })
    await ghostConfirm.getByRole('button', { name: 'Delete', exact: true }).click()
    await ghostConfirm.waitFor({ state: 'detached', timeout: 10_000 })
    await expect.poll(async () => dialog.getByText('Ghost preset').count(), { timeout: 10_000 }).toBe(0)
    expect(existsSync(join(presetRoot, 'ghost'))).toBe(false)

    await dialog.getByRole('button', { name: 'Duplicate: 工作', exact: true }).click()
    const reuseDialog = page.getByRole('dialog', { name: 'Duplicate preset' })
    await reuseDialog.getByPlaceholder('my-agent').fill('ghost')
    await reuseDialog.getByRole('button', { name: 'Create', exact: true }).click()
    await reuseDialog.waitFor({ state: 'detached', timeout: 15_000 })
    await dialog.getByRole('button', { name: 'Set as default: ghost', exact: true }).waitFor({ timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Delete: ghost', exact: true }).click()
    const cleanup = page.getByRole('dialog', { name: 'Delete this preset?' })
    await cleanup.waitFor({ timeout: 10_000 })
    await cleanup.getByRole('button', { name: 'Delete', exact: true }).click()
    await cleanup.waitFor({ state: 'detached', timeout: 10_000 })

    expect(scaffold.pageErrors).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR,
      ['section.expected.md', 'copy-dialog.expected.md', 'created.expected.md', 'damaged.expected.md'], 'native-web')
  } finally {
    await scaffold.close()
  }
}, 180_000)
