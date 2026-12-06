/** Keyless replay of the Web Fleet tools that create and archive a child Session. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ToolCallId } from '@redspark/rsh-llm'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const childScript = fileURLToPath(new URL('../../../../../snapshots/native-acp/text-turn/session.v3.jsonl', import.meta.url))
const prompt = '请把检查任务交给一个子 Agent，然后归档它'
const reply = 'Fleet archive is recorded.'
const createId = ToolCallId('native-fleet-create')
const archiveId = ToolCallId('native-fleet-archive')
const createArgs = JSON.stringify({ description: 'Reviewer', prompt: 'Inspect the diff' })
const archiveArgs = JSON.stringify({ agent_id: '{{fromRequest:Created child Agent ([0-9a-f-]{36})}}' })
const replay: ReplayEntry[] = [
  { kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: createId, name: 'create_subagent', argumentsDelta: createArgs },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: createId, name: 'create_subagent', arguments: createArgs } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ] },
  { kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: archiveId, name: 'archive_subagent', argumentsDelta: archiveArgs },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: archiveId, name: 'archive_subagent', arguments: archiveArgs } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ] },
  { kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: reply },
    { type: 'block-end', index: 0, block: { type: 'text', text: reply } },
    { type: 'finish', reason: { kind: 'stop' } },
  ] },
]

it('creates and archives a Fleet child through the Web tools without a live model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-fleet-tools-'))
  try {
    const script = join(directory, 'replay.json')
    await writeFile(script, JSON.stringify(replay))
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm'],
      replay: { file: script, overrideFile: script, childFiles: [childScript] },
    })
    try {
      const { page } = scaffold
      await connectNativeWorkspace(page, scaffold.workspaceCwd)
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt)
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      const records = page.getByLabel('Session records')
      await records.getByText(reply, { exact: true }).waitFor({ timeout: 20_000 })
      const listed = await scaffold.rpc<readonly { readonly header: {
        readonly id: string
        readonly origin?: string
        readonly parentSession?: string
      } }[]>('session/list')
      if (!listed.ok) throw new Error(listed.error.message)
      const parent = listed.value.find(item => item.header.origin !== 'subagent')
      const child = listed.value.find(item => item.header.origin === 'subagent')
      if (parent === undefined || child === undefined) throw new Error('expected a persisted Fleet child')
      expect(child.header.parentSession).toBe(parent.header.id)
      const fleet = await scaffold.rpc<{ readonly archived: readonly string[] }>('fleet/settings', { sessionId: parent.header.id })
      if (!fleet.ok) throw new Error(fleet.error.message)
      expect(fleet.value.archived).toContain(child.header.id)
      const history = await scaffold.rpc<{ readonly events: readonly {
        readonly type: string
        readonly data: {
          readonly name?: string
          readonly text?: string
          readonly content?: readonly { readonly type: string; readonly text?: string }[]
          readonly message?: { readonly content?: readonly { readonly type: string; readonly text?: string }[] }
        }
      }[] }>('session/history', { sessionId: parent.header.id })
      if (!history.ok) throw new Error(history.error.message)
      const names = history.value.events.filter(event => event.type === 'tool/call').map(event => event.data.name)
      expect(names).toEqual(['create_subagent', 'archive_subagent'])
      const textOf = (value: unknown): string => {
        if (typeof value === 'string') return value
        if (Array.isArray(value)) return value.map(textOf).join('')
        if (value !== null && typeof value === 'object') return Object.values(value).map(textOf).join('')
        return ''
      }
      const results = history.value.events.filter(event => event.type === 'tool/result').map(event => textOf(event.data))
      expect(results.some(text => text.includes(`Created child Agent ${child.header.id}`))).toBe(true)
      expect(results.some(text => text.includes('Child Agent archived'))).toBe(true)
      const archivedAt = history.value.events.findIndex(event => event.type === 'tool/result'
        && textOf(event.data).includes('Child Agent archived'))
      const followed = history.value.events.slice(archivedAt + 1).some(event => event.type === 'assistant/message'
        && textOf(event.data).includes(reply))
      expect(followed).toBe(true)
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
