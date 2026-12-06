/** Native conversation scrolling and tool disclosures use the live Session's records. */
import { expect, it } from 'vitest'
import { createChatScrollFixture } from './chat-scroll-fixture.ts'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const history = createChatScrollFixture({ markerPrefix: 'NATIVE', title: 'Long Native conversation' })
const other = createChatScrollFixture({ markerPrefix: 'OTHER', title: 'Other Native conversation', turns: 2 })
const KEEP = ['app', 'session-controller', 'agents', 'session-execution', 'tools', 'model-execution', 'agent-presets',
  'fs', 'sandbox-policy', 'storage', 'credentials', 'settings', 'storage-hub', 'storage-json', 'storage-domain',
  'workspace'] as const

it('keeps tool disclosures tied to their calls while scrolling and switching views', async () => {
  const scaffold = await launchNativeWeb({
    keep: KEEP,
    seeds: [{ text: history.log, seedId: 'native-history' }, { text: other.log, seedId: 'native-other' }],
  })
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd, 'en')
    const entry = page.getByRole('treeitem', { name: /Long Native conversation/u })
    await entry.click()
    const conversation = page.getByRole('tabpanel', { name: 'Conversation', exact: true })
    const records = conversation.getByLabel('Session records')
    const oldest = records.getByText(history.markers.user(1)).first()
    await records.getByText(history.markers.assistant(history.turns)).first().waitFor()
    expect(await conversation.evaluate(panel => panel.scrollHeight - panel.clientHeight)).toBeGreaterThan(1000)
    await expect.poll(() => conversation.evaluate(panel => panel.scrollHeight - panel.clientHeight - panel.scrollTop))
      .toBeLessThan(48)
    expect(await oldest.count()).toBe(0)
    const tools = records.locator('[data-tool="bash"]')
    const first = tools.filter({ hasText: history.markers.tool(history.turns, 1) })
    const second = tools.filter({ hasText: history.markers.tool(history.turns, 2) })
    const detail = first.locator('[aria-expanded]').first()
    await detail.click()
    expect(await detail.getAttribute('aria-expanded')).toBe('true')
    expect(await second.locator('[aria-expanded]').first().getAttribute('aria-expanded')).toBe('false')

    await conversation.evaluate((panel) => { panel.scrollTop = 0 })
    await expect.poll(() => conversation.evaluate(panel => panel.scrollTop)).toBe(0)
    await oldest.waitFor()
    expect(await detail.getAttribute('aria-expanded')).toBe('true')

    await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
    const trajectory = page.getByRole('tabpanel', { name: 'Trajectory', exact: true })
    const table = trajectory.locator('table[data-scroll-ready]')
    await table.waitFor()
    const virtualRows = table.locator('[data-virtual-position]')
    const scroller = trajectory.locator('[data-trajectory-scroll]')
    await expect.poll(() => virtualRows.count()).toBeGreaterThan(0)
    expect(Number(await table.getAttribute('aria-rowcount'))).toBeGreaterThan(history.turns)
    expect(await virtualRows.count()).toBeLessThan(160)
    await scroller.evaluate((pane) => { pane.scrollTop = 0 })
    await expect.poll(() => virtualRows.first().getAttribute('data-virtual-position')).toBe('0')
    await scroller.evaluate((pane) => { pane.scrollTop = pane.scrollHeight })
    await expect.poll(async () => Number(await virtualRows.first().getAttribute('data-virtual-position')))
      .toBeGreaterThan(history.turns)
    expect(await virtualRows.count()).toBeLessThan(160)
    await page.getByRole('tab', { name: 'Conversation', exact: true }).click()
    expect(await detail.getAttribute('aria-expanded')).toBe('true')

    await page.getByRole('treeitem', { name: /Other Native conversation/u }).click()
    await records.getByText(other.markers.assistant(other.turns)).first().waitFor()
    expect(await records.getByText(history.markers.assistant(history.turns)).count()).toBe(0)
    await entry.click()
    await records.getByText(history.markers.assistant(history.turns)).first().waitFor()
    expect(await records.getByText(other.markers.assistant(other.turns)).count()).toBe(0)
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
})
