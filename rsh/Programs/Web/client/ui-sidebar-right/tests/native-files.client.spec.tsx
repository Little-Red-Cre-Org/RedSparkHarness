// @vitest-environment jsdom
import { ReadableStream, type ReadableStreamDefaultController } from 'node:stream/web'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionId } from '@redspark/rsh-session/types'
import type { NativeWorkspaceFilesClient } from '@redspark/rsh-client-native-session/native'
import { NativeFilesPanel, type NativeFilesPanelProps } from '../src/native-files.tsx'

afterEach(cleanup)

type WatchFrame = ReturnType<NativeWorkspaceFilesClient['follow']> extends AsyncIterable<infer Frame> ? Frame : never
type Page = Awaited<ReturnType<NativeWorkspaceFilesClient['read']>>
const t: NativeFilesPanelProps['t'] = key => key
const page = (text: string, lines: number, eof = false, version = 'v1', offset = 1): Page =>
  ({ text, lines, eof, version, offset, absolutePath: '/fixture/preview-data' })

function fixture() {
  let folderEntries = ['old-entry']
  let errorOnAbort = false
  const watches = new Set<ReadableStreamDefaultController<WatchFrame>>()
  const closed: Promise<undefined>[] = []
  const read = vi.fn<NativeWorkspaceFilesClient['read']>()
  const readAll = vi.fn<NativeWorkspaceFilesClient['readAll']>()
  const readRelated = vi.fn<NativeWorkspaceFilesClient['readRelated']>()
  const list = vi.fn<NativeWorkspaceFilesClient['list']>(async (_id, path) => ({ path, truncated: false,
    entries: path === '.' ? [{ name: 'folder', type: 'directory' }, { name: 'preview-data', type: 'file' }]
      : folderEntries.map(name => ({ name, type: 'file' })),
  }))
  const service: NativeWorkspaceFilesClient = {
    list, read,
    async stat() { throw new Error('unexpected stat') },
    readAll, readRelated,
    async *follow(_id, signal) {
      const done = Promise.withResolvers<undefined>()
      closed.push(done.promise)
      let channel: ReadableStreamDefaultController<WatchFrame> | undefined
      const abort = (): void => {
        if (errorOnAbort) channel?.error(new Error('watch'))
        else channel?.close()
      }
      const stream = new ReadableStream<WatchFrame>({ start(controller) {
        channel = controller
        watches.add(controller)
      } })
      signal.addEventListener('abort', abort, { once: true })
      try {
        yield { kind: 'ready' }
        for await (const frame of stream) yield frame
      } finally {
        signal.removeEventListener('abort', abort)
        if (channel !== undefined) watches.delete(channel)
        done.resolve(undefined)
      }
    },
  }
  function Panel() {
    return <NativeFilesPanel sessionId={'session' as SessionId} workspaceRoot="/fixture" section="files"
      service={service} t={t} />
  }
  return { Panel, service, read, list, readAll, readRelated,
    replaceFolder() { folderEntries = ['fresh-entry'] },
    emit(frame: WatchFrame) { for (const watch of watches) watch.enqueue(frame) },
    fail() { for (const watch of watches) watch.error(new Error('watch')) },
    abortWithError() { errorOnAbort = true },
    async closed() { await Promise.all(closed) },
  }
}

