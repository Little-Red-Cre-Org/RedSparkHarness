// @vitest-environment jsdom
/** Pointer deferral, empty filters, and ancestor expansion for workspace file rows. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceFileTreeRows, type WorkspaceFileTreeLabels, type WorkspaceFileTreeRowsProps } from '../src/WorkspaceFileTreeRows.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const labels: WorkspaceFileTreeLabels = {
  loading: 'loading', empty: 'empty', truncated: 'truncated', other: 'other',
}

function props(overrides: Partial<WorkspaceFileTreeRowsProps> = {}): WorkspaceFileTreeRowsProps {
  return {
    root: 'root',
    expanded: [],
    levels: { root: { kind: 'ready', entries: [{ name: 'notes.txt', type: 'file' }], truncated: false } },
    labels,
    onToggle: () => {},
    onOpen: () => {},
    ...overrides,
  }
}

it('defers a pointer click, cancels it, and opens after the delay', () => {
  vi.useFakeTimers()
  const onOpen = vi.fn()
  const onOpenInCenter = vi.fn()
  const view = render(<WorkspaceFileTreeRows {...props({
    deferPointerOpen: true, onOpen, onOpenInCenter, activePath: 'root/notes.txt',
  })} />)
  const file = screen.getByRole('button', { name: 'notes.txt' })
  fireEvent.click(file, { detail: 2 })
  fireEvent.doubleClick(file)
  expect(onOpenInCenter).toHaveBeenCalledWith('root/notes.txt')
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.click(file, { detail: 1 })
  fireEvent.doubleClick(file)
  act(() => { vi.advanceTimersByTime(500) })
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.click(file, { detail: 1 })
  view.unmount()
  act(() => { vi.advanceTimersByTime(500) })
  expect(onOpen).not.toHaveBeenCalled()
  render(<WorkspaceFileTreeRows {...props({ deferPointerOpen: true, onOpen, onOpenInCenter })} />)
  fireEvent.click(screen.getByRole('button', { name: 'notes.txt' }), { detail: 1 })
  act(() => { vi.advanceTimersByTime(450) })
  expect(onOpen).toHaveBeenCalledWith('root/notes.txt')
})

it('labels an empty listing and expands only directories that contain a match', () => {
  const { rerender } = render(<WorkspaceFileTreeRows {...props({
    levels: { root: { kind: 'ready', entries: [], truncated: false } },
  })} />)
  expect(screen.getByText('empty')).toBeTruthy()
  rerender(<WorkspaceFileTreeRows {...props({
    filter: 'zzz',
    levels: { root: { kind: 'ready', entries: [{ name: 'notes.txt', type: 'file' }], truncated: false } },
  })} />)
  expect(screen.getByText('empty')).toBeTruthy()
  rerender(<WorkspaceFileTreeRows {...props({
    filter: 'zzz',
    labels: { ...labels, noFilterMatches: 'none' },
    levels: { root: { kind: 'ready', entries: [{ name: 'notes.txt', type: 'file' }], truncated: false } },
  })} />)
  expect(screen.getByText('none')).toBeTruthy()
  rerender(<WorkspaceFileTreeRows {...props({
    filter: 'MATCH',
    expanded: ['root/dirB'],
    levels: {
      root: { kind: 'ready', truncated: false, entries: [
        { name: 'dirA', type: 'directory' }, { name: 'dirB', type: 'directory' },
        { name: 'dirC', type: 'directory' }, { name: 'dirD', type: 'directory' },
        { name: 'plain.txt', type: 'file' }, { name: 'match-root.txt', type: 'file' },
        { name: 'socket', type: 'other' },
      ] },
      'root/dirA': { kind: 'ready', truncated: false, entries: [{ name: 'match.txt', type: 'file' }] },
      'root/dirB': { kind: 'ready', truncated: false, entries: [{ name: 'match-too.txt', type: 'file' }] },
      'root/dirC': { kind: 'ready', truncated: false, entries: [{ name: 'other.txt', type: 'file' }] },
      'root/dirD': { kind: 'loading' },
    },
  })} />)
  expect(screen.getByRole('button', { name: 'match.txt' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'match-too.txt' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'other.txt' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'plain.txt' })).toBeNull()
  expect(screen.getByRole('button', { name: 'match-root.txt' })).toBeTruthy()
})
