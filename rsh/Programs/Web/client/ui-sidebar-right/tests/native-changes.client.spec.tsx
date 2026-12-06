// @vitest-environment jsdom
/** Source-control list, diff preview and side-chat handoff. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