it.each([{ body: 'body' }])('retains empty line pages and reloads a reopened directory ($body)', async ({ body }) => {
  const state = fixture()
  const pages = [page('', 1), page('', 1, false, 'v1', 2), page(body, 1, false, 'v1', 3), page('', 0, true, 'v1', 4)]
  state.read.mockImplementation(async (_id, _path, range) => pages[(range.offset ?? 1) - 1] as Page)
  const view = render(<state.Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'folder' }))
    await screen.findByRole('button', { name: 'old-entry' })
    fireEvent.click(screen.getByRole('button', { name: 'folder' }))
    state.replaceFolder()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'folder' })) })
    expect.soft(state.list.mock.calls.filter(call => call[1] === './folder')).toHaveLength(2)
    expect.soft(screen.queryByRole('button', { name: 'old-entry' })).toBeNull()
    expect.soft(screen.queryByRole('button', { name: 'fresh-entry' })).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'preview-data' }))
    await screen.findByRole('button', { name: 'loadMore' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'loadMore' })) })
    expect.soft(view.container.querySelector('pre')?.textContent).toBe('\n')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'loadMore' })) })
    expect.soft(view.container.querySelector('pre')?.textContent).toBe(`\n\n${body}`)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'loadMore' })) })
    expect(view.container.querySelector('pre')?.textContent).toBe(`\n\n${body}`)
    expect(screen.queryByRole('button', { name: 'loadMore' })).toBeNull()
    expect(state.read.mock.calls.map(call => call[2].offset)).toEqual([1, 2, 3, 4])
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it.each([{ fresh: 'fresh preview' }])('isolates preview lifecycle from unrelated observations and old pages ($fresh)', async ({ fresh }) => {
  const state = fixture()
  const oldSuccess = Promise.withResolvers<Page>()
  const oldFailure = Promise.withResolvers<Page>()
  let current = page('original preview', 1)
  let nextPage = 0
  let absent = false
  state.read.mockImplementation(async (_id, _path, range) => {
    if (range.offset === 1) {
      if (absent) throw new Error('file removed')
      return current
    }
    return nextPage++ === 0 ? oldSuccess.promise : oldFailure.promise
  })
  const view = render(<state.Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'preview-data' }))
    await screen.findByRole('button', { name: 'loadMore' })
    fireEvent.click(screen.getByRole('button', { name: 'loadMore' }))
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/other', version: 'v2' } }) })
    expect.soft(state.read.mock.calls.filter(call => call[2].offset === 1)).toHaveLength(1)
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: current.absolutePath, version: 'v1' } }) })
    expect.soft(state.read.mock.calls.filter(call => call[2].offset === 1)).toHaveLength(1)

    current = page(fresh, 1, false, 'v2')
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: current.absolutePath, version: 'v2' } }) })
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe(fresh) })
    await act(async () => { oldSuccess.resolve(page('obsolete append', 1, false, 'v1', 2)) })
    expect.soft(view.container.querySelector('pre')?.textContent).toBe(fresh)

    fireEvent.click(screen.getByRole('button', { name: 'loadMore' }))
    current = page('manual refresh', 1, false, 'v2')
    fireEvent.click(screen.getByRole('button', { name: 'reloadPreview' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('manual refresh') })
    await act(async () => { oldFailure.reject(new Error('obsolete page failure')) })
    expect.soft(screen.queryByRole('alert')).toBeNull()
    expect.soft(view.container.querySelector('pre')?.textContent).toBe('manual refresh')

    absent = true
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: current.absolutePath, absent: true } }) })
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'fileUnavailable')
  } finally {
    await act(async () => { view.unmount(); oldSuccess.resolve(page('', 0, true)); oldFailure.resolve(page('', 0, true)) })
    await state.closed()
  }
})

