// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeContextSummary, NativeSessionListItem } from '@redspark/rsh-client-native-session/list-types'
import type { NativeContextOverviewItem, NativeSessionClient } from '@redspark/rsh-client-native-session/native'
import { SESSION_FORMAT_VERSION, SessionId } from '@redspark/rsh-session/types'
import { dailySeries, overviewMeasurements, useOverview } from '../src/overview.ts'

afterEach(cleanup)

function session(index: number, updatedAt = 1): Pick<NativeSessionListItem, 'header' | 'updatedAt'> {
  return { header: { id: SessionId(`overview-${index}`), version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false }, updatedAt }
}

const composition = { system: 0, tools: 0, user: 0, injected: 0, skills: 0, reasoning: 0, answers: 0, toolCalls: 0, toolResults: 0 }

it('finishes each requested page before coalescing live changes for the same Session', async () => {
  const first = Promise.withResolvers<readonly NativeContextOverviewItem[]>()
  const second = Promise.withResolvers<readonly NativeContextOverviewItem[]>()
  const read = vi.fn<NativeSessionClient['contextOverview']>().mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise).mockResolvedValue([])
  const sessions = Array.from({ length: 18 }, (_, index) => session(index))
  const rendered = renderHook(({ rows }) => useOverview(rows, read), { initialProps: { rows: sessions } })
  await waitFor(() => { expect(read).toHaveBeenCalledTimes(1) })
  const [, original] = read.mock.calls[0]!
  rendered.rerender({ rows: [session(0, 2), ...sessions.slice(1)] })
  rendered.rerender({ rows: [session(0, 3), ...sessions.slice(1)] })
  expect(original?.aborted).toBe(false)
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => { first.resolve([]); await first.promise })
  expect(read).toHaveBeenNthCalledWith(2, sessions.slice(16).map(row => row.header.id), original)
  await act(async () => { second.resolve([]); await second.promise })
  await waitFor(() => { expect(rendered.result.current.status).toBe('ready') })
  expect(read).toHaveBeenNthCalledWith(3, [session(0).header.id], original)
  expect(rendered.result.current.values.get(session(0).header.id)?.updatedAt).toBe(3)
  rendered.rerender({ rows: [session(0, 3)] })
  expect(rendered.result.current.values.size).toBe(1)
  rendered.unmount()
  expect(original?.aborted).toBe(true)
})

it('replaces prior-generation overview quotes together and ignores a superseded read', async () => {
  const rows = [session(0)]
  const id = rows[0]!.header.id
  const summary = { composition, days: [], missingUsage: 0 }
  const pending = Promise.withResolvers<readonly NativeContextOverviewItem[]>()
  const current = { ...summary, totals: { input: 10, output: 1, total: 11, unpriced: 0, incomplete: 0, estimatedUsd: 2 } }
  const read = vi.fn<NativeSessionClient['contextOverview']>().mockResolvedValueOnce([{ sessionId: id, summary }])
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce([{ sessionId: id, summary: current }])
  const rendered = renderHook(({ price }) => useOverview(rows, read, price), { initialProps: { price: 0 } })
  await waitFor(() => { expect(rendered.result.current.values.get(id)?.summary).toEqual(summary) })
  rendered.rerender({ price: 1 })
  expect(rendered.result.current.values.get(id)?.summary).toEqual(summary)
  rendered.rerender({ price: 2 })
  expect(read.mock.calls[1]?.[1]?.aborted).toBe(true)
  await waitFor(() => { expect(rendered.result.current.values.get(id)?.summary).toEqual(current) })
  await act(async () => {
    pending.resolve([{ sessionId: id, summary }])
    await pending.promise
  })
  expect(rendered.result.current.values.get(id)?.summary).toEqual(current)
  expect(read).toHaveBeenCalledTimes(3)
})

it('retains successful pages when an outstanding Session fails, and retries that page', async () => {
  const read = vi.fn<NativeSessionClient['contextOverview']>().mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue([])
  const sessions = Array.from({ length: 17 }, (_, index) => session(index))
  const rendered = renderHook(() => useOverview(sessions, read))
  await waitFor(() => { expect(rendered.result.current.status).toBe('failed') })
  expect(rendered.result.current.values.size).toBe(16)
  await act(async () => { rendered.result.current.retry() })
  await waitFor(() => { expect(rendered.result.current.status).toBe('ready') })
  expect(read).toHaveBeenCalledTimes(3)
  expect(read.mock.calls[2]?.[0]).toEqual([session(16).header.id])
})

it.each(['result', 'failure'] as const)('ignores a late %s after the overview closes', async (outcome) => {
  const response = Promise.withResolvers<readonly NativeContextOverviewItem[]>()
  const read = vi.fn<NativeSessionClient['contextOverview']>().mockReturnValue(response.promise)
  const rows = [session(0)]
  const rendered = renderHook(() => useOverview(rows, read))
  await waitFor(() => { expect(read).toHaveBeenCalledTimes(1) })
  const last = rendered.result.current
  rendered.unmount()
  expect(read.mock.calls[0]?.[1]?.aborted).toBe(true)
  await act(async () => {
    if (outcome === 'result') response.resolve([])
    else response.reject(new Error('Read cancelled'))
    await response.promise.catch(() => undefined)
  })
  expect(last.values.size).toBe(0)
})

it('retains blank days and distinguishes real zeroes from unsupplied measurements', () => {
  const buildDay = (day: number, usage?: NativeContextSummary['totals']): NativeContextSummary['days'][number] => ({
    day, composition, steps: 1, turns: 1, tools: 0, missingUsage: 0, programs: [], skills: [], toolNames: [], usage,
  })
  const usage = { input: 3, output: 2, total: 5, unpriced: 0, incomplete: 0 }
  const rows = [{ days: [buildDay(1, usage), buildDay(2, { ...usage, cacheRead: 0, estimatedUsd: 0 })] },
    { days: [buildDay(2), buildDay(2, { ...usage, cacheRead: 4, estimatedUsd: 0.5 })] }]
  expect(dailySeries(rows, 2, 3)).toEqual([
    { day: 2, activity: 3, total: 10, cache: 4, cost: 0.5 }, { day: 3, activity: 0 },
  ])
  expect(dailySeries(rows, 1, 1)).toEqual([{ day: 1, activity: 1, total: 5 }])
})

it('weights cache hits across recorded agents and preserves missing-counter and recorded-time distinctions', () => {
  const day: NativeContextSummary['days'][number] = { day: 1, composition, steps: 1, turns: 1, tools: 0, missingUsage: 0,
    programs: [], skills: [], toolNames: [], activeMs: 2_000, cacheHit: { readTokens: 50, promptTokens: 100 },
  }
  const child = { ...day, activeMs: 1_000, cacheHit: { readTokens: 0, promptTokens: 25 } }
  expect(overviewMeasurements([day, child], false)).toEqual({ activeMs: 3_000, cacheHit: 0.4 })
  expect(overviewMeasurements([day, child], true)).toEqual({ activeMs: 3_000, cacheHit: undefined })
  expect(overviewMeasurements([day, { ...child, missingCacheHit: 1 }], false)).toEqual({ activeMs: 3_000, cacheHit: undefined })
})
