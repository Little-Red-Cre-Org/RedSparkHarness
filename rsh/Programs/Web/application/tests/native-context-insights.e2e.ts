/** Replay a stored Native Session through every first-party Context Insights entry. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFailed } from 'vitest'
import type { Locator } from 'playwright'
import { captureStableAria, compareOrRefreshGolden, parseSeedFixture, webSnapshotMode } from './scaffold.ts'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const fixture = fileURLToPath(new URL('../../../../../snapshots/web/fresh-round-trip/session.v3.jsonl', import.meta.url))
const child = fileURLToPath(new URL('../../../../../snapshots/sdk/subagent-send-message/session.1.v3.jsonl', import.meta.url))
const relay = fileURLToPath(new URL('../../../../../snapshots/sdk/subagent-send-message/session.v3.jsonl', import.meta.url))
const workflow = fileURLToPath(new URL('../../../../../snapshots/native-headless/workflow-native/session.v3.jsonl', import.meta.url))
const workflowChildren = [1, 2].map(index =>
  fileURLToPath(new URL(`../../../../../snapshots/native-headless/workflow-native/session.${index}.v3.jsonl`, import.meta.url)))
const expected = fileURLToPath(new URL('./expected/context-insights/context.expected.md', import.meta.url))
const mode = webSnapshotMode()

/**
 * Sequence of the first human `user/message` in a seed fixture.
 * Explicit rows keep their stored seq. Projected rows use the same assigned seq as seed loading.
 * @param fixtureText - session JSONL, including its header.
 * @returns the event seq a fallback title may cite.
 */
function humanMessageSeq(fixtureText: string): number {
  for (const event of parseSeedFixture(fixtureText).events) {
    if (event.type === 'user/message' && event.data.source.kind === 'user') return event.seq
  }
  throw new Error('seed fixture has no human user/message')
}

function titledSession(fixture: string, title: string): string {
  const log = readFileSync(fixture, 'utf8').trimEnd()
  const event = { type: 'session/title', data: {
    title, messageSeqs: [humanMessageSeq(log)], source: { kind: 'fallback' },
  } }
  return `${log}\n${JSON.stringify(event)}\n`
}

function pricedWorkflow(title: string): string {
  return titledSession(workflow, title).trimEnd().split('\n').map((line) => {
    const event = JSON.parse(line) as {
      type: string
      data?: { usage?: { inputTokens: number; outputTokens: number } }
    }
    const usage = event.type === 'assistant/message' ? event.data?.usage : undefined
    if (usage === undefined) return line
    return JSON.stringify({ ...event, data: { ...event.data, usage: {
      ...usage, cacheReadTokens: 20, cacheWriteTokens: 5, totalTokens: usage.inputTokens + usage.outputTokens + 25,
    } } })
  }).join('\n')
}

async function expectTabIcons(tabs: Locator, labels: readonly string[]): Promise<void> {
  for (const label of labels) {
    const tab = tabs.getByRole('tab', { name: label, exact: true })
    const icon = tab.locator('[aria-hidden="true"] > svg')
    expect(await icon.isVisible()).toBe(true)
    const metrics = await icon.evaluate((svg) => {
      const rect = svg.getBoundingClientRect()
      const tab = svg.closest('button')
      const matchedColor = tab !== null && getComputedStyle(svg).color === getComputedStyle(tab).color
      return { width: rect.width, height: rect.height, matchedColor }
    })
    expect(metrics).toEqual({ width: 14, height: 14, matchedColor: true })
  }
}