it.each(['v1', 'v2', 'absent'])('compares an in-flight preview response with observation %s', async (observed) => {
  const state = fixture()
  const first = Promise.withResolvers<Page>()
  state.read.mockImplementationOnce(() => first.promise).mockImplementation(async () => {
    if (observed === 'absent') throw new Error('file removed')
    return page('fresh preview', 1, true, 'v2')
  })
  const view = render(<state.Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'preview-data' }))
    await waitFor(() => { expect(state.read).toHaveBeenCalledTimes(1) })
    await act(async () => { state.emit({ kind: 'change', change: observed === 'absent'
      ? { absolutePath: '/fixture/preview-data', absent: true }
      : { absolutePath: '/fixture/preview-data', version: observed } }) })
    await act(async () => { first.resolve(page('stale preview', 1, true, 'v1')) })
    if (observed === 'absent') await screen.findByRole('alert')
    else await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe(observed === 'v1' ? 'stale preview' : 'fresh preview') })
    expect(state.read).toHaveBeenCalledTimes(observed === 'v1' ? 1 : 2)
  } finally {
    first.resolve(page('stale preview', 1, true, 'v1'))
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it.each([false, true, 'pending'] as const)('refreshes HTML dependencies (initially missing: %s)', async (initiallyMissing) => {
  const state = fixture()
  const descriptors = new Map(['createObjectURL', 'revokeObjectURL'].map(key => [key, Object.getOwnPropertyDescriptor(URL, key)]))
  let unmount: (() => void) | undefined
  const pendingFailure = Promise.withResolvers<Awaited<ReturnType<NativeWorkspaceFilesClient['readRelated']>>>()
  let sequence = 0
  try {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => `blob:review-${++sequence}` })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
    state.list.mockResolvedValue({ path: '.', truncated: false, entries: [{ name: 'index.html', type: 'file' }] })
    state.readAll.mockImplementation(async () => ({ absolutePath: '/fixture/index.html', version: 'html-v1',
      offset: 0, eof: true, data: btoa('<script src="app.js"></script>') }))
    const related = state.readRelated.mockImplementation(async () => ({ absolutePath: '/fixture/app.js', version: 'js-v1', offset: 0, eof: true, data: btoa('window.marker = 1') }))
    if (initiallyMissing === 'pending') related.mockImplementationOnce(() => pendingFailure.promise)
    else if (initiallyMissing) related.mockRejectedValueOnce(new Error('dependency not created yet'))
    const extra = initiallyMissing ? 1 : 0
    const view = render(<state.Panel />)
    unmount = () => { view.unmount() }
    fireEvent.click(await screen.findByRole('button', { name: 'index.html' }))
    if (initiallyMissing) {
      if (initiallyMissing === 'pending') await waitFor(() => { expect(related).toHaveBeenCalledTimes(1) })
      else await screen.findByRole('alert')
      await act(async () => {
        state.emit({ kind: 'change', change: { absolutePath: '/fixture/index.html', version: 'html-v1' } })
        state.emit({ kind: 'change', change: { absolutePath: '/fixture/app.js', absent: true } })
      })
      expect(related).toHaveBeenCalledTimes(1)
      await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/app.js', version: 'js-v1' } }) })
      if (initiallyMissing === 'pending') await act(async () => { pendingFailure.reject(new Error('delayed missing dependency response')) })
    }
    await waitFor(() => { expect(view.container.querySelector('iframe')).not.toBeNull() })
    expect(related).toHaveBeenCalledTimes(1 + extra)
    await act(async () => {
      state.emit({ kind: 'change', change: { absolutePath: '/fixture/unrelated.js', version: 'v2' } })
      state.emit({ kind: 'change', change: { absolutePath: '/fixture/app.js', version: 'js-v1' } })
    })
    expect(related).toHaveBeenCalledTimes(1 + extra)
    related.mockResolvedValue({ absolutePath: '/fixture/app.js', version: 'js-v2', offset: 0, eof: true, data: btoa('window.marker = 2') })
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/app.js', version: 'js-v2' } }) })
    await waitFor(() => { expect(related).toHaveBeenCalledTimes(2 + extra) })
    related.mockRejectedValueOnce(new Error('dependency removed'))
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/app.js', absent: true } }) })
    await screen.findByRole('alert')
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/app.js', version: 'js-v2' } }) })
    await waitFor(() => { expect(view.container.querySelector('iframe')).not.toBeNull() })
    expect(related).toHaveBeenCalledTimes(4 + extra)
    state.readAll.mockResolvedValue({ absolutePath: '/fixture/index.html', version: 'html-v2',
      offset: 0, eof: true, data: btoa('<p>No dependencies</p>') })
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/index.html', version: 'html-v2' } }) })
    await waitFor(() => { expect(view.container.querySelector('iframe')).not.toBeNull() })
    expect(state.readAll).toHaveBeenCalledTimes(5 + extra)
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/app.js', version: 'js-v3' } }) })
    expect(state.readAll).toHaveBeenCalledTimes(5 + extra)
  } finally {
    pendingFailure.resolve({ absolutePath: '/fixture/app.js', version: 'js-v1', offset: 0, eof: true, data: btoa('') })
    await act(async () => { unmount?.() })
    await state.closed()
    for (const [key, descriptor] of descriptors) {
      if (descriptor === undefined) Reflect.deleteProperty(URL, key)
      else Object.defineProperty(URL, key, descriptor)
    }
  }
})

