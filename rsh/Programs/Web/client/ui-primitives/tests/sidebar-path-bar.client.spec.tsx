// @vitest-environment jsdom
/** Path rows clip when the text is wider than the pane. */
import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SidebarPathBar } from '../src/SidebarPathBar.tsx'

it('marks a path clipped when the text overflows and skips a missing observer', () => {
  const widths = new WeakMap<Element, number>()
  const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
  const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get(this: HTMLElement) { return widths.get(this) ?? 20 } })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get(this: HTMLElement) { return widths.get(this) ?? 100 } })
  const previous = globalThis.ResizeObserver
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: undefined })
  const view = render(<SidebarPathBar path="/workspace/app.ts" className="pane" icon={<span>i</span>}><button type="button">open</button></SidebarPathBar>)
  const text = view.container.querySelector('[class*="pathText"]')!
  const box = view.container.querySelector('[data-sidebar-path]')!
  widths.set(text, 400)
  widths.set(box, 40)
  view.rerender(<SidebarPathBar path="/workspace/renamed.ts" className="pane" />)
  expect(box.hasAttribute('data-sidebar-path-clipped') || view.container.querySelector('[data-sidebar-path-clipped]')).toBeTruthy()
  if (offset) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offset)
  if (client) Object.defineProperty(HTMLElement.prototype, 'clientWidth', client)
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: previous })
})
