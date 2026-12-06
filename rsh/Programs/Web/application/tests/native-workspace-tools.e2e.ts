/** Git inspection and an independent side chat through the shipped Native application. */
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import type { ReplayEntry } from '@redspark/rsh-llm-replay'
import type { SessionEvent } from '@redspark/rsh-session/types'
import type { Locator, Page, Request } from 'playwright'
import { expect, it } from 'vitest'
import { launchNativeWeb } from './native-scaffold.ts'
import { connectNativeWorkspace, saveFailureShot } from './support.ts'

const mainPrompt = 'Update the workspace notes.'
const sideReply = 'Native browser answer.'
const sideRecording = fileURLToPath(new URL('../../../../../snapshots/web/native-session-core/session.v3.jsonl', import.meta.url))
const file = '工作 notes.txt'
const fileWatchEndpoint = 'native-session/files-follow'

function followCommand(request: Request): { type: string; id: string; endpoint?: string } | undefined {
  if (!request.url().endsWith('/api/connection/follow-bus') || request.postData() === null) return undefined
  return request.postDataJSON() as { type: string; id: string; endpoint?: string }
}

function startsFileWatch(request: Request): boolean {
  const command = followCommand(request)
  return command?.type === 'subscribe' && command.endpoint === fileWatchEndpoint
}

async function dragHorizontally(page: Page, handle: Locator, delta: number): Promise<void> {
  const box = await handle.boundingBox()
  if (box === null) throw new Error('Workspace resize handle is not visible')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + delta, y, { steps: 6 })
  await page.mouse.up()
}