it('retains loaded pages when Files is shown again and refreshes a changed document', async () => {
  const state = fixture()
  let first = page('first page', 1)
  state.read.mockImplementation(async (_id, _path, range) =>
    range.offset === 1 ? first : page('second page', 1, true, 'v1', 2))
  const panel = (section: 'files' | 'overview') => <NativeFilesPanel sessionId={'session' as SessionId}
    workspaceRoot="/fixture" section={section} service={state.service} t={t} />
  const view = render(panel('files'))
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'preview-data' }))
    fireEvent.click(await screen.findByRole('button', { name: 'loadMore' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('first page\nsecond page') })
    view.rerender(panel('overview'))
    await act(async () => { view.rerender(panel('files')) })
    expect(state.read).toHaveBeenCalledTimes(3)
    expect(view.container.querySelector('pre')?.textContent).toBe('first page\nsecond page')
    view.rerender(panel('overview'))
    first = page('updated file', 1, true, 'v2')
    await act(async () => { view.rerender(panel('files')) })
    expect(view.container.querySelector('pre')?.textContent).toBe('updated file')
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('keeps a second opened file, switches documents, and closes one tab', async () => {
  const state = fixture()
  state.list.mockResolvedValue({ path: '.', truncated: false, entries: [
    { name: 'alpha.txt', type: 'file' }, { name: 'beta.txt', type: 'file' },
  ] })
  state.read.mockImplementation(async (_id, path) => page(path, 1, true))
  const view = render(<state.Panel />)
  try {
    expect(view.container.querySelector('[data-workspace-file-preview]')?.className).toContain('hidden')
    expect(screen.queryByRole('separator')).toBeNull()
    expect(screen.queryByRole('button', { name: 'showFileTree' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'alpha.txt' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('./alpha.txt') })
    expect(screen.getByRole('separator')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'hideFileTree' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'beta.txt' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('./beta.txt') })
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['alpha.txt', 'beta.txt'])
    fireEvent.click(screen.getByRole('button', { name: 'hideFileTree' }))
    expect(screen.queryByRole('separator')).toBeNull()
    expect(view.container.querySelector('[data-workspace-file-preview]')?.className).not.toContain('hidden')
    expect(screen.getByRole('button', { name: 'showFileTree' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'alpha.txt' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('./alpha.txt') })
    fireEvent.click(screen.getAllByRole('button', { name: 'closeDocument' })[1]!)
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['alpha.txt'])
    expect(screen.queryByRole('separator')).toBeNull()
    expect(screen.getByRole('button', { name: 'showFileTree' })).toBeTruthy()
    expect(view.container.querySelector('pre')?.textContent).toBe('./alpha.txt')
    fireEvent.click(screen.getByRole('button', { name: 'closeDocument' }))
    expect(screen.queryByRole('tab')).toBeNull()
    expect(view.container.querySelector('[data-workspace-file-preview]')?.className).toContain('hidden')
    expect(screen.queryByRole('button', { name: 'showFileTree' })).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'filterFiles' }))
    expect(view.container.textContent).toContain('chooseFile')
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('defers only the first pointer open so a tree double-click opens in center', async () => {
  const state = fixture()
  state.list.mockResolvedValue({ path: '.', truncated: false, entries: [{ name: 'alpha.txt', type: 'file' }] })
  const expand = vi.fn()
  vi.useFakeTimers()
  const view = render(<NativeFilesPanel sessionId={'session' as SessionId} workspaceRoot="/fixture" section="files"
    service={state.service} expand={expand} t={t} />)
  try {
    await act(async () => { await vi.runOnlyPendingTimersAsync() })
    const row = screen.getByRole('button', { name: 'alpha.txt' })
    fireEvent.click(row, { detail: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })
    expect(screen.queryByRole('tab')).toBeNull()
    fireEvent.click(row, { detail: 2 })
    fireEvent.doubleClick(row)
    expect(expand).toHaveBeenCalledWith('./alpha.txt')
    expect(screen.queryByRole('tab')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(state.read).not.toHaveBeenCalled()
    expect(screen.queryByRole('tab')).toBeNull()

    fireEvent.click(row, { detail: 0 })
    expect(screen.getByRole('tab', { name: 'alpha.txt' })).toBeTruthy()
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
    vi.useRealTimers()
  }
})

it.each([
  { kind: 'session', sessionId: 'other-session' as SessionId, workspaceRoot: '/fixture' },
  { kind: 'workspace', sessionId: 'session' as SessionId, workspaceRoot: '/other-root' },
])('drops open documents when $kind changes', async ({ sessionId, workspaceRoot }) => {
  const state = fixture()
  state.list.mockResolvedValue({ path: '.', truncated: false, entries: [
    { name: 'alpha.txt', type: 'file' }, { name: 'beta.txt', type: 'file' },
  ] })
  state.read.mockImplementation(async (id, path) => page(`${id}:${path}`, 1, true))
  function Panel() {
    const [scope, setScope] = useState({ sessionId: 'session' as SessionId, workspaceRoot: '/fixture' })
    return <>
      <button type="button" onClick={() => { setScope({ sessionId, workspaceRoot }) }}>switch-scope</button>
      <NativeFilesPanel sessionId={scope.sessionId} workspaceRoot={scope.workspaceRoot} section="files"
        service={state.service} t={t} />
    </>
  }
  const view = render(<Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'alpha.txt' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('session:./alpha.txt') })
    fireEvent.click(screen.getByRole('button', { name: 'beta.txt' }))
    await waitFor(() => { expect(screen.getAllByRole('tab')).toHaveLength(2) })
    const reads = state.read.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'switch-scope' }))
    expect(screen.queryByRole('tab')).toBeNull()
    expect(view.container.textContent).toContain('chooseFile')
    expect(state.read.mock.calls).toHaveLength(reads)
    expect(state.read.mock.calls.every(call => call[0] === 'session')).toBe(true)
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('rereads the adjacent document after closing the current tab', async () => {
  const state = fixture()
  state.list.mockResolvedValue({ path: '.', truncated: false, entries: [
    { name: 'alpha.txt', type: 'file' }, { name: 'beta.txt', type: 'file' }, { name: 'gamma.txt', type: 'file' },
  ] })
  state.read.mockImplementation(async (_id, path) => page(path, 1, true))
  const view = render(<state.Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'alpha.txt' }))
    fireEvent.click(screen.getByRole('button', { name: 'beta.txt' }))
    fireEvent.click(screen.getByRole('button', { name: 'gamma.txt' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('./gamma.txt') })
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['alpha.txt', 'beta.txt', 'gamma.txt'])
    const reads = state.read.mock.calls.length
    fireEvent.click(screen.getAllByRole('button', { name: 'closeDocument' })[2]!)
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['alpha.txt', 'beta.txt'])
    expect(screen.getByRole('tab', { name: 'beta.txt', selected: true })).toBeTruthy()
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('./beta.txt') })
    expect(state.read.mock.calls.slice(reads).map(call => call[1])).toEqual(['./beta.txt'])
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('previews every file format and asks about a selected excerpt', async () => {
  const state = fixture()
  const descriptors = new Map(['createObjectURL', 'revokeObjectURL'].map(key => [key, Object.getOwnPropertyDescriptor(URL, key)]))
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:preview' })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  state.list.mockResolvedValue({ path: '.', truncated: false, entries: [
    { name: 'notes.md', type: 'file' }, { name: 'app.ts', type: 'file' }, { name: 'picture.png', type: 'file' }, { name: 'spec.pdf', type: 'file' },
  ] })
  state.read.mockImplementation(async (_id, path) => page(path, 1, path !== './notes.md'))
  state.readAll.mockImplementation(async (_id, path) => ({ absolutePath: `/fixture/${path}`, version: 'v1', offset: 0, eof: true, data: btoa('bytes') }))
  const ask = vi.fn()
  const expand = vi.fn()
  const view = render(<NativeFilesPanel sessionId={'session' as SessionId} workspaceRoot="/fixture" section="files"
    service={state.service} expand={expand} ask={ask} t={t} />)
  try {
    expect(await screen.findByRole('button', { name: 'notes.md' })).toBeTruthy()
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/notes.md', version: 'v1' } }) })
    fireEvent.change(screen.getByRole('searchbox', { name: 'filterFiles' }), { target: { value: 'notes' } })
    fireEvent.click(screen.getByRole('button', { name: 'notes.md' }))
    await screen.findByRole('button', { name: 'loadMore' })
    state.read.mockRejectedValueOnce(new Error('page'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'loadMore' })) })
    expect(screen.getByRole('alert').textContent).toContain('fileUnavailable')
    fireEvent.click(screen.getByRole('button', { name: 'openInCenter' }))
    expect(expand).toHaveBeenCalledWith('./notes.md')
    const pane = view.container.querySelector('[data-workspace-file-preview]')!
    const selected = document.createTextNode('excerpt')
    pane.appendChild(selected)
    vi.spyOn(window, 'getSelection').mockReturnValue({ anchorNode: selected, focusNode: selected, toString: () => 'excerpt' } as unknown as Selection)
    const askButton = screen.getByRole('button', { name: 'askSideChat' })
    fireEvent.mouseDown(askButton)
    fireEvent.click(askButton)
    expect(ask).toHaveBeenCalledWith('./notes.md\n\nexcerpt')
    vi.mocked(window.getSelection).mockReturnValue(null)
    fireEvent.click(askButton)
    expect(ask).toHaveBeenLastCalledWith('./notes.md')
    fireEvent.change(screen.getByRole('searchbox', { name: 'filterFiles' }), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'app.ts' }))
    await waitFor(() => { expect(view.container.textContent).toContain('./app.ts') })
    fireEvent.click(screen.getByRole('button', { name: 'picture.png' }))
    await waitFor(() => {
      const img = view.container.querySelector('img')
      if (img === null) throw new Error((view.container.textContent ?? '').slice(-400))
      expect(img.getAttribute('alt')).toBe('imagePreview')
    })
    fireEvent.click(screen.getByRole('button', { name: 'spec.pdf' }))
    expect(await screen.findByTitle('pdfPreview')).toBeTruthy()
    const separator = screen.getByRole('separator')
    fireEvent.keyDown(separator, { key: 'ArrowRight' })
    await act(async () => { state.fail() })
    expect((await screen.findAllByText('fileFollowUnavailable')).length).toBeGreaterThan(0)
  } finally {
    vi.restoreAllMocks()
    await act(async () => { view.unmount() })
    await state.closed()
    for (const [key, descriptor] of descriptors) {
      if (descriptor === undefined) Reflect.deleteProperty(URL, key)
      else Object.defineProperty(URL, key, descriptor)
    }
  }
})

