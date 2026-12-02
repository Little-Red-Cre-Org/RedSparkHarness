/** A Native scheduled reminder appears in its originating conversation. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolCallId } from '@redspark/rsh-llm'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const reminder = 'Review the Native deployment log'
const reply = 'The reminder is set.'
const callId = ToolCallId('native-schedule-after')
const prompt = '提醒我检查部署日志'
const args = JSON.stringify({ action: 'create', title: reminder, prompt, after_seconds: 2 })
const replay: ReplayEntry[] = [
  { kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: callId, name: 'task_schedule', argumentsDelta: args },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: 'task_schedule', arguments: args } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ] },
  { kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: reply },
    { type: 'block-end', index: 0, block: { type: 'text', text: reply } },
    { type: 'finish', reason: { kind: 'stop' } },
  ] },
]

it('dispatches a one-shot reminder without creating a second Session', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-schedule-after-'))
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
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt)
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      const records = page.getByLabel('Session records')
      await records.getByText(reply, { exact: true }).waitFor()
      const listed = await scaffold.rpc<readonly { readonly header: { readonly id: string } }[]>('session/list')
      if (!listed.ok) throw new Error(listed.error.message)
      expect(listed.value).toHaveLength(1)
      const sessionId = listed.value[0]?.header.id
      await expect.poll(async () => {
        const history = await scaffold.rpc<{ readonly events: readonly {
          readonly type: string
          readonly data: { readonly source?: { readonly plugin?: string }; readonly id?: string }
        }[] }>(
          'session/history', { sessionId })
        if (!history.ok) throw new Error(history.error.message)
        return history.value.events.filter(event => event.type === 'user/message'
          && event.data.source?.plugin === 'task-scheduler').map(event => event.data.id)
      }, { timeout: 15_000 }).toEqual([expect.stringMatching(/^reminder-/u)])
      const afterReminder = await scaffold.rpc<readonly { readonly header: { readonly id: string } }[]>('session/list')
      if (!afterReminder.ok) throw new Error(afterReminder.error.message)
      expect(afterReminder.value.map(({ header }) => header.id)).toEqual([sessionId])
      await page.reload()
      await page.getByRole('treeitem', { name: new RegExp(prompt, 'u') }).click()
      await records.getByText(reminder, { exact: false }).first().waitFor()
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