it('inspects a Git patch and sends it to another Session while the main turn runs', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'rsh-workspace-tools-'))
  try {
    const script = join(fixture, 'replay.json')
    const marker = join(fixture, 'main-ready')
    const replay: readonly ReplayEntry[] = [{ kind: 'hang', readyFile: marker }]
    await writeFile(script, JSON.stringify(replay))
    const scaffold = await launchNativeWeb({
      drop: ['pi-ai', 'session-title-llm'],
      replay: { file: script, overrideFile: script, providers: [{ id: 'mock', models: [{ id: 'fixture' }, { id: 'side-fixture' }] }] },
      env: { RSH_SNAPSHOT_CHILD_FILES: sideRecording },
    })
    try {
      const { page, workspaceCwd } = scaffold
      await page.emulateMedia({ colorScheme: 'light' })
      const git = (...args: string[]) => execa('git', ['-C', workspaceCwd, ...args])
      await git('init', '-q')
      await writeFile(join(workspaceCwd, file), 'original\n')
      await git('add', '--', file)
      await git('-c', 'user.email=test@example.invalid', '-c', 'user.name=Fixture', '-c', 'commit.gpgsign=false',
        '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Initial notes')
      await writeFile(join(workspaceCwd, file), 'revised\n++ safe note\n'
        + 'Keep workspace notes next to the files they describe so the team can find them during review.\n')
      await writeFile(join(workspaceCwd, 'guide.md'), '# Workspace guide\nSecond tree document.\n')
      const stagedAndWorking = 'staged-and-working.txt'
      await writeFile(join(workspaceCwd, stagedAndWorking), 'Staged contents\n')
      await git('add', '--', stagedAndWorking)
      await writeFile(join(workspaceCwd, stagedAndWorking), 'Worktree contents\n')
      await mkdir(join(workspaceCwd, 'docs'))
      await writeFile(join(workspaceCwd, 'docs', 'deep-guide.md'), '# Deep guide\nLoaded below a collapsed folder.\n')

      await connectNativeWorkspace(page, workspaceCwd)
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(mainPrompt)
      const [start] = await Promise.all([
        page.waitForRequest(request => request.url().endsWith('/api/session/start')),
        page.getByRole('button', { name: 'Send', exact: true }).click(),
      ])
      const { payload: { sessionId: main } } = start.postDataJSON() as { payload: { sessionId: string } }
      await expect.poll(async () => access(marker).then(() => true, () => false)).toBe(true)
      const center = page.locator('[data-center-col]')
      const transcript = center.getByLabel('Session records', { exact: true })
      await transcript.getByText(mainPrompt, { exact: true }).waitFor()
      await center.getByRole('button', { name: 'Stop', exact: true }).waitFor()
      expect(await page.locator('[data-placement="floating"]').count()).toBe(0)
      const mainDraft = 'Follow up when the main task is ready.'
      await center.getByRole('textbox', { name: 'Message', exact: true }).fill(mainDraft)
      const workspaceToggle = center.getByRole('button', { name: 'Workspace', exact: true })
      const workspaceRequests: string[] = []
      const recordWorkspaceRequest = (request: Request) => {
        const path = new URL(request.url()).pathname
        if (/^\/api\/session\/(files|scm)\//u.test(path)) workspaceRequests.push(path)
        if (startsFileWatch(request)) workspaceRequests.push(fileWatchEndpoint)
      }
      page.on('request', recordWorkspaceRequest)
      const [fileWatch] = await Promise.all([
        page.waitForRequest(startsFileWatch),
        workspaceToggle.click(),
      ])
      const fileWatchId = followCommand(fileWatch)?.id
      const right = page.getByRole('complementary', { name: 'Workspace', exact: true })
      const closeWorkspace = right.getByRole('button', { name: 'Close workspace panel', exact: true })
      const inlinePreview = right.locator('[data-workspace-file-preview]')
      const divider = right.getByRole('separator', { name: 'Resize preview and file list', exact: true })
      const fileTreeToggle = right.getByRole('button', { name: /^(Show|Hide) file tree$/u })
      const fileFilter = right.getByRole('searchbox', { name: 'Filter loaded files' })
      const fileTreeWidthShare = async (): Promise<number> => {
        const tree = await fileFilter.boundingBox()
        const panel = await right.boundingBox()
        return tree === null || panel === null || panel.width === 0 ? 0 : tree.width / panel.width
      }
      expect(await center.getByRole('button', { name: 'Side chat', exact: true }).count()).toBe(0)
      await fileFilter.waitFor()
      await inlinePreview.waitFor({ state: 'hidden' })
      expect(await divider.count()).toBe(0)
      expect(await fileTreeToggle.count()).toBe(0)
      await expect.poll(fileTreeWidthShare).toBeGreaterThan(0.85)
      await right.getByRole('button', { name: 'docs', exact: true }).click()
      await right.getByRole('button', { name: 'deep-guide.md', exact: true }).waitFor()
      await right.getByRole('button', { name: 'docs', exact: true }).click()
      await right.getByRole('button', { name: 'deep-guide.md', exact: true }).waitFor({ state: 'hidden' })
      await right.getByRole('searchbox', { name: 'Filter loaded files' }).fill('deep-guide')
      await right.getByRole('button', { name: 'deep-guide.md', exact: true }).waitFor()
      expect(await right.getByRole('button', { name: 'docs', exact: true }).getAttribute('aria-expanded')).toBe('true')
      await right.getByRole('searchbox', { name: 'Filter loaded files' }).fill('')
      expect(await right.getByRole('button', { name: 'docs', exact: true }).getAttribute('aria-expanded')).toBe('false')
      const fileRow = right.getByRole('button', { name: file, exact: true })
      await fileRow.click()
      await inlinePreview.getByText(/revised/).waitFor()
      expect(workspaceRequests.filter(path => path === fileWatchEndpoint)).toHaveLength(1)
      await expect.poll(fileTreeWidthShare).toBeLessThan(0.7)
      await transcript.getByText(mainPrompt, { exact: true }).waitFor()
      const previewBox = await inlinePreview.boundingBox()
      const rowBox = await fileRow.boundingBox()
      const workspaceBox = await right.boundingBox()
      if (previewBox === null || rowBox === null || workspaceBox === null) throw new Error('Workspace panes are not visible')
      expect(previewBox.x + previewBox.width).toBeLessThan(rowBox.x)
      await dragHorizontally(page, divider, 22)
      await expect.poll(async () => (await inlinePreview.boundingBox())?.width ?? 0).toBeGreaterThan(previewBox.width)
      await expect.poll(() => page.evaluate(() => Number(localStorage.getItem('rsh.workspace.split.files')))).toBeGreaterThan(0.5)
      await divider.dblclick()
      expect(await divider.getAttribute('aria-valuenow')).toBe('50')
      await divider.press('ArrowRight')
      expect(await divider.getAttribute('aria-valuenow')).toBe('54')
      await dragHorizontally(page, page.locator('[data-side="rightbar"]'), -32)
      await expect.poll(async () => (await right.boundingBox())?.width ?? 0).toBeGreaterThan(workspaceBox.width)
      await fileRow.dblclick()
      await center.locator('[data-workspace-file-preview]').getByText(/revised/).waitFor()
      await center.getByRole('button', { name: 'Back to main chat', exact: true }).click()
      const beforeFileSwitch = workspaceRequests.length
      await right.getByRole('button', { name: 'guide.md', exact: true }).click()
      await right.locator('[data-workspace-file-preview]').getByText('Second tree document.', { exact: true }).waitFor()
      expect(workspaceRequests.slice(beforeFileSwitch)).not.toContain(fileWatchEndpoint)
      await right.getByRole('searchbox', { name: 'Filter loaded files' }).fill('notes')
      await right.getByRole('button', { name: file, exact: true }).waitFor()
      await right.getByRole('searchbox', { name: 'Filter loaded files' }).fill('missing')
      await right.getByRole('button', { name: file, exact: true }).waitFor({ state: 'hidden' })
      await fileFilter.fill('notes')
      await fileRow.waitFor()
      await right.getByRole('button', { name: 'Hide file tree', exact: true }).click()
      await fileFilter.waitFor({ state: 'hidden' })
      expect(await divider.count()).toBe(0)
      expect((await inlinePreview.boundingBox())?.width).toBeGreaterThan(previewBox.width)
      await Promise.all([
        page.waitForRequest((request) => {
          const command = followCommand(request)
          return command?.type === 'cancel' && command.id === fileWatchId
        }),
        closeWorkspace.click(),
      ])
      await right.waitFor({ state: 'hidden' })
      const beforeFilesReopen = workspaceRequests.length
      const [reopenedFileWatch] = await Promise.all([
        page.waitForRequest(startsFileWatch),
        workspaceToggle.click(),
      ])
      expect(followCommand(reopenedFileWatch)?.id).not.toBe(fileWatchId)
      await inlinePreview.getByText('Second tree document.', { exact: true }).waitFor()
      expect(workspaceRequests.slice(beforeFilesReopen).filter(path => path === fileWatchEndpoint)).toHaveLength(1)
      expect(await right.getByRole('tab').count()).toBe(2)
      await fileFilter.waitFor({ state: 'hidden' })
      await right.getByRole('button', { name: 'Show file tree', exact: true }).click()
      await fileFilter.waitFor()
      expect(await fileFilter.inputValue()).toBe('notes')
      await fileFilter.fill('')
      expect(await divider.getAttribute('aria-valuenow')).toBe('54')
      await right.getByRole('button', { name: 'Hide file tree', exact: true }).click()
      await right.getByRole('button', { name: 'Close guide.md', exact: true }).click()
      await inlinePreview.getByText(/revised/).waitFor()
      await fileFilter.waitFor({ state: 'hidden' })
      await right.getByRole('button', { name: `Close ${file}`, exact: true }).click()
      await inlinePreview.waitFor({ state: 'hidden' })
      await fileFilter.waitFor()
      expect(await fileTreeToggle.count()).toBe(0)
      expect(await divider.count()).toBe(0)
      await expect.poll(fileTreeWidthShare).toBeGreaterThan(0.85)
      await fileRow.dblclick()
      await center.locator('[data-workspace-file-preview]').getByText(/revised/).waitFor()
      await inlinePreview.waitFor({ state: 'hidden' })
      await fileFilter.waitFor()
      await center.getByRole('button', { name: 'Back to main chat', exact: true }).click()
      await fileRow.click()
      await inlinePreview.getByText(/revised/).waitFor()
      await right.getByRole('button', { name: 'Changes', exact: true }).click()
      const changedFile = right.getByRole('button', { name: file, exact: true })
      const changedGuide = right.getByRole('button', { name: 'guide.md', exact: true })
      const inlineDiff = right.locator('pre:visible')
      const showChanges = right.getByRole('button', { name: 'Show changes list', exact: true })
      const hideChanges = right.getByRole('button', { name: 'Hide changes list', exact: true })
      const changeListWidthShare = async (): Promise<number> => {
        const row = await changedFile.boundingBox()
        const panel = await right.boundingBox()
        return row === null || panel === null || panel.width === 0 ? 0 : row.width / panel.width
      }
      await changedFile.waitFor()
      expect(await divider.count()).toBe(0)
      expect(await hideChanges.count()).toBe(0)
      await expect.poll(changeListWidthShare).toBeGreaterThan(0.85)
      await changedFile.dblclick()
      await center.locator('pre').getByText('+revised', { exact: true }).waitFor()
      expect(await right.getByRole('tab').count()).toBe(0)
      expect(await divider.count()).toBe(0)
      await center.getByRole('button', { name: 'Back to main chat', exact: true }).click()
      await changedFile.click()
      await right.getByText('+revised', { exact: true }).waitFor()
      await changedFile.dispatchEvent('dblclick', { detail: 2 })
      await center.locator('pre').getByText('+revised', { exact: true }).waitFor()
      expect(await right.getByRole('tab').count()).toBe(0)
      await center.getByRole('button', { name: 'Back to main chat', exact: true }).click()
      await changedFile.click()
      await right.getByText('+revised', { exact: true }).waitFor()
      const staged = right.locator('section').filter({ has: page.getByRole('heading', { name: /^Staged\b/u }) })
      const working = right.locator('section').filter({ has: page.getByRole('heading', { name: /^Unstaged\b/u }) })
      await staged.getByRole('button', { name: stagedAndWorking, exact: true }).click()
      await inlineDiff.getByText('+Staged contents', { exact: true }).waitFor()
      await working.getByRole('button', { name: stagedAndWorking, exact: true }).click()
      await inlineDiff.getByText('+Worktree contents', { exact: true }).waitFor()
      const stagedTab = right.getByRole('tab', { name: `${stagedAndWorking} · Staged`, exact: true })
      const workingTab = right.getByRole('tab', { name: `${stagedAndWorking} · Unstaged`, exact: true })
      expect(await stagedTab.getAttribute('aria-selected')).toBe('false')
      expect(await workingTab.getAttribute('aria-selected')).toBe('true')
      await stagedTab.click()
      await inlineDiff.getByText('+Staged contents', { exact: true }).waitFor()
      await right.getByRole('button', { name: `Close ${stagedAndWorking} · Staged`, exact: true }).click()
      await right.getByRole('button', { name: `Close ${stagedAndWorking} · Unstaged`, exact: true }).click()
      await changedGuide.click()
      await right.getByText('+Second tree document.', { exact: true }).waitFor()
      await right.getByRole('tab', { name: new RegExp(file, 'u') }).click()
      await right.getByText('+revised', { exact: true }).waitFor()
      await hideChanges.click()
      await changedFile.waitFor({ state: 'hidden' })
      expect(await divider.count()).toBe(0)
      await closeWorkspace.click()
      await right.waitFor({ state: 'hidden' })
      const beforeFocus = workspaceRequests.length
      await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
      await git('branch', '-m', 'workspace-reopened')
      expect(workspaceRequests.slice(beforeFocus)).toEqual([])
      const afterClose = workspaceRequests.length
      await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/api/session/scm/diff') && response.ok()),
        workspaceToggle.click(),
      ])
      await right.getByText('+revised', { exact: true }).waitFor()
      await right.getByText('workspace-reopened', { exact: true }).waitFor()
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })
      }))
      expect(workspaceRequests.slice(afterClose).sort()).toEqual(['/api/session/scm/diff', '/api/session/scm/status'])
      expect(await right.getByRole('tab').count()).toBe(2)
      await changedFile.waitFor({ state: 'hidden' })
      await showChanges.waitFor()
      const beforeFilesTab = workspaceRequests.length
      await Promise.all([
        page.waitForRequest(startsFileWatch),
        right.getByRole('button', { name: 'Files', exact: true }).click(),
      ])
      await inlinePreview.getByText(/revised/).waitFor()
      expect(workspaceRequests.slice(beforeFilesTab).filter(path => path === fileWatchEndpoint)).toHaveLength(1)
      await right.getByRole('button', { name: 'Changes', exact: true }).click()
      await right.getByText('+revised', { exact: true }).waitFor()
      page.off('request', recordWorkspaceRequest)
      await changedFile.waitFor({ state: 'hidden' })
      await showChanges.click()
      expect(await changedFile.count()).toBe(1)
      expect(await changedFile.getAttribute('aria-pressed')).toBe('true')
      await transcript.getByText(mainPrompt, { exact: true }).waitFor()
      const diffBox = await inlineDiff.boundingBox()
      const changeRow = await changedFile.boundingBox()
      if (diffBox === null || changeRow === null) throw new Error('Git panes are not visible')
      expect(diffBox.x + diffBox.width).toBeLessThan(changeRow.x)
      await dragHorizontally(page, divider, -16)
      await expect.poll(async () => (await inlineDiff.boundingBox())?.width ?? Infinity).toBeLessThan(diffBox.width)
      await hideChanges.click()
      await right.getByRole('button', { name: /^Close guide\.md/u }).click()
      await right.getByText('+revised', { exact: true }).waitFor()
      await changedFile.waitFor({ state: 'hidden' })
      await right.getByRole('button', { name: new RegExp(`^Close ${file}`, 'u') }).click()
      await inlineDiff.waitFor({ state: 'hidden' })
      await changedFile.waitFor()
      expect(await right.getByRole('tab').count()).toBe(0)
      expect(await divider.count()).toBe(0)
      expect(await hideChanges.count()).toBe(0)
      await expect.poll(changeListWidthShare).toBeGreaterThan(0.85)
      await changedFile.dblclick()
      await center.locator('pre').getByText('+revised', { exact: true }).waitFor()
      await center.getByRole('button', { name: 'Back to main chat', exact: true }).click()
      await right.getByRole('button', { name: file, exact: true }).click()
      await right.getByText('+revised', { exact: true }).waitFor()
      const plus = right.getByText('+++ safe note', { exact: true })
      expect(await plus.getAttribute('data-kind')).toBe('added')
      expect((await plus.getAttribute('data-line-numbers'))?.trim()).toBe('2')
      expect(await right.locator('pre:visible').evaluate(pre => pre.scrollWidth > pre.clientWidth)).toBe(true)
      await right.getByRole('button', { name: 'Open in center', exact: true }).click()
      const diff = center.locator('pre')
      await diff.waitFor()
      const releaseCreation = Promise.withResolvers<undefined>()
      let holdingCreation = false
      let sideCreations = 0
      const recordSideCreation = (request: Request): void => {
        if (request.url().endsWith('/api/workspaces/connect')) sideCreations += 1
      }
      page.on('request', recordSideCreation)
      await page.route('**/api/workspaces/connect', async (route) => {
        const response = await route.fetch()
        holdingCreation = true
        await releaseCreation.promise
        await route.fulfill({ response })
      }, { times: 1 })
      try {
        await right.getByRole('button', { name: 'Side chat', exact: true }).click()
        await expect.poll(() => holdingCreation).toBe(true)
        await right.getByRole('button', { name: 'Files', exact: true }).click()
        await right.getByRole('button', { name: 'Side chat', exact: true }).click()
        await diff.evaluate((pre) => {
          const line = [...pre.querySelectorAll('span')].find(span => span.textContent?.includes('+revised'))
          if (line === undefined) throw new Error('Revised line was not rendered')
          const range = document.createRange()
          range.selectNodeContents(line)
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
        })
        await center.getByRole('button', { name: 'Ask in side chat' }).click()
      } finally {
        releaseCreation.resolve(undefined)
      }
      const side = right.getByRole('region', { name: 'Side chat', exact: true })
      const draft = side.getByRole('textbox', { name: 'Message the side chat…' })
      await draft.waitFor()
      await side.locator('[data-composer-card]').waitFor()
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.locator('body[data-ds-dark-theme]').waitFor()
      expect(await page.locator('[data-placement="floating"]').count()).toBe(0)
      await expect.poll(() => draft.inputValue()).toBe(`${file}\n\n+revised`)
      expect(await side.getByRole('combobox', { name: 'Side chat', exact: true }).locator('option').count()).toBe(1)
      expect(sideCreations).toBe(1)
      const sideModel = side.getByRole('button', { name: /^Select model, current /u })
      await expect.poll(() => sideModel.isEnabled()).toBe(true)
      await sideModel.click()
      const [selectionRequest] = await Promise.all([
        page.waitForRequest(request => request.url().endsWith('/api/session/select-model')),
        page.getByRole('menuitemradio', { name: 'side-fixture', exact: true }).click(),
      ])
      const selectedModel = selectionRequest.postDataJSON() as { payload: { sessionId: string; selected: unknown } }
      expect(selectedModel.payload.selected).toMatchObject({ provider: 'mock', model: 'side-fixture' })
      await side.getByRole('button', { name: /^Select model, current side-fixture/u }).waitFor()
      const sideSend = side.getByRole('button', { name: 'Send', exact: true })
      await expect.poll(() => sideSend.isEnabled()).toBe(true)
      const [sideStart] = await Promise.all([
        page.waitForRequest(request => request.url().endsWith('/api/session/start'), { timeout: 10_000 }),
        draft.press('Enter'),
      ])
      const { payload: { sessionId: sideId } } = sideStart.postDataJSON() as { payload: { sessionId: string } }
      expect(sideId).not.toBe(main)
      expect(selectedModel.payload.sessionId).toBe(sideId)
      await side.getByText(sideReply, { exact: true }).waitFor()
      const context = side.locator('details').filter({ has: page.locator('summary', { hasText: /^Context · / }) })
      const summary = context.locator(':scope > summary')
      await summary.waitFor()
      expect(await context.getAttribute('open')).toBeNull()
      await summary.click()
      await context.getByText('skill-catalog', { exact: true }).waitFor()
      await summary.click()

      const state = await scaffold.rpc<{ readonly status: string }>('session/status', { sessionId: main })
      expect(state).toMatchObject({ ok: true, value: { status: 'running' } })
      const listed = await scaffold.rpc<readonly { header: { id: string }; workspaceId?: string }[]>('session/list')
      if (!listed.ok) throw new Error(listed.error.message)
      const sideSession = listed.value.find(row => row.header.id === sideId)
      expect(sideSession?.workspaceId).toBe(listed.value.find(row => row.header.id === main)?.workspaceId)
      const history = await scaffold.rpc<{ readonly events: readonly SessionEvent[] }>('session/history', { sessionId: sideId })
      if (!history.ok) throw new Error(history.error.message)
      const durableModel = history.value.events.find(event => event.type === 'model/selection')
      expect(durableModel?.data).toMatchObject({ provider: 'mock', model: 'side-fixture' })
      expect(history.value.events.flatMap(event => event.type === 'user/message' ? event.data.content : []))
        .toContainEqual({ type: 'text', text: `${file}\n\n+revised` })
      await center.getByRole('button', { name: 'Back to main chat' }).click()
      await transcript.getByText(mainPrompt, { exact: true }).waitFor()
      await center.getByRole('button', { name: /^Select model, current (mock\/)?fixture/u }).waitFor()
      expect(await center.getByRole('textbox', { name: 'Message', exact: true }).inputValue()).toBe(mainDraft)
      await closeWorkspace.click()
      await right.waitFor({ state: 'hidden' })
      await workspaceToggle.click()
      await draft.waitFor()
      expect(await side.getByRole('combobox', { name: 'Side chat', exact: true }).inputValue()).toBe(sideId)
      expect(sideCreations).toBe(1)
      page.off('request', recordSideCreation)
      await center.getByRole('button', { name: 'Stop', exact: true }).click()
      await center.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'hidden' })
      await side.getByText(sideReply, { exact: true }).waitFor()
      await side.getByRole('button', { name: 'New chat', exact: true }).click()
      await side.getByRole('button', { name: /^Select model, current (mock\/)?fixture/u }).waitFor()
      await side.getByRole('combobox', { name: 'Side chat', exact: true }).selectOption(sideId)
      await side.getByRole('button', { name: /^Select model, current side-fixture/u }).waitFor()
      await page.setViewportSize({ width: 800, height: 900 })
      await page.getByRole('button', { name: 'Open sidebar', exact: true }).click()
      await page.setViewportSize({ width: 740, height: 900 })
      const fullscreen = page.getByRole('dialog', { name: 'Workspace', exact: true })
      await fullscreen.waitFor()
      expect(await fullscreen.evaluate(element => document.activeElement === element)).toBe(true)
      await fullscreen.getByRole('button', { name: 'Changes', exact: true }).click()
      await fullscreen.getByRole('button', { name: 'Hide changes list', exact: true }).click()
      await fullscreen.getByRole('button', { name: new RegExp(`^Close ${file}`, 'u') }).click()
      await fullscreen.getByRole('button', { name: file, exact: true }).waitFor()
      expect(await fullscreen.evaluate(element => element.contains(document.activeElement))).toBe(true)
      await fullscreen.getByRole('button', { name: 'Files', exact: true }).click()
      await fullscreen.getByRole('button', { name: `Close ${file}`, exact: true }).click()
      await fullscreen.getByRole('button', { name: 'guide.md', exact: true }).click()
      await fullscreen.getByText('Second tree document.', { exact: true }).waitFor()
      await fullscreen.getByRole('button', { name: 'Hide file tree', exact: true }).click()
      await fullscreen.getByRole('button', { name: 'guide.md', exact: true }).waitFor({ state: 'hidden' })
      await fullscreen.getByRole('button', { name: 'Close guide.md', exact: true }).click()
      await fullscreen.getByRole('button', { name: 'guide.md', exact: true }).waitFor()
      const restoredFilter = fullscreen.getByRole('searchbox', { name: 'Filter loaded files' })
      expect(await restoredFilter.evaluate(input => document.activeElement === input)).toBe(true)
      await page.setViewportSize({ width: 390, height: 850 })
      const compactNavigation = fullscreen.getByRole('group', { name: 'Workspace', exact: true })
      expect(await compactNavigation.getByRole('button').count()).toBe(4)
      await expect.poll(() => compactNavigation.evaluate(nav => nav.scrollWidth - nav.clientWidth)).toBeLessThanOrEqual(1)
      for (const label of ['Files', 'Changes', 'Side chat', 'Session details']) {
        await compactNavigation.getByRole('button', { name: label, exact: true }).focus()
      }
      await page.emulateMedia({ colorScheme: 'light' })
      await page.locator('body:not([data-ds-dark-theme])').waitFor()
      await compactNavigation.getByRole('button', { name: 'Changes', exact: true }).click()
      await fullscreen.getByRole('button', { name: file, exact: true }).press('Enter')
      const compactPatchLine = fullscreen.getByText('+revised', { exact: true })
      await compactPatchLine.waitFor()
      expect(await compactPatchLine.evaluate(line => getComputedStyle(line, '::before').content)).toBe('"1"')
      await page.keyboard.press('Escape')
      await fullscreen.waitFor({ state: 'hidden' })
      await center.getByRole('button', { name: 'Workspace', exact: true }).waitFor()
      expect(await page.locator('[data-placement="floating"]').count()).toBe(0)
      expect(scaffold.pageErrors).toEqual([])
    } catch (error) {
      await saveFailureShot(scaffold.page, 'native-workspace-tools')
      throw error
    } finally {
      await scaffold.close()
    }
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})