it('uses an initial path and shows an empty workspace', async () => {
  const state = fixture()
  state.read.mockResolvedValue(page('# Notes', 1, true))
  const view = render(<NativeFilesPanel sessionId={'session' as SessionId} workspaceRoot="/fixture" section="preview"
    initialPath="./notes.md" service={state.service} t={t} />)
  try {
    await waitFor(() => { expect(view.container.textContent).toContain('Notes') })
    expect(view.container.querySelector('[role="tablist"]')).toBeNull()
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
  }
  render(<NativeFilesPanel sessionId={'session' as SessionId} workspaceRoot={undefined} section="files" service={state.service} t={t} />)
  expect(screen.getAllByText('noWorkspace').length).toBeGreaterThan(1)
})

it('resumes a preview that is still loading more and focuses only while files are active', async () => {
  const state = fixture()
  const descriptors = new Map(['createObjectURL', 'revokeObjectURL'].map(key => [key, Object.getOwnPropertyDescriptor(URL, key)]))
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:resume' })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  const more = Promise.withResolvers<Page>()
  state.list.mockResolvedValue({ path: '.', truncated: false, entries: [
    { name: 'notes.txt', type: 'file' }, { name: 'picture.png', type: 'file' }, { name: 'index.html', type: 'file' },
  ] })
  state.read.mockImplementation(async (_id, path, range) => {
    if ((range?.offset ?? 1) > 1) return more.promise
    return page(path, 1, false)
  })
  state.readAll.mockImplementation(async (_id, path) => ({
    absolutePath: `/fixture/${path}`, version: 'v1', offset: 0, eof: true, data: btoa(path.endsWith('html') ? '<p>Hi</p>' : 'img'),
  }))
  const panel = (section: 'files' | 'overview') => <NativeFilesPanel sessionId={'session' as SessionId}
    workspaceRoot="/fixture" section={section} service={state.service} ask={() => {}} t={t} />
  const view = render(panel('files'))
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'notes.txt' }))
    await screen.findByRole('button', { name: 'loadMore' })
    fireEvent.click(screen.getByRole('button', { name: 'loadMore' }))
    view.rerender(panel('overview'))
    await act(async () => { view.rerender(panel('files')) })
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toContain('notes.txt') })
    fireEvent.click(screen.getByRole('button', { name: 'picture.png' }))
    await waitFor(() => { expect(view.container.querySelector('img')).not.toBeNull() })
    view.rerender(panel('overview'))
    await act(async () => { view.rerender(panel('files')) })
    fireEvent.click(screen.getByRole('button', { name: 'index.html' }))
    await waitFor(() => { expect(view.container.querySelector('iframe')).not.toBeNull() })
    view.rerender(panel('overview'))
    await act(async () => { view.rerender(panel('files')) })
    const pane = view.container.querySelector('[data-workspace-file-preview]')!
    const selected = document.createTextNode('excerpt')
    pane.appendChild(selected)
    vi.spyOn(window, 'getSelection').mockReturnValue({ anchorNode: selected, focusNode: undefined, toString: () => '' } as unknown as Selection)
    fireEvent.click(screen.getByRole('button', { name: 'askSideChat' }))
    view.rerender(panel('overview'))
    fireEvent.click(screen.getAllByRole('button', { name: /closeDocument/u })[0]!)
    fireEvent.click(screen.getAllByRole('button', { name: /closeDocument/u })[0]!)
    fireEvent.click(screen.getAllByRole('button', { name: /closeDocument/u })[0]!)
  } finally {
    more.resolve(page('more', 1, true))
    vi.restoreAllMocks()
    await act(async () => { view.unmount() })
    await state.closed()
    for (const [key, descriptor] of descriptors) {
      if (descriptor === undefined) Reflect.deleteProperty(URL, key)
      else Object.defineProperty(URL, key, descriptor)
    }
  }
})

