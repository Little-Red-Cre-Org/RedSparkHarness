/** The browser manages a persistent reminder through the Native scheduler. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import { expect, it, onTestFailed } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { assertFixtureInventory, captureStableAria, compareOrRefreshGolden, webSnapshotMode } from './scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const inventory = fileURLToPath(new URL('./expected/scheduled-task-manager', import.meta.url))
const golden = 'editor.expected.md'
const mode = webSnapshotMode()

it.skipIf(mode === 'record')('creates, edits, filters, and handles a scheduled conversation reminder', async () => {
  const scaffold = await launchNativeWeb({ drop: ['pi-ai', 'session-title-llm'] })
  onTestFailed(() => saveFailureShot(scaffold.page, 'native-scheduled-task-manager'))
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Workspace for scheduled reminders')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    const openManager = () => page.getByRole('button', { name: 'Scheduled tasks', exact: true }).click()
    await openManager()
    const manager = page.getByRole('region', { name: 'Scheduled tasks', exact: true })
    const details = manager.getByRole('region', { name: 'Task details', exact: true })
    const newTask = manager.getByRole('button', { name: 'New task', exact: true })
    const save = details.getByRole('button', { name: 'Save task', exact: true })
    const edit = details.getByRole('button', { name: 'Edit task', exact: true })
    const setTime = async (delay: number) => {
      const beijingTime = new Date(Date.now() + delay + 8 * 3_600_000).toISOString().slice(0, 19)
      await details.getByLabel('First run', { exact: true }).fill(beijingTime.endsWith(':00') ? beijingTime.slice(0, 16) : beijingTime)
    }
    await newTask.click()
    const repeat = details.getByLabel('Repeat', { exact: true })
    await repeat.selectOption('weekdays')
    await details.getByLabel('Execution type', { exact: true }).selectOption('reminder')
    await details.getByLabel('First run', { exact: true }).fill('2034-07-24T09:30')
    await compareOrRefreshGolden(join(inventory, golden),
      await captureStableAria(page, 'section[aria-labelledby="native-scheduled-tasks-title"] form', scaffold.workspaceCwd), mode)
    await assertFixtureInventory(inventory, [golden], 'native-web')
    await details.getByLabel('Task name', { exact: true }).fill('Build checklist')
    await details.getByLabel('Instructions', { exact: true }).fill('Review the release checklist')
    await repeat.selectOption('once')
    await setTime(300_000)
    await save.click()
    const row = manager.getByRole('button', { name: 'Build checklist', exact: true })
    await expect.poll(async () => await row.isVisible() ? 'task created' : manager.getByRole('alert').allTextContents(),
      { timeout: 6000 }).toBe('task created')
    await details.getByRole('button', { name: 'Pause', exact: true }).click()
    await manager.getByLabel('Task status', { exact: true }).selectOption('paused')
    await row.waitFor()
    await details.getByRole('button', { name: 'Resume', exact: true }).click()
    await row.waitFor({ state: 'hidden' })
    await manager.getByLabel('Task status', { exact: true }).selectOption('all')
    const search = manager.getByRole('searchbox', { name: 'Search tasks' })
    await search.fill('missing title')
    await row.waitFor({ state: 'hidden' })
    await search.clear()
    await row.click()
    await edit.click()
    await details.getByLabel('Task name', { exact: true }).fill('Unsaved name')
    await details.getByRole('button', { name: 'Cancel', exact: true }).click()
    await row.waitFor()
    await edit.click()
    await details.getByLabel('Task name', { exact: true }).fill('Release checklist')
    await setTime(9_000)
    await save.click()
    const completed = manager.getByRole('button', { name: 'Release checklist', exact: true })
    await completed.waitFor()
    await expect.poll(async () => (await details.getByRole('region', { name: 'Run history' })
      .getByText('Completed', { exact: true }).count()), { timeout: 30_000 }).toBe(1)
    await manager.getByLabel('Task status', { exact: true }).selectOption('completed')
    await completed.click()
    await details.getByRole('button', { name: 'Delete', exact: true }).click()
    await details.getByRole('button', { name: 'Confirm delete', exact: true }).click()
    await completed.waitFor({ state: 'hidden' })
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 120_000)

it('opens a completed Agent run from its receipt using the original workspace route', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-scheduled-run-link-'))
  try {
    const reply = 'The scheduled workspace report is ready.'
    const replay: ReplayEntry[] = [{ kind: 'chunks', chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: reply },
      { type: 'block-end', index: 0, block: { type: 'text', text: reply } },
      { type: 'finish', reason: { kind: 'stop' } },
    ] }]
    const file = join(directory, 'replay.json')
    await writeFile(file, JSON.stringify(replay))
    const scaffold = await launchNativeWeb({ drop: ['pi-ai', 'session-title-llm'], replay: { file, overrideFile: file } })
    try {
      const { page } = scaffold
      await connectNativeWorkspace(page, scaffold.workspaceCwd)
      await page.getByRole('button', { name: 'Scheduled tasks', exact: true }).click()
      const manager = page.getByRole('region', { name: 'Scheduled tasks', exact: true })
      const details = manager.getByRole('region', { name: 'Task details', exact: true })
      await manager.getByRole('button', { name: 'New task', exact: true }).click()
      await details.getByLabel('Task name', { exact: true }).fill('Workspace report')
      await details.getByLabel('Instructions', { exact: true }).fill('Summarize the workspace.')
      const at = new Date(Date.now() + 5000 + 8 * 3_600_000).toISOString().slice(0, 19)
      await details.getByLabel('First run', { exact: true }).fill(at.endsWith(':00') ? at.slice(0, 16) : at)
      await details.getByRole('button', { name: 'Save task', exact: true }).click()
      const run = details.getByRole('region', { name: 'Run history' }).getByRole('button', { name: 'Open run conversation' })
      await run.waitFor({ timeout: 30_000 })
      await run.click()
      await page.getByLabel('Session records').getByText(reply, { exact: true }).waitFor()
      expect(scaffold.pageErrors).toEqual([])
    } finally { await scaffold.close() }
  } finally { await rm(directory, { recursive: true, force: true }) }
}, 90_000)
