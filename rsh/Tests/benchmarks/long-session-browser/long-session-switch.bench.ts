/**
 * Opt-in Chromium stress samples for transcript switching and large JSONL histories.
 * The scaffold owns the temporary file, Host process and browser.
 */
import { closeSync, mkdirSync, openSync, statSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SESSION_FORMAT_VERSION, SessionId } from '@redspark/rsh-session'
import { expect, it } from 'vitest'
import { generationLogPath } from '../../../Engine/session/session-persistence-jsonl/src/format.ts'
import { createChatScrollFixture } from '../../../Programs/Web/application/tests/chat-scroll-fixture.ts'
import { launchNativeWeb } from '../../../Programs/Web/application/tests/native-scaffold.ts'
import { connectNativeWorkspace } from '../../../Programs/Web/application/tests/support.ts'

const runStress = process.env.RSH_LONG_CHAT_STRESS === '1'
const KEEP = ['app', 'session-controller', 'agents', 'session-execution', 'tools', 'model-execution', 'agent-presets',
  'fs', 'sandbox-policy', 'storage', 'credentials', 'settings', 'storage-hub', 'storage-json', 'storage-domain', 'workspace'] as const

it.runIf(runStress)('measures a deterministic long Session in Chromium', async () => {
  const turns = 1_800
  const history = createChatScrollFixture({ markerPrefix: 'PERF', title: 'Long Native conversation', turns })
  const other = createChatScrollFixture({ markerPrefix: 'OTHER', title: 'Other Native conversation', turns: 2 })
  const scaffold = await launchNativeWeb({
    keep: KEEP,
    seeds: [{ text: history.log, seedId: 'native-history' }, { text: other.log, seedId: 'native-other' }],
  })
  try {
    const { page } = scaffold
    await connectNativeWorkspace(page, scaffold.workspaceCwd, 'en')
    const entry = page.getByRole('treeitem', { name: /Long Native conversation/u })
    const short = page.getByRole('treeitem', { name: /Other Native conversation/u })
    const conversation = page.getByRole('tabpanel', { name: 'Conversation', exact: true })
    const records = conversation.getByLabel('Session records')
    const last = records.getByText(history.markers.assistant(turns)).first()
    const shortLast = records.getByText(other.markers.assistant(other.turns)).first()
    const historyReplies: { bytes: number; afterSeq: number | undefined }[] = []
    page.on('response', (response) => {
      if (!response.url().endsWith('/api/session/history')) return
      const request = response.request()
      const fields = request.postDataJSON() as { payload: { afterSeq?: number } }
      void request.sizes().then(
        ({ responseBodySize }) => { historyReplies.push({ bytes: responseBodySize, afterSeq: fields.payload.afterSeq }) },
        () => { /* Teardown can close the request before Chromium reports its size. */ },
      )
    })
    for (let index = 0; index < 4; index += 1) {
      await page.evaluate(() => {
        performance.clearMarks()
        const started = performance.now()
        const gaps: number[] = []
        const tasks: number[] = []
        const observer = new PerformanceObserver((list) => {
          for (const item of list.getEntries()) tasks.push(item.duration)
        })
        observer.observe({ entryTypes: ['longtask'] })
        let frame = 0
        let previous = started
        function observe(now: number) {
          gaps.push(now - previous)
          previous = now
          frame = requestAnimationFrame(observe)
        }
        frame = requestAnimationFrame(observe)
        Reflect.set(window, 'longChatSample', () => new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => {
            cancelAnimationFrame(frame)
            observer.disconnect()
            resolve({ elapsed: Math.round(performance.now() - started),
              maxFrame: Math.round(Math.max(...gaps)), longTaskCount: tasks.length,
              totalLongTasks: Math.round(tasks.reduce((sum, task) => sum + task, 0)),
              dom: document.querySelector('[aria-label="Session records"]')?.querySelectorAll('*').length })
          }))
        }))
      })
      await entry.click()
      await last.waitFor({ timeout: 60000 })
      await expect.poll(() => conversation.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(48)
      const firstPaint = await page.evaluate(() => Reflect.get(window, 'longChatSample')())
      await page.waitForTimeout(750)
      await conversation.evaluate((node) => { node.scrollTop = 0 })
      await expect.poll(() => conversation.evaluate(node => node.scrollTop)).toBeLessThan(48)
      await records.getByText(history.markers.user(1)).first().waitFor()
      console.log(JSON.stringify({ sample: index + 1, turns, fixtureBytes: Buffer.byteLength(history.log),
        firstPaint, historyReplies: historyReplies.splice(0) }))
      await short.click()
      await shortLast.waitFor()
    }
    expect(scaffold.pageErrors).toEqual([])
  } finally {
    await scaffold.close()
  }
})