it('reloads each expanded directory from the files toolbar', async () => {
  const state = fixture()
  const view = render(<state.Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'folder' }))
    await screen.findByRole('button', { name: 'old-entry' })
    const before = state.list.mock.calls.filter(call => call[1] === './folder').length
    state.replaceFolder()
    fireEvent.click(screen.getByRole('button', { name: 'reloadFiles' }))
    await screen.findByRole('button', { name: 'fresh-entry' })
    expect(state.list.mock.calls.filter(call => call[1] === './folder').length).toBeGreaterThan(before)
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('keeps a stale or cancelled directory response from replacing the current read', async () => {
  const state = fixture()
  const stale = Promise.withResolvers<{ path: string; truncated: boolean; entries: { name: string; type: 'file' | 'directory' }[] }>()
  const currentPage = Promise.withResolvers<{ path: string; truncated: boolean; entries: { name: string; type: 'file' }[] }>()
  let rootReads = 0
  state.list.mockImplementation(async (_id, path) => {
    if (path !== '.') return { path, truncated: false, entries: [{ name: 'nested', type: 'file' as const }] }
    rootReads += 1
    if (rootReads === 1) return stale.promise
    return currentPage.promise
  })
  const view = render(<state.Panel />)
  try {
    await waitFor(() => { expect(state.list).toHaveBeenCalled() })
    fireEvent.click(screen.getByRole('button', { name: 'reloadFiles' }))
    await waitFor(() => { expect(rootReads).toBe(2) })
    currentPage.resolve({ path: '.', truncated: false, entries: [{ name: 'fresh.txt', type: 'file' }] })
    await screen.findByRole('button', { name: 'fresh.txt' })
    stale.resolve({ path: '.', truncated: false, entries: [{ name: 'stale.txt', type: 'file' }] })
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: 'stale.txt' })).toBeNull()
    expect(screen.getByRole('button', { name: 'fresh.txt' })).toBeTruthy()
  } finally {
    stale.resolve({ path: '.', truncated: false, entries: [] })
    currentPage.resolve({ path: '.', truncated: false, entries: [] })
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('shows a directory failure and ignores a rejection after the read is cancelled', async () => {
  const state = fixture()
  const hanging = Promise.withResolvers<{ path: string; truncated: boolean; entries: [] }>()
  state.list.mockImplementation(async (_id, path) => {
    if (path === '.') return hanging.promise
    return { path, truncated: false, entries: [] }
  })
  const cancelled = render(<state.Panel />)
  await waitFor(() => { expect(state.list).toHaveBeenCalled() })
  await act(async () => { cancelled.unmount() })
  hanging.reject(new Error('cancelled'))
  await Promise.resolve()
  const failed = fixture()
  failed.list.mockRejectedValue(new Error('unavailable'))
  const view = render(<failed.Panel />)
  try {
    expect(await screen.findByText('filesUnavailable')).toBeTruthy()
  } finally {
    await act(async () => { view.unmount() })
    await failed.closed()
    await state.closed()
  }
})

it('ignores an aborted preview read and reloads only while the tree watch is mounted', async () => {
  const state = fixture()
  const held = Promise.withResolvers<Page>()
  state.read.mockImplementationOnce(() => held.promise).mockResolvedValue(page('next', 1, true, 'v2'))
  const panel = (section: 'files' | 'overview') => <NativeFilesPanel sessionId={'session' as SessionId}
    workspaceRoot="/fixture" section={section} service={state.service} t={t} />
  const view = render(panel('files'))
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'preview-data' }))
    await waitFor(() => { expect(state.read).toHaveBeenCalledTimes(1) })
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/preview-data', version: 'v1' } }) })
    fireEvent.click(screen.getByRole('button', { name: 'preview-data' }))
    await act(async () => { held.resolve(page('stale', 1, true, 'v1')) })
    await waitFor(() => { expect(state.read.mock.calls.length).toBeGreaterThan(1) })
    view.rerender(panel('overview'))
    fireEvent.click(screen.getByRole('button', { name: 'reloadFiles' }))
  } finally {
    held.resolve(page('stale', 1, true, 'v1'))
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('retries a failed preview when a new file observation arrives', async () => {
  const state = fixture()
  const first = Promise.withResolvers<Page>()
  const more = Promise.withResolvers<Page>()
  state.read.mockImplementationOnce(() => first.promise).mockImplementation(async (_id, _path, range) => {
    if ((range?.offset ?? 1) > 1) return more.promise
    return page('fresh', 1, false, 'v2')
  })
  const view = render(<state.Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'preview-data' }))
    await waitFor(() => { expect(state.read).toHaveBeenCalledTimes(1) })
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/new-file', version: 'present' } }) })
    await act(async () => { first.reject(new Error('missing')) })
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('fresh') })
    await act(async () => { state.emit({ kind: 'change', change: { absolutePath: '/fixture/idle', absent: true } }) })
    fireEvent.click(screen.getByRole('button', { name: 'loadMore' }))
    await screen.findByRole('button', { name: 'fileLoading' })
    fireEvent.click(screen.getByRole('button', { name: 'fileLoading' }))
    await act(async () => { more.resolve(page('', 0, true, 'v2', 2)) })
    expect(view.container.querySelector('pre')?.textContent).toBe('fresh')
  } finally {
    first.resolve(page('fresh', 1, true))
    more.resolve(page('', 0, true))
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('skips preview failure bookkeeping after the read is cancelled', async () => {
  const state = fixture()
  state.list.mockResolvedValue({ path: '.', truncated: false, entries: [
    { name: 'preview-data', type: 'file' }, { name: 'notes.txt', type: 'file' },
  ] })
  const held = Promise.withResolvers<Page>()
  state.read.mockImplementationOnce(() => held.promise).mockResolvedValue(page('notes', 1, true))
  state.abortWithError()
  const view = render(<state.Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'preview-data' }))
    await waitFor(() => { expect(state.read).toHaveBeenCalledTimes(1) })
    fireEvent.click(screen.getByRole('button', { name: 'notes.txt' }))
    await act(async () => { held.reject(new Error('cancelled read')) })
    await waitFor(() => { expect(view.container.textContent).toContain('notes') })
  } finally {
    void held.promise.catch(() => undefined)
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('discards a later page whose version differs and rereads the first page', async () => {
  const state = fixture()
  let firstReads = 0
  state.read.mockImplementation(async (_id, _path, range) => {
    if ((range?.offset ?? 1) > 1) return page('v2 second page', 1, true, 'v2', 2)
    firstReads += 1
    return page(firstReads === 1 ? 'v1 first page' : 'v2 first page', 1, false, firstReads === 1 ? 'v1' : 'v2')
  })
  const view = render(<state.Panel />)
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'preview-data' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('v1 first page') })
    fireEvent.click(screen.getByRole('button', { name: 'loadMore' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('v2 first page') })
    expect(view.container.querySelector('pre')?.textContent).not.toContain('v2 second page')
    expect(firstReads).toBe(2)
  } finally {
    await act(async () => { view.unmount() })
    await state.closed()
  }
})

