/** Isolated Chromium samples for opening and continuing synthetic Native Session history. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { CDPSession, Locator, Page } from 'playwright'
import { expect, it } from 'vitest'
import { launchNativeWeb, waitForNativeComposerReady } from '../../../Programs/Web/application/tests/native-scaffold.ts'
import { connectNativeWorkspace } from '../../../Programs/Web/application/tests/support.ts'
import { HISTORY_TURNS, SESSION_ID, FIRST, DONE, DELTAS, PACE_MS, syntheticHistory, syntheticReply } from './synthetic-history.ts'

const SAMPLES = 3
const STREAM = '[aria-label="Session records"] [data-streaming="true"]'
const KEEP = ['app', 'session-controller', 'agents', 'session-execution', 'tools', 'model-execution', 'model-selection', 'agent-presets',
  'preset-standard', 'fs', 'sandbox-policy', 'storage', 'credentials', 'settings', 'storage-hub', 'storage-json',
  'storage-domain', 'workspace', 'subprocess', 'shell-env'] as const

async function painted(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

async function measure(page: Page, action: () => Promise<void>): Promise<number> {
  const start = performance.now()
  await action()
  await painted(page)
  return performance.now() - start
}

async function metric(cdp: CDPSession, name: string): Promise<number> {
  const value = (await cdp.send('Performance.getMetrics')).metrics.find(entry => entry.name === name)
  if (value === undefined) throw new Error(`Chromium metric missing: ${name}`)
  return value.value
}

async function watchInputOverlap(composer: Locator): Promise<void> {
  await composer.evaluate((element, { selector, first, done }) => {
    element.removeAttribute('data-benchmark-input-overlap')
    element.addEventListener('input', (event) => {
      const text = document.querySelector(selector)?.textContent ?? ''
      element.setAttribute('data-benchmark-input-overlap',
        String(event.isTrusted && text.includes(first) && !text.includes(done)))
      element.setAttribute('data-benchmark-input-witness',
        JSON.stringify({ trusted: event.isTrusted, first: text.includes(first), done: text.includes(done) }))
    }, { once: true })
  }, { selector: STREAM, first: FIRST, done: DONE })
}

async function takeSample(history: string, script: string) {
  const scaffold = await launchNativeWeb({
    keep: KEEP,
    seed: { text: history, seedId: SESSION_ID },
    replay: { file: script, overrideFile: script, paceMs: PACE_MS,
      providers: [{ id: 'mock', models: [{ id: 'fixture' }] }] },
  })
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    const entry = page.getByRole('treeitem', { name: /SYNTHETIC_BROWSER_HISTORY/u })
    const conversation = page.getByRole('tabpanel', { name: 'Conversation', exact: true })
    const records = conversation.getByLabel('Session records')
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    const oldTurn = records.locator('[data-chat-turn="1"]')
    const lastTurn = records.locator(`[data-chat-turn="${HISTORY_TURNS}"]`)
    const open = await measure(page, async () => {
      await entry.click()
      await lastTurn.waitFor()
      await waitForNativeComposerReady(page)
    })
    expect(await records.locator('[data-chat-turn]:not([data-chat-turn="0"])').evaluateAll(
      rows => new Set(rows.map(row => row.getAttribute('data-chat-turn'))).size,
    )).toBe(HISTORY_TURNS)
    const scroll = await measure(page, async () => {
      await conversation.hover()
      await page.mouse.wheel(0, -1_000_000)
      await expect.poll(() => conversation.evaluate(panel => panel.scrollTop)).toBe(0)
      await expect.poll(async () => (await oldTurn.boundingBox())?.y ?? -1).toBeGreaterThan(0)
    })
    const trajectoryTab = page.getByRole('tab', { name: 'Trajectory', exact: true })
    const trajectory = await measure(page, async () => {
      await trajectoryTab.click()
      await page.getByRole('tabpanel', { name: 'Trajectory' })
        .locator('table[data-scroll-ready] [data-virtual-position]').first().waitFor()
    })
    await page.getByRole('tab', { name: 'Conversation', exact: true }).click()
    await conversation.evaluate((panel) => { panel.scrollTop = panel.scrollHeight })
    await expect.poll(() => conversation.evaluate(panel => panel.scrollHeight - panel.clientHeight - panel.scrollTop))
      .toBeLessThan(48)
    await composer.fill('Continue the synthetic review and summarize the validation. '.repeat(30))
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const beforeTask = await metric(cdp, 'TaskDuration')
    await watchInputOverlap(composer)
    const started = performance.now()
    await composer.press('Enter')
    const visibleReply = await page.waitForFunction(({ selector, first }) => {
      const reply = document.querySelector(selector)
      return reply?.checkVisibility({ checkVisibilityCSS: true }) === true && reply.textContent?.includes(first)
    }, { selector: STREAM, first: FIRST })
    const first = performance.now() - started
    const input = await measure(page, async () => {
      await page.keyboard.type('next synthetic question')
      expect(await composer.inputValue()).toBe('next synthetic question')
    })
    await visibleReply.dispose()
    expect(await composer.getAttribute('data-benchmark-input-overlap'),
      JSON.stringify({ first, input, witness: await composer.getAttribute('data-benchmark-input-witness') })).toBe('true')
    await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
    await records.locator(`[data-chat-turn="${HISTORY_TURNS + 1}"]`).getByText(DONE, { exact: false }).waitFor()
    await painted(page)
    const streamWall = performance.now() - started
    const streamTask = ((await metric(cdp, 'TaskDuration')) - beforeTask) * 1000
    await cdp.send('HeapProfiler.collectGarbage')
    const heapMb = (await metric(cdp, 'JSHeapUsedSize')) / 1048576
    const nodes = await page.locator('*').count()
    await watchInputOverlap(composer)
    await page.keyboard.type('!')
    expect(await composer.getAttribute('data-benchmark-input-overlap')).toBe('false')
    expect(scaffold.pageErrors).toEqual([])
    return { open, scroll, trajectory, first, input, streamWall, streamTask, heapMb, nodes }
  } finally {
    await scaffold.close()
  }
}

it('opens, scrolls and continues a synthetic 240-turn Native Session', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-browser-benchmark-'))
  try {
    const history = syntheticHistory()
    const script = join(directory, 'reply.json')
    await writeFile(script, JSON.stringify([{ kind: 'chunks', chunks: syntheticReply() }]))
    const samples: Awaited<ReturnType<typeof takeSample>>[] = []
    for (let sample = 0; sample < SAMPLES; sample++) {
      const result = await takeSample(history, script)
      samples.push(result)
      console.log(JSON.stringify({ benchmark: 'long-session-browser/sample', sample, ...result }))
    }
    const median = Object.fromEntries(Object.keys(samples[0]!).map((key) => {
      const values = samples.map(sample => sample[key as keyof typeof sample]).toSorted((left, right) => left - right)
      return [key, values[Math.floor(values.length / 2)]]
    }))
    console.log(JSON.stringify({ benchmark: 'long-session-browser/median', turns: HISTORY_TURNS,
      bytes: Buffer.byteLength(history), deltas: DELTAS, paceMs: PACE_MS, median }))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
