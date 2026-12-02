/** Native conversation renders the durable outcome of an output-capped model turn. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const prompt = 'Write a long introduction.'
const partial = 'This introduction ends before the next paragraph.'
const notice = 'Output token limit reached'
const replay: readonly ReplayEntry[] = [{ kind: 'chunks', chunks: [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: partial },
  { type: 'block-end', index: 0, block: { type: 'text', text: partial } },
  { type: 'finish', reason: { kind: 'max-tokens' } },
] }]

it('preserves a partial reply and restores its output limit notice on reload', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-output-limit-'))
  try {
    const script = join(directory, 'replay.json')
    await writeFile(script, JSON.stringify(replay))
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm'],
      replay: { file: script, overrideFile: script },
    })
    try {
      const { page } = scaffold
      await connectNativeWorkspace(page, scaffold.workspaceCwd)
      const composer = page.getByRole('textbox', { name: 'Message', exact: true })
      await composer.fill(prompt)
      await composer.press('Enter')

      const transcript = page.getByLabel('Session records')
      const turn = transcript.locator('[data-chat-turn="1"]')
      const warning = turn.getByRole('status').filter({ hasText: notice })
      await warning.waitFor()
      await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
      const beforeReload = await turn.innerText()
      expect(beforeReload.indexOf(partial)).toBeGreaterThanOrEqual(0)
      expect(beforeReload.indexOf(notice)).toBeGreaterThan(beforeReload.indexOf(partial))

      await page.reload()
      const tree = page.getByRole('tree', { name: 'Workspaces', exact: true })
      await tree.getByRole('treeitem').filter({ hasText: prompt }).last().click()
      await warning.waitFor()
      expect(await turn.getByText(partial, { exact: true }).count()).toBe(1)
      expect(await warning.count()).toBe(1)
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