it.skipIf(mode === 'record')('reads a recorded Session through Context, Fleet, Insights, and /context', async () => {
  const seedId = 'context-insights'
  const scaffold = await launchNativeWeb({
    drop: ['pi-ai'], silentModel: true,
    seed: { fixture, seedId, agentPreset: 'minimal', systemPrompt: 'You are a helpful software engineer assistant.' },
    seeds: [{ fixture: child, seedId: 'context-insights-child', parentSessionId: seedId,
      agentPreset: 'minimal', systemPrompt: 'You are a helpful software engineer assistant.',
    }],
  })
  try {
    const { page } = scaffold
    onTestFailed(() => saveFailureShot(page, 'web-e2e-context-insights'))
    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    const rootRow = page.getByRole('treeitem', { name: /Use the bash tool to/u })
    await rootRow.click()
    await page.getByRole('tabpanel', { name: 'Conversation', exact: true }).getByText('DONE', { exact: true }).waitFor()
    const main = page.locator('[data-slot="main"]')
    const tabs = main.getByRole('tablist')
    const conversationTab = tabs.getByRole('tab', { name: 'Conversation', exact: true })
    const contextTab = tabs.getByRole('tab', { name: 'Context', exact: true })
    const fleetTab = tabs.getByRole('tab', { name: 'Fleet', exact: true })
    await expectTabIcons(tabs, ['Conversation', 'Trajectory', 'Context', 'Fleet'])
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
    await fleet.getByRole('heading', { name: 'Collaboration', exact: true }).waitFor()
    await fleet.getByText('Send a finding', { exact: true }).first().waitFor()
    await fleet.getByRole('heading', { name: 'Collaboration swimlanes' }).waitFor()
    const finding = fleet.getByRole('button', { name: /Delegation · Send a finding/u })
    await finding.click()
    expect(await finding.getAttribute('aria-pressed')).toBe('true')
    let historyReads = 0
    let controlReads = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/session/history')) historyReads++
      if (/\/api\/session\/(mode|permission)-controls$/u.test(request.url())) controlReads++
    })
    await main.getByRole('button', { name: 'Workspace', exact: true }).click()
    const rightbar = page.locator('[data-slot="rightbar"]')
    await rightbar.getByRole('button', { name: 'Session details', exact: true }).click()
    await rightbar.getByText('Context', { exact: true }).click()
    await rightbar.getByRole('heading', { name: 'Estimated composition' }).waitFor()
    expect(historyReads).toBe(0)
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/session/history')),
      rightbar.getByRole('button', { name: 'Activity', exact: true }).click(),
    ])
    expect(historyReads).toBe(1)

    const recordedReply = main.getByRole('tabpanel', { name: 'Conversation', exact: true }).getByText('DONE', { exact: true })
    await fleet.getByRole('button', { name: 'Open session for Use the bash tool to', exact: true }).click()
    await recordedReply.waitFor()
    expect(historyReads).toBe(1)

    await fleetTab.click()
    await rightbar.getByRole('button', { name: 'Fleet', exact: true }).click()
    await rightbar.getByRole('button', { name: 'Open session for Use the bash tool to', exact: true }).click()
    await recordedReply.waitFor()
    await rightbar.getByRole('heading', { name: 'Workspace', exact: true }).waitFor({ state: 'hidden' })
    expect(historyReads).toBe(1)
    expect(controlReads).toBe(0)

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
    await fleetTab.click()
    expect(await fleetTab.getAttribute('aria-selected')).toBe('true')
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
    const overview = main.getByRole('main', { name: 'Context Insights' })
    await overview.getByRole('heading', { name: 'Context Insights', exact: true }).hover()
    const scrollPosition = () => overview.evaluate(element => element.scrollTop)
    await page.mouse.wheel(0, 620)
    await expect.poll(scrollPosition).toBeGreaterThan(0)
    expect(await overview.getAttribute('tabindex')).toBe('0')
    await overview.press('Home')
    await expect.poll(scrollPosition).toBe(0)
    await overview.press('PageDown')
    await expect.poll(scrollPosition).toBeGreaterThan(0)

    await page.setViewportSize({ width: 1365, height: 900 })
    const readsBeforeReturn = historyReads
    await rootRow.click()
    await main.getByRole('tabpanel', { name: 'Conversation', exact: true }).getByText('DONE', { exact: true }).waitFor()
    expect(await conversationTab.getAttribute('aria-selected')).toBe('true')
    expect(historyReads).toBe(readsBeforeReturn)

    await tabs.getByRole('tab', { name: 'Trajectory', exact: true }).click()
    await page.getByRole('button', { name: 'Scheduled tasks', exact: true }).click()
    await main.getByRole('heading', { name: 'Scheduled tasks', exact: true }).waitFor()
    await rootRow.click()
    await expect.poll(() => rootRow.getAttribute('aria-selected')).toBe('true')
    expect(await conversationTab.getAttribute('aria-selected')).toBe('true')
    expect(await main.getByRole('heading', { name: 'Scheduled tasks', exact: true }).count()).toBe(0)
    expect(await page.getByRole('treeitem', { name: /Send exactly CHILD_MESSAGE_OK to your/u }).count()).toBe(0)
    const searchForChild = await scaffold.rpc<{ items: readonly unknown[] }>('session/search', { query: 'CHILD_MESSAGE_OK' })
    expect(searchForChild).toMatchObject({ ok: true, value: { items: [] } })
    await main.getByRole('button', { name: '1 subagents', exact: true }).click()
    const childView = page.getByRole('region', { name: 'Child conversations', exact: true })
    await childView.getByRole('combobox').getByRole('option', { name: /Send exactly CHILD_MESSAGE_OK to your/u }).waitFor({ state: 'attached' })
    expect(await childView.getByRole('textbox').count()).toBe(0)
    expect(await rootRow.getAttribute('aria-selected')).toBe('true')
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 180_000)

