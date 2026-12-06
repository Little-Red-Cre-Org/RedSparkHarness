// @vitest-environment jsdom
/** Source-control list, diff preview and side-chat handoff. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionId } from '@redspark/rsh-session/types'
import type { NativeSourceControlClient } from '@redspark/rsh-client-native-session/native'
import { NativeChanges, NativeDiff } from '../src/native-changes.tsx'

afterEach(cleanup)

const id = SessionId('scm')
const t = (key: string, values?: { name?: string }) => values?.name === undefined ? key : `${key}:${values.name}`
const change = { path: 'src/app.ts', group: 'working' as const, status: 'M' }
const staged = { path: 'src/app.ts', originalPath: 'src/old.ts', group: 'staged' as const, status: 'R' }

function service(status: Awaited<ReturnType<NativeSourceControlClient['status']>>, diffFails = false): NativeSourceControlClient {
  return {
    status: vi.fn(async () => status),
    diff: vi.fn(async () => {
      if (diffFails) throw new Error('diff')
      return { text: 'diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n', truncated: true }
    }),
  }
}

it('opens, closes and asks about a diff, including an unavailable workspace', async () => {
  const client = service({ kind: 'git', branch: 'main', truncated: true, changes: [change, staged,
    { path: 'notes.txt', group: 'untracked', status: '?' }, { path: 'conflict.txt', group: 'conflict', status: 'UU' }] })
  const expand = vi.fn()
  const ask = vi.fn()
  render(<NativeChanges sessionId={id} service={client} expand={expand} ask={ask} ratio={0.5}
    onRatioChange={() => {}} active t={t as never} />)
  expect(await screen.findByText('changesTruncated')).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: 'src/app.ts' })[0]!)
  expect(await screen.findByText('diffTruncated')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'askSideChat' }))
  expect(ask).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('tab', { name: /src\/old.ts|staged/u }))
  fireEvent.click(screen.getAllByRole('button', { name: /closeDocument/u })[0]!)
  cleanup()
  render(<NativeChanges sessionId={id} service={service({ kind: 'unavailable', reason: 'not-repository' })}
    expand={expand} ask={ask} ratio={0.5} onRatioChange={() => {}} active t={t as never} />)
  expect(await screen.findByText('notRepository')).toBeTruthy()
})

it('renders a failed diff and a combined hunk', async () => {
  const client = service({ kind: 'git', changes: [], truncated: false }, true)
  render(<NativeDiff sessionId={id} change={change} service={client} ask={() => {}} t={t as never} />)
  expect(await screen.findByText('diffUnavailable')).toBeTruthy()
  const patch = '@@@ -1,1 -1,1 +1,1 @@@\n context\ndiff --git a/a b/a\n'
  render(<NativeDiff sessionId={id} change={change} service={{ ...client, diff: async () => ({ text: patch, truncated: false }) }}
    ask={() => {}} expand={() => {}} t={t as never} />)
  expect(await screen.findByText(/context/u)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'openInCenter' }))
})

it('opens from a keyboard click, expands on double click, and hides the list', async () => {
  const client = service({ kind: 'git', branch: 'main', truncated: false, changes: [change] })
  const expand = vi.fn()
  render(<NativeChanges sessionId={id} service={client} expand={expand} ask={() => {}} ratio={0.4}
    onRatioChange={() => {}} active t={t as never} />)
  const row = await screen.findByRole('button', { name: 'src/app.ts' })
  fireEvent.click(row, { detail: 0 })
  expect(await screen.findByRole('tab', { name: /app.ts/u })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'hideChangesList' }))
  fireEvent.doubleClick(row)
  expect(expand).toHaveBeenCalled()
})

it('reports an empty workspace, a failed status, and a stale open diff', async () => {
  render(<NativeChanges sessionId={id} service={service({ kind: 'git', changes: [], truncated: false })}
    expand={() => {}} ask={() => {}} ratio={0.5} onRatioChange={() => {}} active t={t as never} />)
  expect(await screen.findByText('noChanges')).toBeTruthy()
  cleanup()
  render(<NativeChanges sessionId={id} service={{ status: vi.fn(async () => { throw new Error('down') }), diff: vi.fn() }}
    expand={() => {}} ask={() => {}} ratio={0.5} onRatioChange={() => {}} active={false} t={t as never} />)
  expect(screen.queryByText('changesUnavailable')).toBeNull()
})

it('defers a single pointer click and restores the selected diff', async () => {
  vi.useFakeTimers()
  const patch = '@@ -1,2 +1,2 @@\n context\n-old\n+new\n@@ -0,0 +1 @@\n-orphan\n'
  const client = service({ kind: 'git', branch: 'main', truncated: false, changes: [change, staged] })
  client.diff = vi.fn(async () => ({ text: patch, truncated: false }))
  const ask = vi.fn()
  const expand = vi.fn()
  try {
    const view = render(<NativeChanges sessionId={id} service={client} expand={expand} ask={ask} ratio={0.5}
      onRatioChange={() => {}} active t={t as never} />)
    await act(async () => { await vi.runAllTimersAsync() })
    const rows = screen.getAllByRole('button', { name: 'src/app.ts' })
    fireEvent.click(rows[0]!, { detail: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(450) })
    expect(screen.getByRole('tab', { name: /app\.ts/u })).toBeTruthy()
    fireEvent.click(rows[0]!, { detail: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(450) })
    fireEvent.click(rows[1]!, { detail: 0 })
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: /closeDocument/u })[0]!)
    expect(screen.getAllByRole('tab')).toHaveLength(1)
    window.dispatchEvent(new Event('focus'))
    fireEvent.click(screen.getByRole('button', { name: 'refreshChanges' }))
    fireEvent.click(screen.getByRole('button', { name: 'openInCenter' }))
    expect(expand).toHaveBeenCalled()
    await act(async () => { await vi.runAllTimersAsync() })
    const code = view.container.querySelector('code')
    expect(code).not.toBeNull()
    const selected = document.createTextNode('context')
    code!.appendChild(selected)
    vi.spyOn(window, 'getSelection').mockReturnValue({ anchorNode: selected, focusNode: selected, toString: () => 'context' } as unknown as Selection)
    const askButton = screen.getByRole('button', { name: 'askSideChat' })
    fireEvent.mouseDown(askButton)
    fireEvent.click(askButton)
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('context'))
    vi.mocked(window.getSelection).mockReturnValue(null)
    fireEvent.click(askButton)
    expect(ask).toHaveBeenLastCalledWith(expect.stringContaining(patch.trim().slice(0, 20)))
    view.rerender(<NativeChanges sessionId={id} service={client} expand={expand} ask={ask} ratio={0.5}
      onRatioChange={() => {}} active={false} t={t as never} />)
    fireEvent.click(screen.getAllByRole('button', { hidden: true, name: /closeDocument/u })[0]!)
  } finally { vi.useRealTimers(); vi.restoreAllMocks() }
})

it('reports a failed status and an aborted diff', async () => {
  const pending = Promise.withResolvers<{ text: string; truncated: boolean }>()
  render(<NativeChanges sessionId={id} service={{ status: vi.fn(async () => { throw new Error('down') }), diff: vi.fn() }}
    expand={() => {}} ask={() => {}} ratio={0.5} onRatioChange={() => {}} active t={t as never} />)
  expect(await screen.findByText('changesUnavailable')).toBeTruthy()
  const diff = render(<NativeDiff sessionId={id} change={change} service={{ status: vi.fn(), diff: vi.fn(() => pending.promise) }}
    ask={() => {}} active t={t as never} />)
  diff.unmount()
  await pending.resolve({ text: 'diff --git a b\n', truncated: false })
  const rejected = Promise.withResolvers<{ text: string; truncated: boolean }>()
  const late = rejected.promise
  late.catch(() => undefined)
  const failed = render(<NativeDiff sessionId={id} change={change} service={{ status: vi.fn(), diff: vi.fn(() => late) }}
    ask={() => {}} active t={t as never} />)
  failed.unmount()
  rejected.reject(new Error('late'))
  await Promise.resolve()
})

it('closes a deferred diff, keeps a fallback tab, and shows a stale path', async () => {
  vi.useFakeTimers()
  const client = service({ kind: 'git', branch: 'main', truncated: false, changes: [change, staged] })
  const ask = vi.fn()
  try {
    const view = render(<NativeChanges sessionId={id} service={client} expand={() => {}} ask={ask} ratio={0.5}
      onRatioChange={() => {}} active t={t as never} />)
    await act(async () => { await vi.runAllTimersAsync() })
    const row = screen.getAllByRole('button', { name: 'src/app.ts' })[0]!
    fireEvent.click(row, { detail: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(450) })
    const code = view.container.querySelector('code')
    expect(code).not.toBeNull()
    const selected = document.createTextNode('context')
    code!.appendChild(selected)
    const selection = { anchorNode: selected, focusNode: undefined, toString: () => '' }
    vi.spyOn(window, 'getSelection').mockReturnValue(selection as unknown as Selection)
    fireEvent.click(screen.getByRole('button', { name: 'askSideChat' }))
    expect(ask).toHaveBeenCalled()
    fireEvent.doubleClick(row)
    expect(screen.queryByRole('tab')).toBeNull()
    fireEvent.click(row, { detail: 2 })
    const rows = screen.getAllByRole('button', { name: 'src/app.ts' })
    fireEvent.click(rows[0]!, { detail: 0 })
    fireEvent.click(rows[1]!, { detail: 0 })
    fireEvent.click(screen.getAllByRole('button', { name: /closeDocument/u })[1]!)
    expect(screen.getAllByRole('tab')).toHaveLength(1)
    view.rerender(<NativeChanges sessionId={id} service={service({ kind: 'git', changes: [], truncated: false })}
      expand={() => {}} ask={ask} ratio={0.5} onRatioChange={() => {}} active t={t as never} />)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByText('diffUnavailable')).toBeTruthy()
  } finally { vi.useRealTimers(); vi.restoreAllMocks() }
  const rejected = Promise.withResolvers<never>()
  const failed = render(<NativeChanges sessionId={id} service={{ status: () => rejected.promise, diff: vi.fn() }}
    expand={() => {}} ask={() => {}} ratio={0.5} onRatioChange={() => {}} active t={t as never} />)
  failed.unmount()
  rejected.reject(new Error('late status'))
  await rejected.promise.catch(() => undefined)
  const resolved = Promise.withResolvers<Awaited<ReturnType<NativeSourceControlClient['status']>>>()
  const late = render(<NativeChanges sessionId={id} service={{ status: () => resolved.promise, diff: vi.fn() }}
    expand={() => {}} ask={() => {}} ratio={0.5} onRatioChange={() => {}} active t={t as never} />)
  late.unmount()
  resolved.resolve({ kind: 'git', branch: 'main', truncated: false, changes: [] })
  await resolved.promise
})
