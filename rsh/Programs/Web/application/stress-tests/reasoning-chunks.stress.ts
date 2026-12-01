/** Native browser responsiveness while the Host consumes a synthetic reasoning burst. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StreamChunk } from '@redspark/rsh-llm'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import { expect, it, onTestFailed } from 'vitest'
import { launchNativeWeb } from '../tests/native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from '../tests/support.ts'

const CHUNK_COUNT = 100_000
const MARKER = 'SYNTHETIC_REASONING_COMPLETE'
const ANSWER = 'Native reasoning stress complete.'
const MAIN_THREAD_DELAY_BUDGET_MS = 250

function reasoningBurst(): ReplayEntry {
  const deltas = Array.from({ length: CHUNK_COUNT }, (_, index) => index === CHUNK_COUNT - 1 ? MARKER : 'x')
  const chunks: StreamChunk[] = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    ...deltas.map(text => ({ type: 'reasoning-delta', index: 0, text } as const)),
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: deltas.join('') } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: ANSWER },
    { type: 'block-end', index: 1, block: { type: 'text', text: ANSWER } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  return { kind: 'chunks', chunks }
}

it('keeps draft input responsive during a 100,000-chunk Native reasoning turn', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-reasoning-stress-'))
  try {
    const script = join(directory, 'reasoning.json')
    await writeFile(script, JSON.stringify([reasoningBurst()]))
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm'],
      replay: { file: script, overrideFile: script, paceMs: 0 },
      headless: process.env.RSH_WEB_STRESS_HEADFUL !== '1',
    })
    try {
      const { page } = scaffold
      onTestFailed(() => saveFailureShot(page, 'native-stress-reasoning-chunks'))
      await connectNativeWorkspace(page, scaffold.workspaceCwd)
      const composer = page.getByRole('textbox', { name: 'Message', exact: true })
      await composer.fill('Run the synthetic reasoning burst.')
      const heartbeat = await page.evaluateHandle(() => {
        const period = 50
        const state = { previous: performance.now(), samples: 0, maximumDelayMs: 0, timer: 0 }
        state.timer = window.setInterval(() => {
          const now = performance.now()
          state.maximumDelayMs = Math.max(state.maximumDelayMs, now - state.previous - period)
          state.previous = now
          state.samples++
        }, period)
        return state
      })
      await composer.evaluate((element) => {
        element.addEventListener('input', (event) => {
          if (!event.isTrusted) return
          const previousDelay = Number(element.getAttribute('data-stress-input-delay'))
          const delay = Math.max(previousDelay, performance.now() - event.timeStamp)
          element.setAttribute('data-stress-input-delay', String(delay))
          element.setAttribute('data-stress-input-busy', String(
            element.getAttribute('data-stress-input-busy') !== 'false'
              && document.querySelector('button[aria-label="Stop"]') !== null,
          ))
        })
      })
      await composer.press('Enter')
      await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
      await page.keyboard.type('next draft')
      expect(await composer.inputValue()).toBe('next draft')
      expect(await composer.getAttribute('data-stress-input-busy')).toBe('true')
      const inputDelay = await composer.getAttribute('data-stress-input-delay')
      expect(inputDelay).not.toBeNull()
      const records = page.getByLabel('Session records')
      await records.getByText(ANSWER, { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
      const report = await heartbeat.evaluate((state) => {
        window.clearInterval(state.timer)
        return { heartbeatSamples: state.samples, maximumDelayMs: state.maximumDelayMs }
      })
      await heartbeat.dispose()
      console.log(JSON.stringify({ stress: 'native-reasoning-chunks', emitted: CHUNK_COUNT, ...report,
        maximumTrustedInputDelayMs: Number(inputDelay) }))
      expect(report.heartbeatSamples).toBeGreaterThan(0)
      expect(report.maximumDelayMs).toBeLessThan(MAIN_THREAD_DELAY_BUDGET_MS)
      expect(Number(inputDelay)).toBeLessThan(MAIN_THREAD_DELAY_BUDGET_MS)
      await records.getByRole('button', { name: /Thought/u }).click()
      const reasoning = records.getByText(MARKER, { exact: false })
      expect(await reasoning.textContent()).toBe('x'.repeat(CHUNK_COUNT - 1) + MARKER)
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
