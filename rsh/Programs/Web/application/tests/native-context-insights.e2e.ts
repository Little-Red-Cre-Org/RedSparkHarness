/** Replay a stored Native Session through every first-party Context Insights entry. */
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFailed } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, webSnapshotMode } from './scaffold.ts'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const fixture = fileURLToPath(new URL('../../../../../snapshots/web/fresh-round-trip/session.v3.jsonl', import.meta.url))
const child = fileURLToPath(new URL('../../../../../snapshots/sdk/subagent-send-message/session.1.v3.jsonl', import.meta.url))
const expected = fileURLToPath(new URL('./expected/context-insights/context.expected.md', import.meta.url))
const mode = webSnapshotMode()

it.skipIf(mode === 'record')('reads a recorded Session through Context, Fleet, Insights, and /context', async () => {
  const seedId = 'context-insights'
  const scaffold = await launchNativeWeb({
    drop: ['pi-ai'], silentModel: true,
    seed: { fixture, seedId, agentPreset: 'minimal', systemPrompt: 'You are a helpful software engineer assistant.' },
    seeds: [{ fixture: child, seedId: 'context-insights-child', parentSessionId: seedId }],
  })
  try {
    const { page } = scaffold
    onTestFailed(() => saveFailureShot(page, 'web-e2e-context-insights'))
    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    await page.getByRole('treeitem', { name: /Use the bash tool to/u }).click()
    await page.getByRole('tabpanel', { name: 'Conversation', exact: true }).getByText('DONE', { exact: true }).waitFor()
    const main = page.locator('[data-slot="main"]')
    const tabs = main.getByRole('tablist')
    const conversationTab = tabs.getByRole('tab', { name: 'Conversation', exact: true })
    const contextTab = tabs.getByRole('tab', { name: 'Context', exact: true })
    const fleetTab = tabs.getByRole('tab', { name: 'Fleet', exact: true })
    await conversationTab.press('End')
    expect(await fleetTab.getAttribute('aria-selected')).toBe('true')
    await fleetTab.press('ArrowLeft')
    expect(await contextTab.getAttribute('aria-selected')).toBe('true')
    await contextTab.press('Home')
    expect(await conversationTab.getAttribute('aria-selected')).toBe('true')
    const openContext = async () => {
      await contextTab.click()
      await main.getByRole('heading', { name: 'Request timeline' }).waitFor()
    }
    await openContext()
    const contextPanel = main.getByRole('tabpanel', { name: 'Context', exact: true })
    const first = contextPanel.getByRole('button', { name: /Turn 1 · Step 1 · Attempt 1/ })
    await first.click()
    await contextPanel.getByRole('heading', { name: 'Context browser' }).waitFor()
    expect(await contextPanel.getByText('User messages', { exact: false }).count()).toBeGreaterThan(0)
    await contextPanel.getByRole('button', { name: 'Prompt order', exact: true }).click()
    await contextPanel.getByRole('group', { name: 'Ordered prompt bands' }).waitFor()
    await contextPanel.getByRole('button', { name: 'Hide prompt' }).click()
    await contextPanel.getByRole('button', { name: 'Current context' }).click()

    const aria = await captureStableAria(page, '#native-context-panel', scaffold.workspaceCwd)
    await compareOrRefreshGolden(expected, aria, mode)

    await fleetTab.click()
    const fleet = main.getByRole('tabpanel', { name: 'Fleet', exact: true })
    await fleet.getByRole('heading', { name: 'Agent family' }).waitFor()
    expect(await fleet.getByText('Selected agent').count()).toBe(1)
    await fleet.getByText('Parent · Use the bash tool to', { exact: true }).waitFor()
    await fleet.getByRole('button', { name: 'All agents', exact: true }).click()
    await fleet.getByRole('heading', { name: 'Collaboration' }).waitFor()
    await fleet.getByText('Send a finding', { exact: true }).first().waitFor()
    await fleet.getByRole('heading', { name: 'Collaboration swimlanes' }).waitFor()
    const finding = fleet.getByRole('button', { name: /Delegation · Send a finding/u })
    await finding.click()
    expect(await finding.getAttribute('aria-pressed')).toBe('true')
    let historyReads = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/session/history')) historyReads++
    })
    await main.getByRole('button', { name: 'Session details', exact: true }).click()
    const rightbar = page.locator('[data-slot="rightbar"]')
    await rightbar.getByText('Context', { exact: true }).click()
    await rightbar.getByRole('heading', { name: 'Estimated composition' }).waitFor()
    expect(historyReads).toBe(0)
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/session/history')),
      rightbar.getByRole('button', { name: 'Activity', exact: true }).click(),
    ])
    expect(historyReads).toBe(1)

    await conversationTab.click()
    const command = page.getByRole('textbox', { name: 'Message', exact: true })
    await command.fill('/context')
    await page.getByRole('menuitem', { name: /^\/context\b/u }).waitFor()
    await command.press('Enter')
    await command.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Context', exact: true })
    await dialog.getByRole('heading', { name: 'Estimated composition' }).waitFor()
    await dialog.getByText('15,818 tokens', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: 'Close' }).click()

    const list = await scaffold.rpc<readonly { header: { id: string }; updatedAt: number }[]>('session/list', {})
    if (!list.ok) throw new Error(list.error.message)
    const row = list.value.find(item => item.header.id === seedId)
    if (row === undefined) throw new Error('Seeded Session is missing from the list')
    await page.clock.setFixedTime(new Date(row.updatedAt))
    await page.getByRole('button', { name: 'Context Insights', exact: true }).click()
    await main.getByRole('heading', { name: 'Context Insights', exact: true }).waitFor()
    const search = main.getByRole('textbox', { name: 'Search sessions' })
    await search.fill('no matching title')
    await main.getByText('No matching sessions.', { exact: true }).waitFor()
    await search.clear()
    expect(await main.getByText('No matching sessions.', { exact: true }).count()).toBe(0)
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 180_000)
