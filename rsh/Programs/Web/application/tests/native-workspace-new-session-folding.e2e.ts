/** Native Workspace navigation and creation through the sidebar. */
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Locator } from 'playwright'
import { expect, it, onTestFailed } from 'vitest'
import type {} from '@redspark/rsh-permission-presets/types'
import type {} from '@redspark/rsh-sandbox/native-types'
import type { SessionEvent } from '@redspark/rsh-session/types'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, webSnapshotMode,
} from './scaffold.ts'
import { launchNativeWeb, waitForNativeComposerReady, type RpcResult } from './native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/workspace-new-session-folding', import.meta.url))
const SIDEBAR_EXPECTED = join(SNAPSHOT_DIR, 'sidebar.expected.md')
const SEED = fileURLToPath(new URL('../../../../../snapshots/web/message-feedback-protocol/session.v3.jsonl', import.meta.url))
const MODE = webSnapshotMode()
const EXISTING_SESSION_COUNT = 6

it.skipIf(MODE === 'record')('keeps the blank New Session seat beside every established Session', async () => {
  const scaffold = await launchNativeWeb({
    // The shipped pi-ai route serves the catalog; a silent model would answer
    // the onboarding model step with a fixture instead of a usable route.
    silentModel: false,
    credentials: { DEEPSEEK_API_KEY: 'native-scenario-key' },
    seeds: Array.from({ length: EXISTING_SESSION_COUNT }, (_, index) => ({
      fixture: SEED,
      seedId: `workspace-new-session-folding-${String(index + 1).padStart(2, '0')}`,
    })),
  })
  onTestFailed(() => saveFailureShot(scaffold.page, 'native-workspace-new-session-folding'))
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd, 'en')
    const sidebar = page.getByRole('tree', { name: 'Workspaces' })
    // The workspace group is a row of its own, so the list holds it, the
    // blank seat, and every seeded Session in one flat order.
    await expect.poll(() => sidebar.getByRole('treeitem').count(), { timeout: 15_000 })
      .toBe(EXISTING_SESSION_COUNT + 2)
    expect(await sidebar.getByText('New Session', { exact: true }).count()).toBe(1)
    // Native has no fold control: every established Session stays listed.
    expect(await page.getByRole('button', { name: /Show .* more sessions/ }).count()).toBe(0)
    await compareOrRefreshGolden(
      SIDEBAR_EXPECTED,
      await captureStableAria(page, '[role="tree"][aria-label="Workspaces"]', scaffold.workspaceCwd,
        { normalizeAge: true }),
      MODE,
    )
    expect(scaffold.pageErrors).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['sidebar.expected.md'], 'native-web')
  } finally {
    await scaffold.close()
  }
}, 180_000)

it.skipIf(MODE === 'record')('creates a fresh chat with the saved permission from each New Session button', async () => {
  const scaffold = await launchNativeWeb({ drop: ['pi-ai'], silentModel: true })
  onTestFailed(() => saveFailureShot(scaffold.page, 'native-workspace-new-session-permission'))
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    const sidebar = page.locator('[data-slot="sidebar"]')
    const controls = page.getByRole('group', { name: 'Model, mode, and permission controls' })
    const sessionIds = async (): Promise<string[]> => {
      const response = await scaffold.rpc<readonly { header: { id: string }; workspaceId?: string }[]>('session/list')
      if (!response.ok) throw new Error(response.error.message)
      return response.value.filter(row => row.workspaceId !== undefined).map(row => row.header.id)
    }
    const permissionFacts = async (sessionId: string): Promise<(string | undefined)[]> => {
      const response = await scaffold.rpc<{ events: readonly SessionEvent[] }>(
        'session/history', { sessionId },
      )
      if (!response.ok) throw new Error(response.error.message)
      const facts = response.value.events
      return [facts.findLast(event => event.type === 'permission/preset')?.data.preset,
        facts.findLast(event => event.type === 'sandbox/mode')?.data.mode,
        facts.findLast(event => event.type === 'approval/policy')?.data.policy]
    }
    const createFrom = async (button: Locator): Promise<string> => {
      await waitForNativeComposerReady(page)
      const [response] = await Promise.all([
        page.waitForResponse(item => item.url().endsWith('/api/workspaces/connect')),
        button.click(),
      ])
      const { result } = await response.json() as { result: RpcResult<{ sessionId: string }> }
      if (!result.ok) throw new Error(result.error.message)
      return result.value.sessionId
    }
    const original = (await sessionIds())[0]
    if (original === undefined) throw new Error('Workspace did not create the original blank chat')
    await controls.getByRole('button', { name: 'Auto review', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Full access', exact: true }).click()
    const confirmation = page.getByRole('dialog', { name: 'Enable Full access?' })
    await confirmation.getByRole('checkbox', { name: 'I understand the risks' }).check()
    await confirmation.getByRole('button', { name: 'Enable Full access', exact: true }).click()
    await controls.getByRole('button', { name: 'Full access', exact: true }).waitFor()

    await sidebar.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    const defaultOption = settings.getByRole('combobox', { name: 'Default permission for new chats' })
    await defaultOption.selectOption('read-only')
    await expect.poll(() => defaultOption.inputValue()).toBe('read-only')
    await expect.poll(() => readFile(join(scaffold.home, 'settings.yaml'), 'utf8')).toContain('defaultPreset: read-only')
    await settings.getByRole('button', { name: 'Close settings', exact: true }).click()
    await settings.waitFor({ state: 'detached' })

    const workspaceName = basename(scaffold.workspaceCwd)
    await sidebar.getByRole('treeitem', { name: workspaceName, exact: true }).hover()
    const workspaceNew = sidebar.getByRole('button', { name: `New session in ${workspaceName}`, exact: true })
    const workspaceChat = await createFrom(workspaceNew)
    expect(workspaceChat).not.toBe(original)
    await controls.getByRole('button', { name: 'Read only', exact: true }).waitFor()
    expect(await permissionFacts(workspaceChat)).toEqual(['read-only', 'read-only', 'ask'])

    const globalNew = sidebar.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' })
    const globalChat = await createFrom(globalNew)
    expect([original, workspaceChat]).not.toContain(globalChat)
    await controls.getByRole('button', { name: 'Read only', exact: true }).waitFor()
    expect(await permissionFacts(globalChat)).toEqual(['read-only', 'read-only', 'ask'])
    expect(await permissionFacts(original)).toEqual(['danger-full-access', 'danger-full-access', 'never'])
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
})
