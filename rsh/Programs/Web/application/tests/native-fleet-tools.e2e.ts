/** Keyless replay of the Web Fleet tools that create and archive a child Session. */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import { normalizeSessionSnapshots } from '@redspark/rsh-session-snapshot'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const scenario = fileURLToPath(new URL('../../../../../snapshots/web/native-fleet-tools', import.meta.url))
const childScript = fileURLToPath(new URL('../../../../../snapshots/native-acp/text-turn/session.v3.jsonl', import.meta.url))
const prompt = '请把检查任务交给一个子 Agent，然后归档它'
const reply = 'Fleet archive is recorded.'

it('creates and archives a Fleet child through the Web tools without a live model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-fleet-tools-'))
  const requestLog = join(directory, 'requests.jsonl')
  const archiveRelease = join(directory, 'archive-release')
  const parentOverride = join(directory, 'replay.override.json')
  const parentScript = JSON.parse(await readFile(join(scenario, 'replay.override.json'), 'utf8')) as ReplayEntry[]
  const archiveCall = parentScript[1]
  if (archiveCall?.kind !== 'chunks') throw new Error('missing archive replay call')
  archiveCall.waitFile = archiveRelease
  await writeFile(parentOverride, JSON.stringify(parentScript))
  try {
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm', 'time-context', 'skill-filesystem', 'creation-skills'],
      replay: {
        file: parentOverride,
        overrideFile: parentOverride,
        childFiles: [childScript],
        requestLog,
      },
    })
    try {
      const { page } = scaffold
      await connectNativeWorkspace(page, scaffold.workspaceCwd)
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt)
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      await expect.poll(async () => {
        const listed = await scaffold.rpc<readonly { readonly header: { readonly id: string; readonly origin?: string } }[]>('session/list')
        if (!listed.ok) return 'list-failed'
        const child = listed.value.find(item => item.header.origin === 'subagent')
        if (child === undefined) return 'absent'
        const history = await scaffold.rpc<{ readonly events: readonly {
          readonly type: string
          readonly data: { readonly reason?: { readonly kind: string } }
        }[] }>('session/history', { sessionId: child.header.id })
        if (!history.ok) return history.error.message
        const end = history.value.events.find(event => event.type === 'turn/end')
        return end?.data.reason?.kind ?? 'running'
      }, { timeout: 20_000 }).toBe('completed')
      await writeFile(archiveRelease, '')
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
      const calls = (await readFile(requestLog, 'utf8')).trim().split('\n').map(line =>
        JSON.parse(line) as { sessionId: string; texts: string[] })
      const parentCalls = calls.filter(entry => entry.sessionId === parent.header.id)
      expect(parentCalls[2]?.texts.join('\n')).toContain('Child Agent archived')
      await expect.poll(async () => {
        const history = await scaffold.rpc<{ readonly events: readonly {
          readonly type: string
          readonly data: { readonly reason?: { readonly kind: string } }
        }[] }>('session/history', { sessionId: parent.header.id })
        if (!history.ok) return history.error.message
        const events = history.value.events
        const completedTurns = events.filter(event => event.type === 'turn/end' && event.data.reason?.kind === 'completed')
        if (completedTurns.length < 2) return 'continuing'
        const latestTurnEnd = events.findLastIndex(event => event.type === 'turn/end')
        const restored = events.slice(latestTurnEnd + 1).some(event => event.type === 'session/end-seed')
        return restored ? 'restored' : 'awaiting-restore'
      }, { timeout: 20_000 }).toBe('restored')
      const files: string[] = []
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name)
          if (entry.isDirectory()) await walk(path)
          else if (entry.name.endsWith('.jsonl')) files.push(path)
        }
      }
      await walk(scaffold.sessionRoot)
      const raw = await Promise.all(files.map(async path => ({ path, text: await readFile(path, 'utf8') })))
      const headerId = (log: string): string | undefined => {
        const line = log.split('\n').find(item => item.includes('"type":"session"'))
        if (line === undefined) return undefined
        const record = JSON.parse(line) as { id?: string }
        return record.id
      }
      const parentLog = raw.find(item => headerId(item.text) === parent.header.id)
      const childLog = raw.find(item => headerId(item.text) === child.header.id)
      if (parentLog === undefined || childLog === undefined) throw new Error('missing persisted Fleet sessions')
      const [parentNormalized, childNormalized] = normalizeSessionSnapshots(
        [parentLog.text, childLog.text], { cwd: scaffold.workspaceCwd, sessionIds: [] })
      const withVersion = (log: string): string => {
        const lines = log.split('\n')
        const header = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
        const { type: _type, version: _version, ...rest } = header
        lines[0] = JSON.stringify({ type: 'session', version: 3, ...rest })
        return lines.join('\n')
      }
      expect(withVersion(parentNormalized ?? '')).toBe(await readFile(join(scenario, 'session.v3.jsonl'), 'utf8'))
      expect(withVersion(childNormalized ?? '')).toBe(await readFile(join(scenario, 'session.1.v3.jsonl'), 'utf8'))
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
