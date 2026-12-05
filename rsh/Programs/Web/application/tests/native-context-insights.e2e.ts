/** Replay a stored Native Session through every first-party Context Insights entry. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFailed } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, webSnapshotMode } from './scaffold.ts'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const fixture = fileURLToPath(new URL('../../../../../snapshots/web/fresh-round-trip/session.v3.jsonl', import.meta.url))
const child = fileURLToPath(new URL('../../../../../snapshots/sdk/subagent-send-message/session.1.v3.jsonl', import.meta.url))
const workflow = fileURLToPath(new URL('../../../../../snapshots/native-headless/workflow-native/session.v3.jsonl', import.meta.url))
const workflowChildren = [1, 2].map(index =>
  fileURLToPath(new URL(`../../../../../snapshots/native-headless/workflow-native/session.${index}.v3.jsonl`, import.meta.url)))
const expected = fileURLToPath(new URL('./expected/context-insights/context.expected.md', import.meta.url))
const mode = webSnapshotMode()

function titledWorkflow(fixture: string, title: string, messageSeq: number): string {
  const log = readFileSync(fixture, 'utf8').trimEnd()
  const event = { type: 'session/title', data: { title, messageSeqs: [messageSeq], source: { kind: 'fallback' } } }
  return `${log}\n${JSON.stringify(event)}\n`
}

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
    await contextPanel.getByRole('heading', { name: 'Request evidence' }).waitFor()
    await contextPanel.getByRole('heading', { name: 'Recorded reply and tool calls' }).waitFor()
    await contextPanel.getByText('No earlier recorded request for comparison.').waitFor()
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
    await main.getByRole('heading', { name: 'Cache hit rate' }).waitFor()
    await main.getByRole('heading', { name: 'Active step time' }).waitFor()
    await main.getByText('Root sessions', { exact: true }).waitFor()
    await main.getByText('Child sessions', { exact: true }).waitFor()
    const search = main.getByRole('textbox', { name: 'Search sessions' })
    await search.fill('no matching title')
    await main.getByText('No matching sessions.', { exact: true }).waitFor()
    await search.clear()
    expect(await main.getByText('No matching sessions.', { exact: true }).count()).toBe(0)
    await page.setViewportSize({ width: 560, height: 960 })
    const sessions = main.locator('section').filter({ has: page.getByRole('textbox', { name: 'Search sessions' }) })
    expect(await sessions.evaluate(section => section.scrollWidth - section.clientWidth)).toBeLessThanOrEqual(1)
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 180_000)

it.skipIf(mode === 'record')('presents settled workflow tasks from a recorded parent without rereading its family', async () => {
  const seedId = 'context-workflow'
  const scaffold = await launchNativeWeb({
    drop: ['pi-ai'], silentModel: true,
    seed: { text: titledWorkflow(workflow, 'Archived workflow review', 5), seedId,
      agentPreset: 'minimal', systemPrompt: 'You are a helpful software engineer assistant.' },
    seeds: workflowChildren.map((fixture, index) => ({
      text: titledWorkflow(fixture, 'Review worker assigned to verify the complete archive and summarize its recorded requests', 6),
      seedId: `${seedId}-child-${index + 2}`, parentSessionId: seedId,
    })),
  })
  try {
    const { page } = scaffold
    onTestFailed(() => saveFailureShot(page, 'web-e2e-context-workflow'))
    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    const sidebarRow = page.getByRole('treeitem').filter({ has: page.getByText('Archived workflow review', { exact: true }) })
    await sidebarRow.click()
    await expect.poll(() => sidebarRow.getAttribute('aria-selected')).toBe('true')
    const main = page.locator('[data-slot="main"]')
    const requests = new Map<string, number>()
    let summaries = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/session/context-overview')) summaries++
      if (request.url().endsWith('/api/session/context')) {
        const { payload } = request.postDataJSON() as { payload: { sessionId?: string; address?: { childSessionId: string } } }
        const id = payload.sessionId ?? payload.address?.childSessionId ?? request.url()
        requests.set(id, (requests.get(id) ?? 0) + 1)
      }
    })
    await main.getByRole('tab', { name: 'Fleet', exact: true }).click()
    const fleet = main.getByRole('tabpanel', { name: 'Fleet', exact: true })
    const tasks = fleet.getByRole('heading', { name: 'Tasks' }).locator('..')
    await tasks.getByText('inspect first item', { exact: true }).waitFor()
    await tasks.getByText('inspect second item', { exact: true }).waitFor()
    expect(await tasks.getByText('Completed', { exact: true }).count()).toBeGreaterThanOrEqual(2)
    await fleet.getByRole('button', { name: / · #1$/u }).first().waitFor()
    await fleet.getByRole('button', { name: / · #2$/u }).first().waitFor()
    await fleet.getByRole('button', { name: 'All agents', exact: true }).click()
    await expect.poll(() => requests.size).toBe(3)
    await fleet.getByRole('button', { name: / · #1$/u }).first().click()
    await fleet.getByRole('heading', { name: 'Reported usage' }).waitFor()
    await fleet.getByRole('button', { name: 'All agents', exact: true }).click()
    await tasks.getByText('inspect first item', { exact: true }).waitFor()
    expect([...requests.values()]).toEqual([1, 1, 1])
    expect(summaries).toBe(0)
    await page.setViewportSize({ width: 390, height: 960 })
    const member = fleet.getByRole('button', { name: /^Review worker .* · #1$/u }).first()
    const bounds = await member.evaluate((button) => {
      const content = document.createRange()
      content.selectNodeContents(button)
      const lines = [...content.getClientRects()]
      const rect = button.getBoundingClientRect()
      return { lines: lines.length, fits: lines.every(line => line.top >= rect.top - 1 && line.bottom <= rect.bottom + 1) }
    })
    expect(bounds.lines).toBeGreaterThan(1)
    expect(bounds.fits).toBe(true)
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 180_000)
