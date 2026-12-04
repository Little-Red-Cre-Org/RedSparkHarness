/** The shipped Web command downloads the canonical Session archive. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../../../snapshots/web/message-feedback-protocol/session.v3.jsonl', import.meta.url))
const SESSION_ID = 'native-session-log-export'

it('downloads the stored Session from /export through the authenticated Web Host', async () => {
  const title = 'Session archive fixture'
  const fixture = (await readFile(FIXTURE, 'utf8')).trimEnd()
  const titleEvent = { type: 'session/title', data: { title, messageSeqs: [], source: { kind: 'user' } } }
  const text = `${fixture}\n${JSON.stringify(titleEvent)}\n`
  const scaffold = await launchNativeWeb({ drop: ['pi-ai'], seed: { text, seedId: SESSION_ID } })
  try {
    const { page, url } = scaffold
    const archiveUrl = new URL('/api/session.export', url)
    archiveUrl.searchParams.set('sessionId', SESSION_ID)
    expect((await fetch(archiveUrl)).status).toBe(401)
    const preflight = await page.request.head(archiveUrl.href)
    expect(preflight.status()).toBe(200)
    expect((await preflight.body()).length).toBe(0)

    await connectNativeWorkspace(page, scaffold.workspaceCwd)
    await page.getByRole('treeitem').filter({ hasText: title }).click({ timeout: 15_000 })
    await page.getByLabel('Session records').getByText('A useful answer.', { exact: true }).waitFor({ state: 'visible' })
    const input = page.getByRole('textbox', { name: 'Message' })
    await expect.poll(
      () => scaffold.rpc<{ commands: { name: string }[] }>('session/commands', { sessionId: SESSION_ID }),
      { timeout: 15_000 },
    ).toMatchObject({ ok: true, value: { commands: expect.arrayContaining([expect.objectContaining({
      name: 'export', definitionId: '@redspark/rsh-session-log-export',
    }) as unknown]) as unknown } })
    await input.fill('/export')
    await page.getByRole('menuitem', { name: /^\/export\b/u }).click()
    await expect.poll(() => input.inputValue()).toBe('/export ')
    const sent = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/session/command' && response.request().method() === 'POST')
    const started = page.waitForEvent('download', { timeout: 15_000 })
    const [response, download] = await Promise.all([
      sent,
      started,
      page.getByRole('button', { name: 'Send', exact: true }).click(),
    ])
    expect(await response.json()).toMatchObject({ result: { ok: true, value: { result: { kind: 'success' } } } })
    expect(download.suggestedFilename()).toBe(`dsh-session-${SESSION_ID}.zip`)
    const path = await download.path()
    if (path === null) throw new Error('the browser did not save the Session archive')
    const files = unzipSync(await readFile(path))
    expect(Object.keys(files)).toEqual(['session.v3.jsonl'])
    const data = files['session.v3.jsonl']
    if (data === undefined) throw new Error('the Session archive has no current generation log')
    const rows: Array<{ id?: string; type?: string }> = strFromU8(data).trimEnd().split('\n').map(line => JSON.parse(line) as { id?: string; type?: string })
    expect(rows[0]?.id).toBe(SESSION_ID)
    expect(rows.some(row => row.type === 'command/run')).toBe(true)
    expect(rows.some(row => row.type === 'command/done')).toBe(true)
    expect(rows.filter(row => row.type === 'turn/start')).toHaveLength(1)
  } finally {
    await scaffold.close()
  }
}, 120_000)
