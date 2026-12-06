// @vitest-environment jsdom
/** Workspace split preference and separator controls. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeWorkspaceSplit, useWorkspaceSplitPreference } from '../src/native-split.tsx'

afterEach(() => { cleanup(); localStorage.clear() })

function Harness({ visible = 'both' as const }: { visible?: 'both' | 'left' | 'right' }) {
  const [ratio, setRatio] = useWorkspaceSplitPreference('files')
  return <NativeWorkspaceSplit left={<p>Preview</p>} right={<p>List</p>} ratio={ratio} onRatioChange={setRatio}
    label="Resize" hint="Drag" visible={visible} />
}

it('remembers a clamped ratio and moves it from the keyboard and pointer', () => {
  localStorage.setItem('rsh.workspace.split.files', '0.62')
  render(<Harness />)
  const separator = screen.getByRole('separator', { name: 'Resize' })
  expect(separator.getAttribute('aria-valuenow')).toBe('62')
  fireEvent.keyDown(separator, { key: 'ArrowRight' })
  fireEvent.keyDown(separator, { key: 'End' })
  expect(separator.getAttribute('aria-valuenow')).toBe('70')
  fireEvent.keyDown(separator, { key: 'Home' })
  fireEvent.keyDown(separator, { key: 'ArrowLeft' })
  expect(separator.getAttribute('aria-valuenow')).toBe('30')
  fireEvent.doubleClick(separator)
  expect(separator.getAttribute('aria-valuenow')).toBe('50')
  Object.defineProperty(separator.parentElement!, 'clientWidth', { value: 412 })
  separator.setPointerCapture = () => {}
  fireEvent.pointerDown(separator, { button: 0, pointerId: 1, clientX: 100 })
  fireEvent.pointerMove(separator, { pointerId: 1, clientX: 140 })
  fireEvent.pointerUp(separator, { pointerId: 1, clientX: 140 })
  fireEvent.pointerDown(separator, { button: 1, pointerId: 2, clientX: 0 })
  fireEvent.lostPointerCapture(separator, { pointerId: 3 })
  expect(Number(separator.getAttribute('aria-valuenow'))).toBeGreaterThan(50)
})

it('hides one pane and ignores unusable storage', () => {
  const storage = { getItem: () => { throw new DOMException('denied') }, setItem: () => { throw new DOMException('denied') } }
  vi.stubGlobal('localStorage', storage)
  render(<Harness visible="left" />)
  expect(screen.queryByRole('separator')).toBeNull()
  expect(screen.getByText('Preview')).toBeTruthy()
  vi.unstubAllGlobals()
})

it('rethrows storage failures that are not access denials and ignores other keys', () => {
  const storage = { getItem: () => { throw new Error('quota') }, setItem: () => { throw new Error('quota') } }
  vi.stubGlobal('localStorage', storage)
  expect(() => { render(<Harness visible="right" />) }).toThrow('quota')
  vi.unstubAllGlobals()
  render(<Harness />)
  const separator = screen.getByRole('separator', { name: 'Resize' })
  fireEvent.keyDown(separator, { key: 'ArrowUp' })
  fireEvent.pointerDown(separator, { button: 0, pointerId: 4, clientX: 10 })
  expect(separator.getAttribute('aria-valuenow')).toBe('50')
})

it('rethrows a storage write that is not an access denial', () => {
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: () => '0.5', setItem: () => { throw new Error('quota') } })
  render(<Harness />)
  expect(() => { vi.advanceTimersByTime(200) }).toThrow('quota')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('ignores a mismatched pointer and clears a lost capture', () => {
  render(<Harness />)
  const separator = screen.getByRole('separator', { name: 'Resize' })
  Object.defineProperty(separator.parentElement!, 'clientWidth', { configurable: true, value: 400 })
  separator.setPointerCapture = () => {}
  fireEvent.pointerDown(separator, { button: 0, pointerId: 7, clientX: 20 })
  fireEvent.pointerMove(separator, { pointerId: 8, clientX: 80 })
  expect(separator.getAttribute('aria-valuenow')).toBe('50')
  fireEvent.lostPointerCapture(separator, { pointerId: 7 })
  fireEvent.pointerMove(separator, { pointerId: 7, clientX: 80 })
  expect(separator.getAttribute('aria-valuenow')).toBe('50')
})

it('ignores a storage denial while saving and a separator without a measured width', () => {
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: () => '0.5', setItem: () => { throw new DOMException('denied') } })
  render(<Harness />)
  expect(() => { vi.advanceTimersByTime(200) }).not.toThrow()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  render(<Harness />)
  const separator = screen.getAllByRole('separator', { name: 'Resize' }).at(-1)!
  Object.defineProperty(separator.parentElement!, 'clientWidth', { configurable: true, value: undefined })
  fireEvent.pointerDown(separator, { button: 0, pointerId: 9, clientX: 10 })
  fireEvent.pointerUp(separator, { pointerId: 9, clientX: 10 })
  expect(separator.getAttribute('aria-valuenow')).toBe('50')
})