it.skipIf(mode === 'record')('pairs a delegated task with the recorded reply from that child', async () => {
  const seedId = 'fleet-work-relationship'
  const scaffold = await launchNativeWeb({
    drop: ['pi-ai'], silentModel: true,
    seed: { text: titledSession(relay, 'Coordinate verification'), seedId,
      agentPreset: 'minimal', systemPrompt: 'You are a helpful software engineer assistant.' },
    seeds: [{ text: titledSession(child, 'Return worker'), seedId: `${seedId}-child-2`, parentSessionId: seedId }],
  })
  try {
    const { page } = scaffold
    onTestFailed(() => saveFailureShot(page, 'web-e2e-fleet-relationship'))
    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    await page.getByRole('treeitem').filter({ hasText: 'Coordinate verification' }).click()
    const main = page.locator('[data-slot="main"]')
    await main.getByRole('tabpanel', { name: 'Conversation', exact: true }).getByText('CHILD_MESSAGE_OK', { exact: true }).last().waitFor()
    await main.getByRole('tab', { name: 'Fleet', exact: true }).click()
    const fleet = main.getByRole('tabpanel', { name: 'Fleet', exact: true })
    const relation = fleet.getByRole('region', { name: 'Work relationship between Coordinate verification and Return worker', exact: true })
    await relation.getByText('CHILD_MESSAGE_OK', { exact: true }).waitFor()
    await fleet.getByRole('button', { name: 'All agents', exact: true }).click()
    await relation.getByText('Send exactly CHILD_MESSAGE_OK to your parent with send_message, then stop.', { exact: true }).waitFor()
    expect(await relation.getByText('CHILD_MESSAGE_OK', { exact: true }).count()).toBe(1)
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 180_000)

it.skipIf(mode === 'record')('presents settled workflow tasks from a recorded parent without rereading its family', async () => {
  const seedId = 'context-workflow'
  const scaffold = await launchNativeWeb({
    drop: ['pi-ai'], silentModel: true,
    seed: { text: titledSession(workflow, 'Archived workflow review'), seedId,
      agentPreset: 'minimal', systemPrompt: 'You are a helpful software engineer assistant.' },
    seeds: workflowChildren.map((fixture, index) => ({
      text: titledSession(fixture, 'Review worker assigned to verify the complete archive and summarize its recorded requests'),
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
    await fleet.getByText(/Inspect @README\.md, then run a two-child workflow/u).waitFor()
    await fleet.getByText('Lead agent', { exact: true }).waitFor()
    const exchanges = fleet.getByRole('region', { name: 'Recent exchanges', exact: true })
    const delegation = exchanges.getByRole('group', { name: /^From Archived workflow review to Review worker .* · #1$/u })
    await delegation.locator('..').getByText('Completed', { exact: true }).waitFor()
    expect(await exchanges.getByRole('group', { name: /^From Review worker .* · #1 to Archived workflow review$/u }).count()).toBe(0)
    for (const [index, item] of ['first', 'second'].entries()) {
      const branch = fleet.getByRole('region', {
        name: new RegExp(`^Work relationship between Archived workflow review and Review worker .* · #${index + 1}$`, 'u'),
      })
      await branch.getByText(`inspect ${item} item`, { exact: true }).waitFor()
      await branch.getByText(`${item} item inspected`, { exact: true }).waitFor()
      expect(await branch.getByText(`${index === 0 ? 'second' : 'first'} item inspected`, { exact: true }).count()).toBe(0)
    }
    const firstWorker = fleet.getByRole('button', { name: /^Review worker .* · #1$/u }).first()
    const secondWorker = fleet.getByRole('button', { name: /^Review worker .* · #2$/u }).first()
    const [firstWide, secondWide] = await Promise.all([firstWorker.boundingBox(), secondWorker.boundingBox()])
    expect(firstWide!.y).toBeCloseTo(secondWide!.y)
    expect(firstWide!.x).not.toBe(secondWide!.x)
    expect([...requests.values()]).toEqual([1, 1, 1])
    expect(summaries).toBe(0)
    await page.setViewportSize({ width: 390, height: 960 })
    const [firstNarrow, secondNarrow] = await Promise.all([firstWorker.boundingBox(), secondWorker.boundingBox()])
    expect(firstNarrow!.x).toBeCloseTo(secondNarrow!.x)
    expect(firstNarrow!.y).not.toBe(secondNarrow!.y)
    const bounds = await firstWorker.evaluate((button) => {
      const content = document.createRange()
      content.selectNodeContents(button)
      const lines = [...content.getClientRects()]
      const rect = button.getBoundingClientRect()
      return { lines: lines.length, fits: lines.every(line => line.top >= rect.top - 1 && line.bottom <= rect.bottom + 1) }
    })
    expect(bounds.lines).toBeGreaterThan(1)
    expect(bounds.fits).toBe(true)

    const openWorker = fleet.getByRole('button', { name: /^Open session for Review worker .* · #1$/u })
    const transcript = main.getByRole('tabpanel', { name: 'Conversation', exact: true })
    const restoreReads: string[] = []
    page.on('request', (request) => {
      if (request.url().endsWith('/api/session/history')) {
        const { payload } = request.postDataJSON() as { payload: { address?: { kind: string } } }
        restoreReads.push(payload.address?.kind ?? 'root')
      }
      if (/\/api\/session\/(mode|permission)-controls$/u.test(request.url())) restoreReads.push('controls')
    })
    await openWorker.click()
    const workspace = page.getByRole('dialog', { name: 'Workspace', exact: true })
    const childView = workspace.getByRole('region', { name: 'Child conversations', exact: true })
    const reply = childView.getByText(/^(first|second) item inspected$/u)
    await reply.waitFor()
    expect(await childView.getByRole('textbox').count()).toBe(0)
    expect(await childView.getByRole('button', { name: /^(Send|Stop|Select model)/u }).count()).toBe(0)
    expect(await main.locator('textarea[aria-label="Message"]').count()).toBe(1)
    expect(await page.locator('[data-sidebar-col] [role="treeitem"]').filter({ hasText: 'Review worker assigned' }).count()).toBe(0)
    expect(restoreReads).toEqual(['subagent'])
    await workspace.getByRole('button', { name: 'Close workspace panel', exact: true }).click()
    await openWorker.click()
    await reply.waitFor()
    expect(restoreReads).toEqual(['subagent', 'subagent'])
    await workspace.getByRole('button', { name: 'Close workspace panel', exact: true }).click()
    await fleet.getByRole('button', { name: 'Open session for Archived workflow review', exact: true }).click()
    await transcript.getByText('Workflow and Ralph reports completed.', { exact: true }).waitFor()

    await page.setViewportSize({ width: 1365, height: 900 })
    await main.getByRole('tab', { name: 'Fleet', exact: true }).click()
    await fleet.getByRole('button', { name: 'Fleet settings', exact: true }).click()
    const fleetPreferences = fleet.locator('[data-fleet-settings="session"]')
    const layers = fleetPreferences.getByRole('spinbutton', { name: /Maximum layers/u })
    await layers.fill('1')
    await fleetPreferences.getByRole('button', { name: 'Save', exact: true }).click()
    await fleetPreferences.getByText('Saved.', { exact: true }).waitFor()
    expect(await scaffold.rpc('fleet/settings', { sessionId: seedId })).toMatchObject({
      ok: true, value: { override: { maxLayers: 1, maxAgents: 4, allowManagement: true } },
    })
    await fleetPreferences.getByRole('button', { name: 'Use global defaults', exact: true }).click()
    await expect.poll(() => layers.inputValue()).toBe('4')
    expect(await scaffold.rpc('fleet/settings', { sessionId: seedId })).toEqual({
      ok: true, value: { defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 0, archived: [] },
    })
    await main.getByRole('tab', { name: 'Conversation', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 960 })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const pages = await settings.getByRole('navigation').getByRole('button').allTextContents()
    expect(pages.indexOf('Agent presets')).toBeGreaterThanOrEqual(0)
    expect(pages[pages.indexOf('Agent presets') + 1]).toBe('Agent Fleet')
    await settings.getByRole('navigation').getByRole('button', { name: 'Agent Fleet', exact: true }).click()
    const globalFleet = settings.locator('[data-fleet-settings="global"]')
    await globalFleet.getByRole('spinbutton', { name: /Maximum subagents/u }).fill('3')
    await globalFleet.getByRole('switch', { name: /Allow the session/u }).click()
    await globalFleet.getByRole('button', { name: 'Save', exact: true }).click()
    await globalFleet.getByText('Saved.', { exact: true }).waitFor()
    expect(await scaffold.rpc('fleet/settings')).toMatchObject({
      ok: true, value: { defaults: { maxLayers: 4, maxAgents: 3, allowManagement: false } },
    })
    await settings.getByRole('navigation').getByRole('button', { name: 'General', exact: true }).click()
    await settings.getByRole('combobox', { name: 'Language', exact: true }).selectOption({ label: '中文' })
    await page.getByRole('dialog', { name: '设置' }).getByRole('button', { name: '关闭设置', exact: true }).click()
    const localizedTabs = main.getByRole('tablist', { name: '会话视图' })
    await localizedTabs.getByRole('tab', { name: '对话', exact: true }).waitFor()
    await expectTabIcons(localizedTabs, ['对话', '轨迹', '上下文', '编队'])
    expect(await localizedTabs.evaluate((list) => {
      const bounds = list.getBoundingClientRect()
      return [...list.querySelectorAll('button')].every((button) => {
        const rect = button.getBoundingClientRect()
        return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
      })
    })).toBe(true)
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 180_000)

it.skipIf(mode === 'record')('refreshes archived workflow prices while Insights remains open', async () => {
  const seedId = 'context-saved-token-prices'
  const title = 'Archived workflow with gateway prices'
  const seed = pricedWorkflow(title)
  const scaffold = await launchNativeWeb({
    silentModel: false,
    credentials: { RSH_TEST_PRICING_KEY: '{{SECRET_context_pricing}}' },
    configure: (row) => {
      if (row.id === 'session-controller') {
        return { ...row, config: { ...row.config as object, provider: 'fixture', model: 'native-workflow' } }
      }
      if (row.id === 'pi-ai') {
        return { ...row, config: { providers: { fixture: {
          api: 'openai-completions', baseURL: 'http://127.0.0.1:1/v1', apiKeyEnv: 'RSH_TEST_PRICING_KEY',
          models: [{ id: 'native-workflow' }],
        } } } }
      }
      return row
    },
    seed: { text: seed, seedId, agentPreset: 'minimal', systemPrompt: 'You are a helpful software engineer assistant.' },
  })
  try {
    const { page } = scaffold
    onTestFailed(() => saveFailureShot(page, 'web-e2e-context-prices'))
    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    const sidebarRow = page.getByRole('treeitem').filter({ has: page.getByText(title, { exact: true }) })
    await sidebarRow.click()
    await expect.poll(() => sidebarRow.getAttribute('aria-selected')).toBe('true')
    const main = page.locator('[data-slot="main"]')
    await main.getByRole('tab', { name: 'Context', exact: true }).click()
    const context = main.getByRole('tabpanel', { name: 'Context', exact: true })
    const contextCost = context.getByRole('heading', { name: 'Estimated cost', exact: true }).locator('..')
    const missing = 'Some usage has no matching token price.'
    await contextCost.getByText(missing, { exact: true }).waitFor()

    type OverviewResult = { items: readonly { summary?: {
      days: readonly { day: number; usage?: { estimatedUsd?: number } }[]
    } }[] }
    const before = await scaffold.rpc<OverviewResult>('session/context-overview', { sessionIds: [seedId] })
    if (!before.ok) throw new Error(before.error.message)
    const usageDay = before.value.items[0]?.summary?.days.filter(day => day.usage !== undefined).at(-1)?.day
    if (usageDay === undefined) throw new Error('Seeded Session has no dated usage')
    await page.clock.setFixedTime(new Date(usageDay * 86_400_000 + 43_200_000))
    await page.getByRole('button', { name: 'Context Insights', exact: true }).click()
    const overview = main.getByRole('main', { name: 'Context Insights' })
    const overviewCost = overview.getByRole('heading', { name: 'Estimated cost', exact: true }).locator('..')
    await overviewCost.getByText(missing, { exact: true }).waitFor()
    const search = overview.getByRole('textbox', { name: 'Search sessions' })
    await search.fill(title)

    const settings = await scaffold.rpc<{ namespaces: readonly { namespace: string; revision: number }[] }>(
      'settings/describe', {},
    )
    if (!settings.ok) throw new Error(settings.error.message)
    const models = settings.value.namespaces.find(namespace => namespace.namespace === 'llm-pi-ai')
    if (models === undefined) throw new Error('Provider settings unavailable')
    const saved = await scaffold.rpc('settings/mutate', {
      ns: models.namespace, expectedRevision: models.revision,
      ops: [{ op: 'set', path: ['providers', 'fixture', 'models'], value: [
        { id: 'native-workflow', tokenPrices: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } },
      ] }],
    })
    if (!saved.ok) throw new Error(saved.error.message)
    await overviewCost.getByText('$0.0006', { exact: true }).waitFor()
    expect(await search.inputValue()).toBe(title)
    expect(await overviewCost.getByText(missing, { exact: true }).count()).toBe(0)

    const result = await scaffold.rpc<OverviewResult>('session/context-overview', { sessionIds: [seedId] })
    if (!result.ok) throw new Error(result.error.message)
    const pricedDays = result.value.items[0]?.summary?.days ?? []
    expect(pricedDays.reduce((sum, day) => sum + (day.usage?.estimatedUsd ?? 0), 0)).toBeCloseTo(0.0005735, 10)
    await sidebarRow.click()
    await main.getByRole('tab', { name: 'Context', exact: true }).click()
    await contextCost.getByText('$0.0006', { exact: true }).waitFor()
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 180_000)

it.skipIf(mode === 'record')('uses installed OpenAI token prices without quote imports', async () => {
  const seedId = 'context-builtin-token-prices'
  const title = 'Archived workflow with installed OpenAI prices'
  const selection = { provider: 'openai', model: 'gpt-6.2-sol' }
  const seed = pricedWorkflow(title).replaceAll(
    '"provider":"fixture","model":"native-workflow"', '"provider":"openai","model":"gpt-6.2-sol"',
  )
  const scaffold = await launchNativeWeb({
    silentModel: false,
    credentials: { RSH_TEST_PRICING_KEY: 'sk-fixture-price-key' },
    configure: (row) => {
      if (row.id === 'session-controller') return { ...row, config: { ...row.config as object, ...selection } }
      if (row.id === 'pi-ai') return { ...row, config: { providers: { openai: { apiKeyEnv: 'RSH_TEST_PRICING_KEY' } } } }
      return row
    },
    seed: { text: seed, seedId, agentPreset: 'minimal', systemPrompt: 'You are a helpful software engineer assistant.' },
  })
  try {
    const { page } = scaffold
    onTestFailed(() => saveFailureShot(page, 'web-e2e-context-builtin-prices'))
    const discovery = await scaffold.rpc<readonly { id: string }[]>('models/discover', {
      settingsNs: 'llm-pi-ai', request: { provider: selection.provider },
    })
    if (!discovery.ok) throw new Error(discovery.error.message)
    expect(discovery.value.some(model => model.id === selection.model)).toBe(true)

    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    const sidebarRow = page.getByRole('treeitem').filter({ has: page.getByText(title, { exact: true }) })
    await sidebarRow.click()
    await expect.poll(() => sidebarRow.getAttribute('aria-selected')).toBe('true')
    await page.getByRole('tab', { name: 'Context', exact: true }).click()
    const context = page.getByRole('tabpanel', { name: 'Context', exact: true })
    const cost = context.getByRole('heading', { name: 'Estimated cost', exact: true }).locator('..')
    await cost.getByText('$0.0006', { exact: true }).waitFor()
    expect(await cost.getByText('Some usage has no matching token price.').count()).toBe(0)
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
}, 180_000)
