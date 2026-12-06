/** Keyless replay of the Web Fleet tools that create and archive a child Session. */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeSessionSnapshots } from '@redspark/rsh-session-snapshot'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const scenario = fileURLToPath(new URL('../../../../../snapshots/web/native-fleet-tools', import.meta.url))
const childScript = fileURLToPath(new URL('../../../../../snapshots/native-acp/text-turn/session.v3.jsonl', import.meta.url))
const prompt = '请把检查任务交给一个子 Agent，然后归档它'
const reply = 'Fleet archive is recorded.'

/** The child can finish or be stopped before archive; both notices are one settlement. */
function stabilizeFleetLog(log: string, child: boolean): string {
  const settled = log
    .replaceAll('Background subagent {{session:2}} finished and will do no further work unless you send it more.',
      'Background subagent {{session:2}} settled.')
    .replaceAll('Background subagent {{session:2}} was stopped before it finished.',
      'Background subagent {{session:2}} settled.')
  return child
    ? settled.replaceAll('"kind":"aborted","reason":{"kind":"parent"}', '"kind":"settled"')
      .replaceAll('"kind":"completed"', '"kind":"settled"')
    : settled
}

it('creates and archives a Fleet child through the Web tools without a live model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsh-native-fleet-tools-'))
  const requestLog = join(directory, 'requests.jsonl')
  try {
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm', 'time-context', 'skill-filesystem', 'creation-skills'],
      replay: {
        file: join(scenario, 'replay.override.json'),
        overrideFile: join(scenario, 'replay.override.json'),
        childFiles: [childScript],
        requestLog,
      },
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
      const calls = (await readFile(requestLog, 'utf8')).trim().split('\n').map(line =>
        JSON.parse(line) as { sessionId: string; texts: string[] })
      const parentCalls = calls.filter(entry => entry.sessionId === parent.header.id)
      expect(parentCalls[2]?.texts.join('\n')).toContain('Child Agent archived')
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
      expect(withVersion(stabilizeFleetLog(parentNormalized ?? '', false))).toBe(await readFile(join(scenario, 'session.v3.jsonl'), 'utf8'))
      expect(withVersion(stabilizeFleetLog(childNormalized ?? '', true))).toBe(await readFile(join(scenario, 'session.1.v3.jsonl'), 'utf8'))
      expect(scaffold.pageErrors).toEqual([])
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