it('does not append a page from the previous document version after a reread', async () => {
  const state = fixture()
  const reread = Promise.withResolvers<Page>()
  const pageTwo = Promise.withResolvers<Page>()
  let firstReads = 0
  state.read.mockImplementation(async (_id, _path, range) => {
    if ((range?.offset ?? 1) > 1) return pageTwo.promise
    firstReads += 1
    return firstReads === 1 ? page('v1 first page', 1, false, 'v1') : reread.promise
  })
  const panel = (section: 'files' | 'overview') => <NativeFilesPanel sessionId={'session' as SessionId}
    workspaceRoot="/fixture" section={section} service={state.service} t={t} />
  const view = render(panel('files'))
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'preview-data' }))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('v1 first page') })
    view.rerender(panel('overview'))
    await act(async () => { view.rerender(panel('files')) })
    await waitFor(() => { expect(firstReads).toBe(2) })
    fireEvent.click(screen.getByRole('button', { name: 'loadMore' }))
    reread.resolve(page('v2 first page', 1, false, 'v2'))
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('v2 first page') })
    await act(async () => { pageTwo.resolve(page('v2 second page', 1, true, 'v2', 2)) })
    expect(view.container.querySelector('pre')?.textContent).toBe('v2 first page')
  } finally {
    reread.resolve(page('v2 first page', 1, false, 'v2'))
    pageTwo.resolve(page('v2 second page', 1, true, 'v2', 2))
    await act(async () => { view.unmount() })
    await state.closed()
  }
})
