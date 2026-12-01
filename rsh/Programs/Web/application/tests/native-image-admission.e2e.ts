/** Replays Native image admission and opens durable images in Conversation and Trajectory. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const PROMPT = '/compact Review the attached images.'
const REPLY = 'The images were received.'
const PNG = new URL('../../../../../snapshots/web/native-conversation/image.png', import.meta.url)
const replay: readonly ReplayEntry[] = [{ kind: 'chunks', chunks: [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: REPLY },
  { type: 'block-end', index: 0, block: { type: 'text', text: REPLY } },
  { type: 'finish', reason: { kind: 'stop' } },
] }]

async function imageTransfer(page: Page, names: readonly string[]) {
  return page.evaluateHandle(({ bytes, names }) => {
    const transfer = new DataTransfer()
    for (const name of names) transfer.items.add(new File([Uint8Array.from(bytes)], name, { type: 'image/png' }))
    return transfer
  }, { bytes: [...await readFile(PNG)], names })
}

it('shows one admitted image message, with the original images available in both views', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-image-admission-'))
  try {
    const script = join(directory, 'replay.json')
    await writeFile(script, JSON.stringify(replay))
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm'],
      configure: row => row.id === 'attachments'
        ? { ...row, config: { maxImagesPerMessage: 2, maxImageDimension: 8 } } : row,
      replay: { file: script, overrideFile: script,
        providers: [{ id: 'mock', models: [{ id: 'fixture', inputModalities: ['text', 'image'] }] }] },
    })
    const releaseAdmission = Promise.withResolvers<undefined>()
    try {
      const { page } = scaffold
      await connectNativeWorkspace(page, scaffold.workspaceCwd)
      const composer = page.getByRole('textbox', { name: 'Message', exact: true })
      const input = page.getByLabel('Add images', { exact: true })
      const transcript = page.getByLabel('Session records')
      const send = page.getByRole('button', { name: 'Send', exact: true })
      const remove = (name: string) => page.getByRole('button', { name: `Remove image ${name}`, exact: true })

      const large = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 9
        canvas.height = 1
        return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length)
      })
      await composer.fill(PROMPT)
      await input.setInputFiles({ name: 'wide.png', mimeType: 'image/png', buffer: Buffer.from(large, 'base64') })
      await send.click()
      const refusal = page.getByRole('alert').filter({ hasText: 'Request failed' })
      await refusal.getByText('Details', { exact: true }).click()
      await refusal.getByText(/per-side pixel limit/u).waitFor()
      await expect.poll(() => composer.inputValue()).toBe(PROMPT)
      expect(await transcript.getByText(PROMPT, { exact: true }).count()).toBe(0)
      await remove('wide.png').click()
      await remove('wide.png').waitFor({ state: 'detached' })

      const pasted = await imageTransfer(page, ['first.png', 'second.png'])
      await composer.evaluate((element, clipboardData) => {
        element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
      }, pasted)
      await pasted.dispose()
      await remove('first.png').waitFor()
      await remove('second.png').waitFor()
      expect(await page.getByRole('button', { name: /^Remove image /u }).evaluateAll(
        buttons => buttons.map(button => button.getAttribute('aria-label')),
      )).toEqual(['Remove image first.png', 'Remove image second.png'])
      await remove('first.png').click()

      const dropped = await imageTransfer(page, ['third.png', 'fourth.png'])
      await page.locator('body').dispatchEvent('dragenter', { dataTransfer: dropped, bubbles: true, cancelable: true })
      await page.getByText('Drop images here', { exact: true }).waitFor()
      await page.locator('body').dispatchEvent('drop', { dataTransfer: dropped, bubbles: true, cancelable: true })
      await dropped.dispose()
      await page.getByText('Drop images here', { exact: true }).waitFor({ state: 'hidden' })
      await page.getByText('The message has reached its image count limit.', { exact: true }).waitFor()
      await remove('third.png').waitFor()
      expect(await remove('fourth.png').count()).toBe(0)

      let content: unknown
      await page.route(url => url.pathname === '/api/session/start', async (route) => {
        const request = route.request()
        if (request.method() === 'POST') {
          const body = request.postDataJSON() as { method?: string; payload?: { content?: unknown } } | null
          if (body?.method === 'session/start') {
            content = body.payload?.content
            await releaseAdmission.promise
          }
        }
        await route.continue()
      })
      await send.click()
      await expect.poll(() => content, { timeout: 10_000 }).toMatchObject([
        { type: 'text', text: PROMPT }, { type: 'image', name: 'second.png' }, { type: 'image', name: 'third.png' },
      ])
      expect(await composer.inputValue()).toBe('')
      expect(await transcript.getByText(PROMPT, { exact: true }).count()).toBe(0)
      releaseAdmission.resolve(undefined)

      await transcript.getByText(REPLY, { exact: true }).waitFor()
      await send.waitFor()
      expect(await transcript.getByText(PROMPT, { exact: true }).count()).toBe(1)
      await transcript.getByRole('button', { name: 'Open original image: second.png' }).click()
      const lightbox = page.getByRole('dialog', { name: 'Image preview' })
      await lightbox.getByRole('img', { name: 'second.png', exact: true }).waitFor()
      await lightbox.getByRole('button', { name: 'Close image preview' }).click()

      await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
      const ledger = page.getByRole('tabpanel', { name: 'Trajectory', exact: true })
      await ledger.locator('tr[data-trajectory-row-key]').filter({ hasText: PROMPT }).first().click()
      const detail = ledger.locator('#trajectory-detail-panel')
      const thumbnail = detail.getByRole('img', { name: 'second.png', exact: true })
      await thumbnail.waitFor()
      await expect.poll(() => thumbnail.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(1)
      const other = detail.getByRole('img', { name: 'third.png', exact: true })
      await other.waitFor()
      await detail.getByRole('button', { name: 'Open original image: third.png' }).click()
      await lightbox.getByRole('img', { name: 'third.png', exact: true }).waitFor()
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      releaseAdmission.resolve(undefined)
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