it.runIf(runStress)('reports the result of opening a gigabyte-sized Session', async () => {
  const turns = 8_640
  const history = createChatScrollFixture({ markerPrefix: 'GIGA', title: 'Gigabyte Native conversation', turns })
  const other = createChatScrollFixture({ markerPrefix: 'OTHER', title: 'Other Native conversation', turns: 2 })
  let fixtureBytes = 0
  let recordedInputTokens = 0
  const scaffold = await launchNativeWeb({
    keep: KEEP,
    env: { NODE_OPTIONS: '--max-old-space-size=2400' },
    seeds: [{ text: other.log, seedId: 'native-other' }],
    prepareProfile(profile) {
      const home = dirname(dirname(profile))
      const cwd = join(home, 'proj')
      const path = generationLogPath(join(home, 'sessions'), cwd, SessionId('gigabyte-history'), SESSION_FORMAT_VERSION, 'none')
      mkdirSync(dirname(path), { recursive: true })
      const fd = openSync(path, 'w')
      const output = Array.from({ length: 9216 }, (_, index) => `[build ${index}] completed local compile and validation: ok\n`).join('')
      try {
        for (const line of history.log.trimEnd().split('\n')) {
          const event = JSON.parse(line)
          if (event.type === 'session') {
            event.id = 'gigabyte-history'
            event.cwd = cwd
          } else if (event.type === 'system/message') {
            event.data.message.content[0].text = 'Answer the user.'
          } else if (event.type === 'tool/result' && event.data.turn <= turns - 80) {
            event.data.message.content[0].content[0].text += '\n' + output
          } else if (event.type === 'assistant/message') {
            event.data.usage.inputTokens *= 4
            recordedInputTokens += event.data.usage.inputTokens
          }
          writeSync(fd, JSON.stringify(event) + '\n')
        }
      } finally {
        closeSync(fd)
      }
      fixtureBytes = statSync(path).size
      console.log(JSON.stringify({ fixtureBytes, turns, recordedInputTokens }))
      expect(fixtureBytes).toBeGreaterThan(1_000_000_000)
      expect(recordedInputTokens).toBeGreaterThan(1_000_000_000)
    },
  })
  try {
    const { page } = scaffold
    const started = Date.now()
    const requests: { endpoint: string; status: number; endedMs: number }[] = []
    page.on('response', (response) => {
      const endpoint = new URL(response.url()).pathname
      if (endpoint.startsWith('/api/session/')) requests.push({ endpoint, status: response.status(), endedMs: Date.now() - started })
    })
    await connectNativeWorkspace(page, scaffold.workspaceCwd, 'en')
    await page.getByRole('treeitem', { name: /Other Native conversation/u }).click()
    await page.getByText(other.markers.assistant(other.turns)).first().waitFor()
    const clicked = Date.now()
    await page.getByRole('treeitem', { name: /Gigabyte Native conversation/u }).click()
    const outcome = await page.getByText(history.markers.assistant(turns)).first().waitFor({ timeout: 20000 })
      .then(() => 'latest message rendered', () => 'latest message missing after 20 seconds')
    console.log(JSON.stringify({ fixtureBytes, outcome, afterClickMs: Date.now() - clicked, requests,
      notices: (await page.getByRole('alert').allTextContents()).map(text => text.slice(0, 240)), errors: scaffold.pageErrors }))
  } finally {
    await scaffold.close()
  }
})
