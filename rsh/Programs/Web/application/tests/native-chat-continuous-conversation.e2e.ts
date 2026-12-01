/** A long Native Web conversation grows through the shipped composer and replay model. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const TURN_COUNT = 12
const FENCE_START = '```ts\nconst first: number = 1\n'
const FENCE_BODY = 'const second = "two"\n'
const FENCE_END = 'let tail = second\n```'

function reply(parts: string[]): ReplayEntry {
  return { kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    ...parts.map(text => ({ type: 'text-delta', index: 0, text } as const)),
    { type: 'block-end', index: 0, block: { type: 'text', text: parts.join('') } },
    { type: 'finish', reason: { kind: 'stop' } },
  ] }
}

it('keeps twelve submitted turns in one Session and highlights a growing fence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-continuous-'))
  try {
    const script = join(directory, 'replay.json')
    await writeFile(script, JSON.stringify([
      ...Array.from({ length: TURN_COUNT - 1 }, (_, index) => reply([`Native answer ${index + 1}.`])),
      reply([FENCE_START, ...Array.from({ length: 18 }, () => '\n'), FENCE_BODY,
        ...Array.from({ length: 18 }, () => '\n'), FENCE_END]),
    ] satisfies ReplayEntry[]))
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm'],
      replay: { file: script, overrideFile: script, paceMs: 120 },
    })
    try {
      const { page } = scaffold
      await connectNativeWorkspace(page, scaffold.workspaceCwd, 'en')
      const composer = page.getByRole('textbox', { name: 'Message', exact: true })
      const records = page.getByLabel('Session records')
      for (let turn = 1; turn <= TURN_COUNT; turn++) {
        await composer.fill(`Native prompt ${turn}.`)
        await page.getByRole('button', { name: 'Send', exact: true }).click()
        if (turn < TURN_COUNT) {
          await records.getByText(`Native answer ${turn}.`, { exact: true }).waitFor()
          await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
        }
      }
      const fence = records.locator('pre.shiki').filter({ hasText: 'const first' })
      const stop = page.getByRole('button', { name: /Stop/u })
      await fence.locator('span[style]').first().waitFor()
      expect(await stop.isVisible()).toBe(true)
      const conversation = page.getByRole('tabpanel', { name: 'Conversation', exact: true })
      await conversation.evaluate((panel) => { panel.scrollTop = 0 })
      await fence.filter({ hasText: 'const second' }).waitFor()
      expect(await stop.isVisible()).toBe(true)
      expect(await conversation.evaluate(panel => panel.scrollTop)).toBe(0)
      await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
      await conversation.evaluate((panel) => { panel.scrollTop = panel.scrollHeight })
      await fence.filter({ hasText: 'let tail = second' }).waitFor({ timeout: 10_000 })
      expect(await records.locator('[class*="ChatPresentation_userBubble"]').count()).toBe(TURN_COUNT)
      expect(await records.getByText('Native answer 1.', { exact: true }).count()).toBe(1)
      const sessions = await scaffold.rpc<readonly { readonly blank: boolean }[]>('session/list')
      expect(sessions).toMatchObject({ ok: true, value: [{ blank: false }] })
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
