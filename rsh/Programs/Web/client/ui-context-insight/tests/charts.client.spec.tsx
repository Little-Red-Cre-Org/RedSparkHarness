// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeContextStep } from '@redspark/rsh-client-native-session/list-types'
import type {} from '../src/native.tsx'
import { CompositionChart, DailyTrend, PromptBands, RequestChart } from '../src/charts.tsx'
import { en } from '../src/locales.ts'

function t(key: unknown, values?: Record<string, unknown>): string {
  if (typeof key !== 'string') throw new Error('Expected a locale key')
  return ((en as Record<string, string>)[key] ?? key).replace(/\{(\w+)\}/gu, (_, name: string) => {
    const value = values?.[name]
    return typeof value === 'number' || typeof value === 'string' ? String(value) : ''
  })
}
const empty = { system: 0, tools: 0, user: 0, injected: 0, skills: 0, reasoning: 0, answers: 0, toolCalls: 0, toolResults: 0 }

afterEach(cleanup)

it('renders an accurate composition legend for zero and mixed contexts', () => {
  const chart = render(<CompositionChart composition={empty} t={t} />)
  expect(screen.getAllByText('0 tokens')).toHaveLength(9)
  expect(chart.container.querySelectorAll('circle')).toHaveLength(1)
  chart.rerender(<CompositionChart composition={{ ...empty, user: 6, tools: 4 }} t={t} />)
  expect(chart.container.querySelectorAll('circle')).toHaveLength(3)
  expect(screen.getByText('60%')).toBeTruthy()
  expect(screen.getByText('40%')).toBeTruthy()
})

it('plots explicit zeroes and retains gaps, while presenting a fully unknown series as unavailable', () => {
  const card = render(<DailyTrend label="Usage" points={[{ label: '01', value: undefined }]} formatValue={String} unavailable="Unavailable" />)
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByText('Unavailable')).toBeTruthy()
  card.rerender(<DailyTrend label="Usage" points={[{ label: '01', value: 0 }]} formatValue={String} unavailable="Unavailable" />)
  expect(screen.getByRole('img', { name: 'Usage · 01: 0' })).toBeTruthy()
  const points = [{ label: '01', value: 0 }, { label: '02', value: undefined }, { label: '03', value: 3 }, { label: '04', value: 4 }]
  card.rerender(<DailyTrend label="Usage" points={points} formatValue={String} unavailable="Unavailable" />)
  const plot = screen.getByRole('img', { name: 'Usage · 01: 0, 02: Unavailable, 03: 3, 04: 4' })
  expect(plot.querySelectorAll('polyline')).toHaveLength(2)
  expect(plot.querySelectorAll('circle')).toHaveLength(3)
})

it('navigates keyboard-accessible prompt bands by their stable entry', () => {
  const select = vi.fn()
  render(<PromptBands items={[
    { category: 'tools', name: 'schema', entry: 4, tokens: 7, text: '{}' },
    { category: 'user', entry: 5, tokens: 3, text: 'task' },
  ]} selected={5} select={select} t={t} />)
  const group = within(screen.getByRole('group', { name: 'Ordered prompt bands' }))
  expect(group.getByRole('button', { name: 'User messages · 3 tokens' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(group.getByRole('button', { name: 'Tool definitions · 7 tokens' }))
  expect(select).toHaveBeenCalledWith(4)
})

it('shows signed changes only after an observed baseline and associates only in-range event annotations', () => {
  const rows: NativeContextStep[] = [
    { seq: 5, fromSeq: 3, throughSeq: 7, turn: 1, step: 1, attempt: 1, time: 0, composition: { ...empty, user: 23, tools: 2 } },
    { seq: 10, fromSeq: 8, throughSeq: 11, turn: 1, step: 2, attempt: 1, time: 0, composition: { ...empty, user: 5, tools: 9 } },
  ]
  const select = vi.fn()
  render(<RequestChart rows={rows} events={[
    { seq: 1, time: 0, kind: 'injection', label: 'Older event' }, { seq: 4, time: 0, kind: 'model', label: 'The route' },
    { seq: 6, time: 0, kind: 'file', label: 'Ignored on chart' }, { seq: 7, time: 0, kind: 'compaction', label: 'Compaction' },
  ]} firstEvent={3} delta selected={10} select={select} t={t} />)
  const first = screen.getByRole('button', { name: 'Turn 1 · Step 1 · Attempt 1' })
  const second = screen.getByRole('button', { name: 'Turn 1 · Step 2 · Attempt 1' })
  expect(first.querySelector('[data-category]')).toBeNull()
  expect(first.title).toContain('Model change')
  expect(first.title).not.toContain('Injection')
  expect(second.title).toContain('User messages: -18')
  expect(second.title).toContain('Tool definitions: 7')
  expect(second.title).toContain('Compaction')
  expect(second.title).not.toContain('File')
  fireEvent.focus(first)
  expect(screen.getByText(/25 estimated tokens/u)).toBeTruthy()
  fireEvent.blur(first)
  fireEvent.pointerEnter(second)
  expect(screen.getByText(/14 estimated tokens/u)).toBeTruthy()
  fireEvent.pointerLeave(second)
  fireEvent.click(second)
  expect(select).toHaveBeenCalledWith(10)
  fireEvent.click(screen.getByRole('button', { name: 'Fit requests' }))
  expect(screen.getByRole('button', { name: 'Fit requests' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
  expect(screen.getByRole('button', { name: 'Fit requests' }).getAttribute('aria-pressed')).toBe('true')
})
