// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeContextDetail, NativeContextSnapshot, NativeContextSummary, NativeSessionListItem } from '@redspark/rsh-client-native-session/list-types'
import { createNativeSessionClient } from '@redspark/rsh-client-native-session/native'
import { SESSION_FORMAT_VERSION, SessionId } from '@redspark/rsh-session/types'
import type {} from '../src/native.tsx'
import { en } from '../src/locales.ts'
import type { ContextPreferences } from '../src/preferences.ts'
import { Fleet, Insights, SessionContext, type ContextReads } from '../src/views.tsx'

function t(key: unknown, values?: Record<string, unknown>): string {
  if (typeof key !== 'string') throw new Error('Expected a locale key')
  return ((en as Record<string, string>)[key] ?? key).replace(/\{(\w+)\}/gu, (_, name: string) => {
    const value = values?.[name]
    return typeof value === 'number' || typeof value === 'string' ? String(value) : ''
  })
}
const now = Date.UTC(2026, 11, 4, 10)
const today = Math.floor(now / 86_400_000)
const earlier = today - 9
const composition = { system: 2, tools: 3, user: 9, injected: 0, skills: 0, reasoning: 0, answers: 0, toolCalls: 0, toolResults: 0 }
const preferences: ContextPreferences = {
  range: 'today', granularity: 'steps', mode: 'total', placement: 'both', fleet: true, overview: true, balance: 'hidden',
}

async function fixtureWorkflowSnapshot(activity: readonly unknown[]): Promise<NativeContextSnapshot> {
  const client = createNativeSessionClient({ call: async () => ({ ok: true, value: {
    summary: { days: [], composition, missingUsage: 0 }, steps: [], activity, pending: false,
  } }) }, { maxFollowBufferChars: 1000 })
  return client.contextInsights(SessionId('workflow-fixture'))
}

function session(id: string, cwd: string): NativeSessionListItem {
  return {
    header: { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: now, isSeeded: false, cwd },
    updatedAt: now, blank: false, completed: true, running: false, runningSubagentCount: 0,
    hasActiveSchedule: false, titleProjection: { status: 'absent' },
  }
}

function day(day: number, input: number): NativeContextSummary['days'][number] {
  return { day, turns: 1, steps: 1, tools: 1, missingUsage: 0, composition,
    usage: { input, output: 0, total: input, cacheRead: 5, estimatedUsd: 0.3, unpriced: 0, incomplete: 0 },
    programs: [{ name: 'git', count: 1 }], skills: [], toolNames: [{ name: 'bash', count: 1 }],
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

type Outcome = 'result' | 'failure'

async function settle<T>(request: PromiseWithResolvers<T>, outcome: Outcome, value: T): Promise<void> {
  await act(async () => {
    if (outcome === 'result') request.resolve(value)
    else request.reject(new Error('Read disconnected'))
    await request.promise.catch(() => undefined)
  })
}

it('filters all daily charts to the selected heatmap day even outside the active preset', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const row = session('recorded', '/workspace')
  const read = vi.fn<ContextReads['contextOverview']>().mockResolvedValue([{
    sessionId: row.header.id, summary: { days: [
      { ...day(earlier, 40), cacheHit: { readTokens: 5, promptTokens: 40 }, activeMs: 2_000 },
      { ...day(today - 3, 42), steps: 2, missingCacheHit: 1 },
      { ...day(today, 50), steps: 5, cacheHit: { readTokens: 5, promptTokens: 50 }, activeMs: 0 },
    ], composition, missingUsage: 0 },
  }])
  const balance = vi.fn<ContextReads['balance']>().mockResolvedValue([])
  const openSession = vi.fn()
  render(<Insights sessions={[row]} title={item => item.header.id} openSession={openSession}
    close={vi.fn()} preferences={preferences} read={read} balance={balance} setRangeDefault={vi.fn()} t={t} />)
  const chart = await screen.findByRole('img', { name: /Reported tokens by day .*50/u })
  expect(chart.getAttribute('aria-label')).not.toContain('40')
  expect(screen.getByText('10%', { exact: true })).toBeTruthy()
  expect(screen.getByText('0 sec', { exact: true })).toBeTruthy()
  const skills = screen.getByRole('heading', { name: 'Skills loaded' }).parentElement
  if (skills === null) throw new Error('Skills ledger missing')
  expect(within(skills).getByText('No matching entries.')).toBeTruthy()
  const label = new Date(earlier * 86_400_000).toLocaleDateString(undefined, { timeZone: 'UTC' })
  const middleDay = new Date((today - 3) * 86_400_000).toLocaleDateString(undefined, { timeZone: 'UTC' })
  expect(screen.getByRole('button', { name: `${label} · 1` }).getAttribute('data-intensity')).toBe('low')
  expect(screen.getByRole('button', { name: `${middleDay} · 2` }).getAttribute('data-intensity')).toBe('medium')
  fireEvent.click(screen.getByRole('button', { name: `${label} · 1` }))
  expect(screen.getByRole('img', { name: `Reported tokens by day · ${label}: 40` })).toBeTruthy()
  expect(screen.getByText('12.5%', { exact: true })).toBeTruthy()
  expect(screen.getByText('2 sec', { exact: true })).toBeTruthy()
  const price = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(0.3)
  expect(screen.getByRole('img', { name: `Estimated cost by day · ${label}: ${price}` })).toBeTruthy()
  expect(screen.getByRole('img', { name: `Cache reads by day · ${label}: 5` })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: 'recorded' }))
  expect(openSession).toHaveBeenCalledWith(row.header.id)
  fireEvent.click(screen.getByRole('button', { name: /All days/u }))
  expect(screen.getByRole('img', { name: /Reported tokens by day .*50/u })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: `${label} · 1` }))
  fireEvent.click(screen.getByRole('button', { name: `${label} · 1` }))
  expect(screen.getByRole('img', { name: /Reported tokens by day .*50/u })).toBeTruthy()
})

it('reports missing Session history without charting synthetic zero activity', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const row = session('missing-log', '/workspace')
  render(<Insights sessions={[row]} title={item => item.header.id} openSession={vi.fn()}
    close={vi.fn()} preferences={preferences} read={async () => [{ sessionId: row.header.id }]}
    balance={async () => []} setRangeDefault={vi.fn()} t={t} />)
  expect(await screen.findByText('Some session histories could not be read.')).toBeTruthy()
  const skills = screen.getByRole('heading', { name: 'Skills loaded' }).parentElement
  if (skills === null) throw new Error('Skills ledger missing')
  expect(within(skills).getByText('Unavailable')).toBeTruthy()
  expect(screen.queryByRole('img', { name: /Reported tokens by day/u })).toBeNull()
  const label = new Date(today * 86_400_000).toLocaleDateString(undefined, { timeZone: 'UTC' })
  expect(screen.getByRole('button', { name: `${label} · Unavailable` }).getAttribute('data-intensity')).toBe('unavailable')
  const missing = screen.getByRole('button', { name: 'missing-log' }).closest('li')
  if (missing === null) throw new Error('Missing Session row should remain visible')
  expect(within(missing).getAllByText('Unavailable')).toHaveLength(2)
  expect(within(missing).queryByText(/0 turns/u)).toBeNull()
})

it('applies workspace, tool and rank controls while preserving known and partial usage', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const first = session('first', '/one')
  const sibling = session('second', '/two')
  const second = { ...sibling, header: { ...sibling.header, origin: 'subagent' as const, parentSession: first.header.id } }
  const { cwd: _cwd, ...header } = session('unfiled', '/one').header
  const unfiled = { ...session('unfiled', '/one'), header }
  const noPressure = session('no-pressure', '/one')
  const archivedDay = today - 38
  const archived = { ...session('older', '/one'), updatedAt: archivedDay * 86_400_000 }
  const known = day(today, 25)
  const partial = { ...day(today, 12), missingUsage: 1, usage: {
    input: 12, output: 0, total: 12, unpriced: 1, incomplete: 1,
  }, programs: [{ name: 'cat', count: 2 }], toolNames: [], skills: [{ name: 'review', count: 1 }] }
  const balance = vi.fn<ContextReads['balance']>().mockRejectedValue(new Error('Unavailable'))
  const close = vi.fn()
  render(<Insights sessions={[unfiled, first, second, noPressure, archived]} title={row => row.header.id}
    openSession={vi.fn()} close={close}
    preferences={{ ...preferences, balance: 'account' }}
    read={async () => [
      { sessionId: first.header.id, summary: { days: [known], composition, missingUsage: 0, pressure: 123 } },
      { sessionId: second.header.id, summary: { days: [partial], composition, missingUsage: 1, pressure: 90, ledgersTruncated: true } },
      { sessionId: unfiled.header.id, summary: { days: [{ ...known, usage: undefined }], composition, missingUsage: 1 } },
      { sessionId: noPressure.header.id, summary: { days: [], composition, missingUsage: 0 } },
      { sessionId: archived.header.id, summary: { days: [day(archivedDay, 3)], composition, missingUsage: 0 } },
    ]} balance={balance} setRangeDefault={vi.fn()} t={t} />)
  expect(await screen.findByText('37 tokens')).toBeTruthy()
  expect(screen.getByText('Some requests have incomplete usage.')).toBeTruthy()
  expect(screen.getByText('Some usage has no matching token price.')).toBeTruthy()
  expect(screen.getByText('Some activity lists show only the most-used entries.')).toBeTruthy()
  expect(screen.getByText('Child sessions').nextElementSibling?.textContent).toBe('1')
  expect(screen.getByText('Root sessions').nextElementSibling?.textContent).toBe('3')
  expect(balance).toHaveBeenCalled()
  const sort = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Sort by' })
  fireEvent.change(sort, { target: { value: 'byTokens' } })
  fireEvent.change(sort, { target: { value: 'bySize' } })
  expect(screen.getByRole('button', { name: 'first' }).compareDocumentPosition(screen.getByRole('button', { name: 'unfiled' })))
    .toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  fireEvent.change(sort, { target: { selectedIndex: -1 } })
  expect(sort.value).toBe('bySize')
  expect(screen.getByRole('button', { name: 'cat · 2' }).compareDocumentPosition(screen.getByRole('button', { name: 'git · 2' })))
    .toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(screen.queryByRole('button', { name: 'older' })).toBeNull()
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: '/one' } })
  expect(screen.queryByRole('button', { name: 'second' })).toBeNull()
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'review · 1' }))
  expect(screen.queryByRole('button', { name: 'first' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Clear filter: review' }))
  expect(screen.getByRole('button', { name: 'first' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'review · 1' }))
  fireEvent.click(screen.getByRole('button', { name: 'review · 1' }))
  expect(screen.getByRole('button', { name: 'first' })).toBeTruthy()
  const search = screen.getByRole('textbox', { name: 'Search sessions' })
  fireEvent.change(search, { target: { value: 'does not exist' } })
  expect(screen.getByText('No matching sessions.')).toBeTruthy()
  fireEvent.change(search, { target: { value: '' } })
  fireEvent.click(within(screen.getByRole('group', { name: 'Activity intensity' })).getByRole('button', { name: 'Reported tokens' }))
  const label = new Date(today * 86_400_000).toLocaleDateString(undefined, { timeZone: 'UTC' })
  expect(screen.getByRole('button', { name: `${label} · 37` })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(close).toHaveBeenCalledOnce()
})

it.each(['result', 'failure'] as const)('ignores an account %s after balance is hidden', async (outcome) => {
  const request = Promise.withResolvers<Awaited<ReturnType<ContextReads['balance']>>>()
  const readBalance = vi.fn<ContextReads['balance']>().mockReturnValue(request.promise)
  const renderInsights = (balance: ContextPreferences['balance']) => <Insights sessions={[]}
    title={row => row.header.id} openSession={vi.fn()} close={vi.fn()} preferences={{ ...preferences, balance }}
    read={async () => []} balance={readBalance} setRangeDefault={vi.fn()} t={t} />
  const view = render(renderInsights('account'))
  await waitFor(() => { expect(readBalance).toHaveBeenCalledTimes(1) })
  view.rerender(renderInsights('hidden'))
  expect(readBalance.mock.calls[0]?.[1].aborted).toBe(true)
  await settle(request, outcome, [{ currency: 'CNY', balance: '2.00' }])
  expect(screen.queryByText('CNY 2.00')).toBeNull()
})

it('retries a failed Session read and opens the selected request text', async () => {
  const read = vi.fn<ContextReads['contextInsights']>().mockRejectedValueOnce(new Error('Refused')).mockResolvedValue({
    summary: { days: [], composition, missingUsage: 1, capacity: 100, pressure: 25,
      totals: { input: 8, output: 2, total: 10, unpriced: 1, incomplete: 1 },
    }, pending: false,
    steps: [{ seq: 5, fromSeq: 3, throughSeq: 6, turn: 1, step: 1, attempt: 1, time: now, composition,
      provider: 'mock', model: 'test', modelMs: 2, durationMs: 9, toolMs: 7 }], activity: [],
  })
  const detail = vi.fn<ContextReads['contextDetail']>().mockResolvedValue({ cut: 5,
    items: [{ category: 'user', entry: 0, tokens: 9, text: 'Recorded request contents' }], evidence: {
      input: [{ category: 'user', text: 'Short input excerpt', clipped: true, attachments: [
        { type: 'image', bytes: 42, width: 192, height: 120, mediaType: 'image/png' }, { type: 'file', name: 'report.txt', bytes: 21 },
      ] }],
      reply: [{ category: 'toolCalls', name: 'lookup', text: '{}' }], inputClipped: true,
      changes: [{ category: 'user', tokens: 5 }, { category: 'tools', tokens: -8 }],
    } })
  const reads: ContextReads = { contextInsights: read, contextDetail: detail, contextOverview: async () => [], balance: async () => [] }
  const { header } = session('recorded', '/workspace')
  render(<SessionContext sessionId={header.id} reads={reads} revision={1} preferences={preferences} t={t} />)
  const alert = await screen.findByRole('alert')
  fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('25 / 100 tokens')).toBeTruthy()
  expect(screen.getByText('10 tokens')).toBeTruthy()
  expect(screen.queryByText('Cache reads')).toBeNull()
  expect(screen.queryByText('Cache hit rate')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Turn 1 · Step 1 · Attempt 1' }))
  expect(await screen.findByText('Recorded request contents')).toBeTruthy()
  expect(screen.getByText('192 × 120 px · image/png · 42 bytes', { exact: false })).toBeTruthy()
  expect(screen.getByText('File · 21 bytes', { exact: false })).toBeTruthy()
  expect(screen.getByText('Short input excerpt…')).toBeTruthy()
  expect(screen.getByText('Tool calls · lookup')).toBeTruthy()
  expect(screen.getByText('-8 tokens', { exact: true })).toBeTruthy()
  expect(detail).toHaveBeenCalledWith(header.id, expect.objectContaining({ seq: 5 }), expect.any(AbortSignal))
  fireEvent.click(screen.getByRole('button', { name: 'Hide prompt' }))
  await waitFor(() => { expect(screen.queryByText('Recorded request contents')).toBeNull() })
  expect(screen.getByRole('heading', { name: 'Request evidence' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Browse prompt' }))
  expect(await screen.findByText('Recorded request contents')).toBeTruthy()
  expect(detail).toHaveBeenCalledTimes(1)
})

it('retains visible prompt items and retries the same cut after a continuation fails', async () => {
  const second = Promise.withResolvers<NativeContextDetail>()
  const detail = vi.fn<ContextReads['contextDetail']>().mockResolvedValueOnce({
    cut: 17, cursor: 1, items: [{ category: 'user', entry: 0, tokens: 9, text: 'Previously read prompt' }],
  }).mockReturnValueOnce(second.promise).mockResolvedValueOnce({
    cut: 17, items: [{ category: 'tools', entry: 1, tokens: 12, text: 'Later tool schema' }],
  })
  const reads: ContextReads = {
    contextInsights: async () => ({ summary: { days: [], composition, missingUsage: 0 }, pending: false, steps: [], activity: [] }),
    contextDetail: detail, contextOverview: async () => [], balance: async () => [],
  }
  const id = session('paging', '/workspace').header.id
  render(<SessionContext sessionId={id} reads={reads} revision={1} preferences={preferences} compact t={t} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Browse prompt' }))
  expect(await screen.findByText('Previously read prompt')).toBeTruthy()
  const more = screen.getByRole('button', { name: 'Load more' })
  fireEvent.click(more)
  expect(more).toHaveProperty('disabled', true)
  fireEvent.click(more)
  expect(detail).toHaveBeenCalledTimes(2)
  await act(async () => { second.reject(new Error('One page failed')); await second.promise.catch(() => undefined) })
  expect(screen.getByText('Previously read prompt')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Later tool schema')).toBeTruthy()
  expect(screen.getByText('Previously read prompt')).toBeTruthy()
  expect(detail.mock.calls.map(([, request]) => request)).toEqual([
    { seq: undefined }, { seq: undefined, cut: 17, cursor: 1 }, { seq: undefined, cut: 17, cursor: 1 },
  ])
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
})

it('distinguishes missing replies and baselines from unchanged requests and filters typed attachments', async () => {
  const detail = vi.fn<ContextReads['contextDetail']>().mockResolvedValueOnce({ cut: 5,
    evidence: { input: [], reply: [{ category: 'answers', text: 'First reply' }] }, items: [],
  }).mockResolvedValueOnce({ cut: 7, evidence: { input: [{ category: 'user', text: '' }], reply: [], replyUnavailable: true, changes: [] },
    items: [{ category: 'user', entry: 0, tokens: 9, text: '', attachments: [{ type: 'file', name: 'quoted.md', bytes: 20 }] },
      { category: 'tools', entry: 1, tokens: 3, text: 'Another tool' }],
  })
  const steps = [5, 7].map((seq, index) => ({
    seq, fromSeq: seq - 1, throughSeq: seq, turn: 1, step: index + 1, attempt: 1, time: now + index, composition,
  }))
  const reads: ContextReads = { contextInsights: async () => ({ summary: { days: [], composition, missingUsage: 0 },
    steps, activity: [], pending: false }), contextDetail: detail, contextOverview: async () => [], balance: async () => [],
  }
  render(<SessionContext sessionId={SessionId('evidence-assets')} reads={reads} revision={1} preferences={preferences} compact t={t} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Turn 1 · Step 1 · Attempt 1' }))
  expect(await screen.findByText('No earlier recorded request for comparison.')).toBeTruthy()
  expect(screen.getByText('First reply')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Turn 1 · Step 2 · Attempt 1' }))
  expect(await screen.findByText('No estimated category changes.')).toBeTruthy()
  const reply = screen.getByRole('heading', { name: 'Recorded reply and tool calls' }).parentElement
  if (reply === null) throw new Error('Missing request reply panel')
  expect(within(reply).getByText('Unavailable')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter content' }), { target: { value: 'quoted.md' } })
  expect(screen.getByText('quoted.md')).toBeTruthy()
  expect(screen.queryByText('Another tool')).toBeNull()
})

it('opens ordered prompt items, filters locally and retries an interrupted text expansion', async () => {
  const detail = vi.fn<ContextReads['contextDetail']>().mockRejectedValueOnce(new Error('Prompt unavailable')).mockResolvedValueOnce({ cut: 17, items: [
    { category: 'user', entry: 0, tokens: 9, text: 'Start of prompt, ', nextOffset: 17 },
    { category: 'tools', entry: 1, name: 'lookup', tokens: 12, text: 'Tool signature' },
  ] }).mockResolvedValueOnce({ cut: 17, items: [] }).mockRejectedValueOnce(new Error('Part unavailable')).mockResolvedValueOnce({ cut: 17, items: [
    { category: 'user', entry: 0, tokens: 9, text: 'rest of prompt' },
  ] })
  const reads: ContextReads = {
    contextInsights: async () => ({ summary: { days: [], composition, missingUsage: 0 }, pending: false, steps: [], activity: [] }),
    contextDetail: detail, contextOverview: async () => [], balance: async () => [],
  }
  const id = session('expand', '/workspace').header.id
  render(<SessionContext sessionId={id} reads={reads} revision={1} preferences={preferences} compact t={t} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Browse prompt' }))
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Retry' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Prompt order' }))
  const band = within(screen.getByRole('group', { name: 'Ordered prompt bands' }))
  fireEvent.click(band.getByRole('button', { name: 'User messages · 9 tokens' }))
  const expansion = screen.getByRole('button', { name: 'Load the rest of this item' })
  fireEvent.click(expansion)
  await waitFor(() => { expect(expansion).toHaveProperty('disabled', false) })
  fireEvent.click(expansion)
  expect(await screen.findByRole('alert')).toBeTruthy()
  fireEvent.click(expansion)
  expect(await screen.findByText('Start of prompt, rest of prompt')).toBeTruthy()
  expect(detail.mock.calls.slice(2).map(([, request]) => request)).toEqual([
    { seq: undefined, cut: 17, entry: 0, offset: 17 },
    { seq: undefined, cut: 17, entry: 0, offset: 17 }, { seq: undefined, cut: 17, entry: 0, offset: 17 },
  ])
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter content' }), { target: { value: 'lookup' } })
  expect(screen.queryByText('Start of prompt, rest of prompt')).toBeNull()
  expect(screen.getByText('Tool signature')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter content' }), { target: { value: 'not present' } })
  expect(screen.getByText('No matching entries.')).toBeTruthy()
})

it.each(['result', 'failure'] as const)('ignores an item continuation %s after prompt inspection closes', async (outcome) => {
  const request = Promise.withResolvers<NativeContextDetail>()
  const detail = vi.fn<ContextReads['contextDetail']>().mockResolvedValueOnce({ cut: 5, items: [
    { category: 'user', entry: 0, tokens: 2, text: 'First part', nextOffset: 10 },
  ] }).mockReturnValueOnce(request.promise)
  const reads: ContextReads = { contextDetail: detail,
    contextInsights: async () => ({ summary: { days: [], composition, missingUsage: 0 }, steps: [], activity: [], pending: false }),
    contextOverview: async () => [], balance: async () => [],
  }
  render(<SessionContext sessionId={SessionId('closed-item')} reads={reads} revision={1} preferences={preferences} compact t={t} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Browse prompt' }))
  const details = (await screen.findByText('First part')).closest('details')
  if (details === null) throw new Error('Expected prompt item disclosure')
  details.open = true
  fireEvent.click(within(details).getByRole('button', { name: 'Load the rest of this item' }))
  fireEvent.click(screen.getByRole('button', { name: 'Hide prompt' }))
  expect(detail.mock.calls[1]?.[2]?.aborted).toBe(true)
  await settle(request, outcome, { cut: 5, items: [{ category: 'user', entry: 0, tokens: 1, text: 'Late part' }] })
  expect(screen.queryByText('Late part')).toBeNull()
})

it('keeps older request pages stable during live revisions and previews known workspace files', async () => {
  const step = (seq: number, turn: number) => ({
    seq, fromSeq: seq - 1, throughSeq: seq + 1, turn, step: 1, attempt: 1, time: now, composition,
  })
  const latest = {
    summary: { days: [], composition, missingUsage: 0 }, pending: false, olderSteps: 10, olderActivity: 12,
    steps: [step(10, 2)], activity: [{ kind: 'command', seq: 12, time: now, label: 'bash', text: 'ls' } as const],
  }
  const context = vi.fn<ContextReads['contextInsights']>(async (_sessionId, _signal, page) => {
    if (page?.stepsBefore === 10) return { ...latest, olderSteps: undefined, steps: [step(5, 1)] }
    if (page?.activityBefore === 12) return { ...latest, olderActivity: undefined,
      activity: [{ kind: 'file', seq: 5, time: now, label: 'edit', text: 'example.md', filePath: 'example.md',
        state: 'ok', addedLines: 2, removedLines: 1 },
      ],
    }
    return latest
  })
  const fileRead = vi.fn<NonNullable<ContextReads['fileText']>>().mockResolvedValue({
    text: 'a known file', absolutePath: '/workspace/example.md', eof: true, offset: 1, lines: 1, version: 'one',
  })
  const reads: ContextReads = { contextInsights: context, fileText: fileRead, balance: async () => [],
    contextOverview: async () => [], contextDetail: async () => ({ cut: 0, items: [] }),
  }
  const id = session('recorded', '/workspace').header.id
  const view = render(<SessionContext sessionId={id} revision={1} reads={reads} preferences={preferences} t={t} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Load earlier requests' }))
  expect(await screen.findByRole('button', { name: 'Turn 1 · Step 1 · Attempt 1' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Load earlier requests' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier events' }))
  const file = await screen.findByText('edit')
  const details = file.closest('details')
  if (details === null) throw new Error('Expected file evidence disclosure')
  details.open = true
  expect(within(details).getByText('+2 / −1 lines')).toBeTruthy()
  fireEvent.click(within(details).getByRole('button', { name: 'Preview file' }))
  expect(await screen.findByText('a known file')).toBeTruthy()
  expect(fileRead).toHaveBeenCalledWith(id, 'example.md', expect.any(AbortSignal))
  view.rerender(<SessionContext sessionId={id} revision={2} reads={reads} preferences={preferences} t={t} />)
  expect(context).toHaveBeenCalledTimes(3)
  fireEvent.click(screen.getByRole('button', { name: 'Refresh context' }))
  await waitFor(() => { expect(context).toHaveBeenCalledTimes(4) })
  expect(screen.queryByRole('button', { name: 'Turn 1 · Step 1 · Attempt 1' })).toBeNull()
})

it('keeps pinned pricing intact and resumes paging only after the updated snapshot loads', async () => {
  const usage = { input: 10, output: 1, total: 11, incomplete: 0, unpriced: 0, estimatedUsd: 0.3 }
  const step = {
    seq: 10, fromSeq: 9, throughSeq: 11, turn: 2, step: 1, attempt: 1, time: now, composition, usage,
  }
  const current: NativeContextSnapshot = {
    summary: { days: [], composition, missingUsage: 0, totals: usage },
    pending: false, olderSteps: 10, olderActivity: 8, steps: [step], activity: [],
  }
  const revisedUsage = { ...usage, estimatedUsd: 2.5 }
  const revised = { ...current, summary: { ...current.summary, totals: revisedUsage }, steps: [{ ...step, usage: revisedUsage }] }
  const earlierPage = { ...revised, olderSteps: undefined, steps: [
    { ...step, seq: 5, fromSeq: 4, throughSeq: 6, turn: 1, usage: revisedUsage },
  ] }
  const pendingEarlier = Promise.withResolvers<NativeContextSnapshot>()
  const pendingReprice = Promise.withResolvers<NativeContextSnapshot>()
  const context = vi.fn<ContextReads['contextInsights']>().mockResolvedValueOnce(current)
    .mockReturnValueOnce(pendingEarlier.promise).mockReturnValueOnce(pendingReprice.promise).mockResolvedValue(earlierPage)
  const reads: ContextReads = { contextInsights: context, contextDetail: async () => ({ cut: 0, items: [] }),
    contextOverview: async () => [], balance: async () => [],
  }
  const id = session('pinned-price', '/workspace').header.id
  const view = render(<SessionContext sessionId={id} revision={1} reads={reads} preferences={preferences} t={t} />)
  const earlierRequests = await screen.findByRole('button', { name: 'Load earlier requests' })
  const earlierEvents = screen.getByRole('button', { name: 'Load earlier events' })
  const selected = screen.getByRole('button', { name: 'Turn 2 · Step 1 · Attempt 1' })
  fireEvent.click(selected)
  fireEvent.click(earlierRequests)
  view.rerender(<SessionContext sessionId={id} revision={1} pricingRevision={1} reads={reads} preferences={preferences} t={t} />)

  expect(context.mock.calls[1]?.[1]?.aborted).toBe(true)
  await settle(pendingEarlier, 'result', earlierPage)
  expect(screen.queryByRole('button', { name: 'Turn 1 · Step 1 · Attempt 1' })).toBeNull()
  expect(selected.getAttribute('aria-pressed')).toBe('true')
  expect(earlierRequests).toHaveProperty('disabled', true)
  expect(earlierEvents).toHaveProperty('disabled', true)
  expect(screen.getByText('$0.30', { exact: true })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Refresh context' }))
  expect(context).toHaveBeenCalledTimes(3)
  expect(earlierRequests).toHaveProperty('disabled', true)
  fireEvent.click(earlierRequests)
  fireEvent.click(earlierEvents)
  expect(context).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('button', { name: 'Refresh context' })).toBeNull()

  await settle(pendingReprice, 'result', revised)
  expect(screen.getByText('$2.50', { exact: true })).toBeTruthy()
  expect(earlierRequests).toHaveProperty('disabled', false)
  fireEvent.click(earlierRequests)
  expect(await screen.findByRole('button', { name: 'Turn 1 · Step 1 · Attempt 1' })).toBeTruthy()
  expect(context).toHaveBeenCalledTimes(4)
})

it.each(['result', 'failure'] as const)('retains current evidence and cancels an older activity %s on refresh', async (outcome) => {
  const usage = { input: 10, output: 1, total: 15, cacheRead: 4, incomplete: 0, unpriced: 1, estimatedUsd: 0.001 }
  const earlier = Promise.withResolvers<NativeContextSnapshot>()
  const current: NativeContextSnapshot = {
    summary: { days: [], composition, missingUsage: 0, totals: usage, pressure: 17 }, pending: false, olderActivity: 9,
    steps: [
      { seq: 4, fromSeq: 3, throughSeq: 5, turn: 1, step: 1, attempt: 1, time: now, composition },
      { seq: 12, fromSeq: 9, throughSeq: 14, turn: 2, step: 1, attempt: 1, time: now, composition, usage, modelMs: 5 },
    ],
    activity: [
      { kind: 'command', label: 'outside range', seq: 2, time: now },
      { kind: 'command', label: 'scoped check', seq: 13, time: now, exitCode: 2, durationMs: 7, state: 'failed' },
    ],
  }
  const context = vi.fn<ContextReads['contextInsights']>().mockResolvedValueOnce(current)
    .mockRejectedValueOnce(new Error('Earlier activity is unavailable')).mockReturnValueOnce(earlier.promise).mockResolvedValue(current)
  const reads: ContextReads = { contextInsights: context,
    contextDetail: async () => ({ cut: 12, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  const id = session('scoped', '/workspace').header.id
  render(<SessionContext sessionId={id} reads={reads} revision={1} preferences={preferences} t={t} />)
  expect(await screen.findByText('17 tokens')).toBeTruthy()
  expect(screen.getByText('Cache hit rate')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Turns' }))
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  fireEvent.click(screen.getByRole('button', { name: 'Turn 2 · Step 1 · Attempt 1' }))
  expect(screen.getByText('Reported usage · 15 tokens')).toBeTruthy()
  expect(screen.getByText('Exit 2')).toBeTruthy()
  expect(screen.getByText('7 ms')).toBeTruthy()
  expect(screen.queryByText('outside range')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Current context' }))
  expect(screen.getByText('outside range')).toBeTruthy()
  const commands = screen.getByRole('heading', { name: 'Command executions' }).parentElement
  if (commands === null) throw new Error('Command activity card missing')
  fireEvent.change(within(commands).getByRole('textbox', { name: 'Filter content' }), { target: { value: 'scope' } })
  expect(within(commands).queryByText('outside range')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier events' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(within(commands).getByText('scoped check')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier events' }))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh context' }))
  await act(async () => {
    if (outcome === 'result') earlier.resolve(current)
    else earlier.reject(new Error('Detached'))
    await earlier.promise.catch(() => undefined)
  })
  expect(context.mock.calls[2]?.[1]?.aborted).toBe(true)
})

it.each(['success', 'failure'] as const)('ignores late reads after the Session or its detail is closed (%s)', async (outcome) => {
  const initial = Promise.withResolvers<NativeContextSnapshot>()
  const prompt = Promise.withResolvers<NativeContextDetail>()
  const file = Promise.withResolvers<Awaited<ReturnType<NonNullable<ContextReads['fileText']>>>>()
  const snapshot: NativeContextSnapshot = {
    summary: { days: [], composition, missingUsage: 0, pressure: 17 }, pending: false, steps: [], activity: [
      { kind: 'file', label: 'read', seq: 11, time: now, filePath: 'slow.md', text: 'slow.md', state: 'ok' },
    ],
  }
  const contextRead = vi.fn<ContextReads['contextInsights']>().mockReturnValueOnce(initial.promise).mockResolvedValue(snapshot)
  const detailRead = vi.fn<ContextReads['contextDetail']>().mockReturnValueOnce(prompt.promise)
  const fileRead = vi.fn<NonNullable<ContextReads['fileText']>>().mockReturnValueOnce(file.promise)
    .mockRejectedValueOnce(new Error('File not available'))
  const reads: ContextReads = { contextInsights: contextRead, fileText: fileRead, contextDetail: detailRead,
    contextOverview: async () => [], balance: async () => [],
  }
  const id = session('slow-inspection', '/workspace').header.id
  const view = render(<SessionContext sessionId={id} reads={reads} revision={1} preferences={preferences} t={t} />)
  view.rerender(<SessionContext sessionId={id} reads={reads} revision={2} preferences={preferences} t={t} />)
  expect(await screen.findByText('17 tokens')).toBeTruthy()
  expect(contextRead.mock.calls[0]?.[1]?.aborted).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Browse prompt' }))
  fireEvent.click(screen.getByRole('button', { name: 'Hide prompt' }))
  expect(detailRead.mock.calls[0]?.[2]?.aborted).toBe(true)
  const evidence = screen.getByText('read').closest('details')
  if (evidence === null) throw new Error('Expected workspace evidence disclosure')
  evidence.open = true
  const toggle = within(evidence).getByRole('button', { name: 'Preview file' })
  fireEvent.click(toggle)
  fireEvent.click(toggle)
  expect(fileRead.mock.calls[0]?.[2].aborted).toBe(true)
  await act(async () => {
    if (outcome === 'success') {
      initial.resolve({ ...snapshot, summary: { ...snapshot.summary, pressure: 200 } })
      prompt.resolve({ cut: 11, items: [{ entry: 0, category: 'user', tokens: 3, text: 'Late prompt detail' }] })
      file.resolve({ absolutePath: '/workspace/slow.md', version: 'test', text: 'Late file', lines: 1, eof: true, offset: 1 })
    } else {
      const failure = new Error('Detached')
      initial.reject(failure)
      prompt.reject(failure)
      file.reject(failure)
    }
    await Promise.allSettled([initial.promise, prompt.promise, file.promise])
  })
  expect(screen.getByText('17 tokens')).toBeTruthy()
  expect(screen.queryByText('Late prompt detail')).toBeNull()
  expect(screen.queryByText('Late file')).toBeNull()
  fireEvent.click(toggle)
  expect(await within(evidence).findByRole('alert')).toBeTruthy()
})

it('keeps Fleet sources and team-local tasks distinct across agents', async () => {
  const owner = session('parent', '/workspace')
  const child = (id: string, cwd: string): NativeSessionListItem => {
    const row = session(id, cwd)
    return { ...row, running: true, header: { ...row.header, origin: 'subagent', parentSession: owner.header.id } }
  }
  const first = child('child', '/workspace')
  const foreign = child('foreign', '/foreign-workspace')
  const liveSummary = { days: [], composition, missingUsage: 0, pressure: 25 }
  const context = vi.fn<ContextReads['contextInsights']>(async id => ({
    summary: liveSummary, pending: false, steps: [], activity: [
      { kind: 'message', seq: 1, time: now, label: `${id} finding`, participant: id, target: 'parent', text: `${id} content` },
      { kind: 'task', seq: 2, time: now + 1, ...(id === owner.header.id ? { teamId: id } : {}), taskId: 'task-1', label: `${id} task`,
        taskStatus: id === owner.header.id ? 'completed' : 'in_progress', dependencies: ['task-2'] },
      ...(id !== owner.header.id ? [] : [{ kind: 'task', seq: 3, time: 8_640_000_000_000_001,
        teamId: id, taskId: 'obsolete', label: 'obsolete task', taskStatus: 'deleted' } as const]),
    ],
  }))
  const reads: ContextReads = { contextInsights: context, contextDetail: async () => ({ cut: 0, items: [] }),
    contextOverview: async ids => ids.map(sessionId => ({ sessionId, summary: liveSummary })), balance: async () => [],
  }
  const open = vi.fn()
  render(<Fleet sessionId={first.header.id} sessions={[owner, first, foreign]} title={row => row.header.id}
    openSession={open} reads={reads} t={t} />)
  expect(await screen.findByText('Parent · parent')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'foreign' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  expect(await screen.findByRole('group', { name: 'parent' })).toBeTruthy()
  const lane = within(await screen.findByRole('group', { name: 'child' }))
  const parentLane = within(screen.getByRole('group', { name: 'parent' }))
  expect(parentLane.getByRole('button', { name: /Unavailable · Task · obsolete task/u })).toBeTruthy()
  const report = lane.getByRole('button', { name: /Message · child finding/u })
  fireEvent.click(report)
  expect(report.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getAllByText('child task').length).toBeGreaterThan(1)
  const tasks = screen.getByRole('heading', { name: 'Tasks' }).parentElement
  if (tasks === null) throw new Error('Task panel missing')
  expect(within(tasks).getByText('parent task')).toBeTruthy()
  expect(within(tasks).getByText('child task')).toBeTruthy()
  expect(within(tasks).queryByText('obsolete task')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Open session for child' }))
  expect(open).toHaveBeenCalledWith(first.header.id)
  expect(context.mock.calls.every(([id]) => id !== foreign.header.id)).toBe(true)
})

it('shows distinct same-name workflow members and retains the durable settlement despite out-of-order event timestamps', async () => {
  const owner = session('workflow-parent', '/workspace')
  const child = (id: string, createdAt: number): NativeSessionListItem => {
    const row = session(id, '/workspace')
    return { ...row, header: { ...row.header, origin: 'subagent', parentSession: owner.header.id, createdAt } }
  }
  const dispatch = { kind: 'task', seq: 3, time: now + 3, label: 'Validate report', target: 'child-b',
    workflow: { runId: 'review', member: 1, name: 'Review changes', phase: 'Verify', status: 'dispatched' },
  }
  const history = await fixtureWorkflowSnapshot([
    { kind: 'agent', seq: 2, time: now, label: 'Review changes', workflow: { runId: 'review', name: 'Review changes', status: 'started' } },
    dispatch,
    { ...dispatch, seq: 4, time: now + 2, workflow: { ...dispatch.workflow, status: 'completed' } },
    { ...dispatch, seq: 5, time: now + 5, label: 'Unfinished task', workflow: { runId: 'other', member: 1, status: 'interrupted' } },
  ])
  const sessions = [owner, child('child-b', now), child('child-a', now), child('child-c', now - 1)]
  const reads: ContextReads = {
    contextInsights: async () => history, contextDetail: async () => ({ cut: 0, items: [] }),
    contextOverview: vi.fn().mockResolvedValue([]), balance: async () => [],
  }
  const open = vi.fn()
  render(<Fleet sessionId={owner.header.id} sessions={sessions} title={row => row.header.id === owner.header.id ? 'Parent' : 'Worker'}
    openSession={open} reads={reads} t={t} />)
  const tasks = (await screen.findByRole('heading', { name: 'Tasks' })).parentElement
  if (tasks === null) throw new Error('Task panel missing')
  const task = within(tasks)
  expect(task.getByText('Validate report')).toBeTruthy()
  expect(task.getByText('Completed')).toBeTruthy()
  expect(task.getByText('Interrupted')).toBeTruthy()
  expect(task.getByText('Phase · Verify')).toBeTruthy()
  expect(task.getByText('Workflow · Review changes')).toBeTruthy()
  expect(task.queryByText('Dispatched')).toBeNull()
  expect(screen.getByRole('button', { name: /Task · Validate report · Dispatched/u })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Open session for Worker · #1' }))
  expect(open).toHaveBeenCalledWith(sessions[3]?.header.id)
  fireEvent.click(screen.getByRole('button', { name: 'Open session for Worker · #2' }))
  expect(open).toHaveBeenCalledWith(sessions[2]?.header.id)
  expect(reads.contextOverview).not.toHaveBeenCalled()
})

it('increments a busy Fleet lane without hiding previously settled evidence', async () => {
  const owner = session('quiet-parent', '/workspace')
  const aChild = session('busy-child', '/workspace')
  const child: NativeSessionListItem = { ...aChild,
    header: { ...aChild.header, origin: 'subagent', parentSession: owner.header.id }, running: true,
  }
  const remote = session('temporarily-unavailable', '/workspace')
  const unreachable: NativeSessionListItem = { ...remote,
    header: { ...remote.header, origin: 'subagent', parentSession: owner.header.id },
  }
  const deferred = Promise.withResolvers<NativeContextSnapshot>()
  const inaccessible = Promise.withResolvers<NativeContextSnapshot>()
  const piece = (text: string): NativeContextSnapshot => ({ summary: { days: [], composition, missingUsage: 0 },
    pending: false, steps: [], activity: [{ kind: 'message', seq: 1, time: now, label: text }],
  })
  const childReads = vi.fn<ContextReads['contextInsights']>().mockReturnValueOnce(deferred.promise)
    .mockReturnValueOnce(inaccessible.promise).mockResolvedValue(piece('Recovered child result'))
  const reads: ContextReads = {
    async contextInsights(id, signal, page) {
      if (id === owner.header.id) return piece('Quiet parent result')
      if (id === unreachable.header.id) throw new Error('History unavailable')
      return childReads(id, signal, page)
    },
    contextDetail: async () => ({ cut: 0, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  const fleet = (revision: number) => <Fleet sessionId={owner.header.id}
    sessions={[owner, { ...child, updatedAt: revision }, unreachable]} title={row => row.header.id}
    openSession={vi.fn()} reads={reads} t={t} />
  const view = render(fleet(now))
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  const quiet = within(await screen.findByRole('group', { name: 'quiet-parent' }))
  const quietMarker = () => quiet.getByRole('button', { name: /Quiet parent result/u })
  expect(quietMarker()).toBeTruthy()
  expect(screen.queryByRole('group', { name: unreachable.header.id })).toBeNull()
  view.rerender(fleet(now + 1))
  view.rerender(fleet(now + 2))
  expect(childReads).toHaveBeenCalledTimes(1)
  expect(quietMarker()).toBeTruthy()
  await act(async () => { deferred.resolve(piece('Previously read child result')); await deferred.promise })
  expect(childReads).toHaveBeenCalledTimes(2)
  const lane = within(await screen.findByRole('group', { name: 'busy-child' }))
  expect(lane.getByRole('button', { name: /Previously read child result/u })).toBeTruthy()
  await act(async () => { inaccessible.reject(new Error('Missing revision')); await inaccessible.promise.catch(() => undefined) })
  expect(lane.getByRole('button', { name: /Previously read child result/u })).toBeTruthy()
  view.rerender(fleet(now + 3))
  expect(await lane.findByRole('button', { name: /Recovered child result/u })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'busy-child' }))
  expect(screen.queryByRole('group', { name: 'quiet-parent' })).toBeNull()
})

it('does not revisit Session identities if an imported Fleet ancestry forms a cycle', async () => {
  const first = session('cycle-first', '/workspace')
  const second = session('cycle-second', '/workspace')
  const loop = [
    { ...first, header: { ...first.header, parentSession: second.header.id, origin: 'subagent' as const } },
    { ...second, header: { ...second.header, parentSession: first.header.id, origin: 'subagent' as const } },
  ]
  const read = vi.fn<ContextReads['contextInsights']>().mockResolvedValue({ summary: { days: [], composition, missingUsage: 0 },
    pending: false, steps: [], activity: [],
  })
  const reads: ContextReads = { contextInsights: read, contextDetail: async () => ({ cut: 0, items: [] }),
    contextOverview: async () => [], balance: async () => [],
  }
  render(<Fleet sessionId={first.header.id} sessions={loop} title={row => row.header.id} openSession={vi.fn()} reads={reads} t={t} />)
  expect(await screen.findByText('Parent · cycle-first')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: 'cycle-first' })).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: 'cycle-second' })).toHaveLength(1)
  await waitFor(() => { expect(read).toHaveBeenCalledTimes(1) })
})

it.each(['result', 'failure'] as const)('retains a Fleet member read through a switch from All agents (%s)', async (outcome) => {
  const owner = session('parent-live', '/workspace')
  const entry = session('child-detached', '/workspace')
  const child = { ...entry, header: { ...entry.header, origin: 'subagent' as const, parentSession: owner.header.id } }
  const request = Promise.withResolvers<NativeContextSnapshot>()
  const childRead = vi.fn<ContextReads['contextInsights']>().mockReturnValue(request.promise)
  const snapshot: NativeContextSnapshot = { summary: { days: [], composition, missingUsage: 0 }, steps: [], activity: [], pending: false }
  const reads: ContextReads = {
    contextInsights: async (id, signal) => id === owner.header.id ? snapshot : childRead(id, signal),
    contextDetail: async () => ({ cut: 0, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  const view = render(<Fleet sessionId={owner.header.id} sessions={[owner, child]} title={row => row.header.id}
    openSession={vi.fn()} reads={reads} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  await waitFor(() => { expect(childRead).toHaveBeenCalledTimes(1) })
  fireEvent.click(screen.getByRole('button', { name: owner.header.id }))
  expect(childRead.mock.calls[0]?.[1]?.aborted).toBe(false)
  await settle(request, outcome, { ...snapshot, activity: [{ kind: 'message', seq: 1, time: now, label: 'Late child result' }] })
  expect(screen.queryByText('Late child result')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  expect(screen.queryAllByText('Late child result').length).toBe(outcome === 'result' ? 2 : 0)
  expect(childRead).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(childRead.mock.calls[0]?.[1]?.aborted).toBe(true)
})

it.each(['result', 'failure'] as const)('preserves a paged Fleet while live entries arrive and cancels an obsolete page %s', async (outcome) => {
  const owner = session('archived-parent', '/workspace')
  const entry = session('new-fleet-child', '/workspace')
  const child = { ...entry, header: { ...entry.header, origin: 'subagent' as const, parentSession: owner.header.id } }
  const record = (seq: number, label: string) => ({ kind: 'message' as const, seq, time: now + seq, label })
  const snapshot: NativeContextSnapshot = { summary: { days: [], composition, missingUsage: 0 }, steps: [], pending: false,
    activity: [record(10, 'Pinned parent head')], olderActivity: 10,
  }
  const oldPage = { ...snapshot, activity: [record(5, 'Archived parent finding')], olderActivity: 5 }
  const wait = Promise.withResolvers<NativeContextSnapshot>()
  const older = vi.fn<ContextReads['contextInsights']>().mockRejectedValueOnce(new Error('Page unavailable'))
    .mockResolvedValueOnce(oldPage).mockReturnValueOnce(wait.promise)
  const childRead = vi.fn<ContextReads['contextInsights']>().mockRejectedValueOnce(new Error('Member unavailable')).mockResolvedValue({
    ...snapshot, activity: [record(11, 'Child recovered')],
  })
  const rootRead = vi.fn<ContextReads['contextInsights']>().mockResolvedValueOnce(snapshot)
    .mockResolvedValue({ ...snapshot, activity: [record(10, 'Pinned parent head'), record(12, 'Live parent finding')] })
  const reads: ContextReads = {
    contextInsights: async (id, signal, page) => page !== undefined ? older(id, signal, page)
      : id === owner.header.id ? rootRead(id, signal) : childRead(id, signal),
    contextDetail: async () => ({ cut: 0, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  const fleet = (sessions: readonly NativeSessionListItem[]) =>
    <Fleet sessionId={owner.header.id} sessions={sessions} title={row => row.header.id} openSession={vi.fn()} reads={reads} t={t} />
  const view = render(fleet([owner]))
  fireEvent.click(await screen.findByRole('button', { name: 'Load earlier events' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh context' }))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier events' }))
  await waitFor(() => { expect(screen.getAllByText('Archived parent finding')).toHaveLength(2) })
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  view.rerender(fleet([{ ...owner, updatedAt: now + 1 }, child]))
  await waitFor(() => { expect(screen.getAllByText('Live parent finding')).toHaveLength(2) })
  expect(screen.getAllByText('Archived parent finding')).toHaveLength(2)
  await waitFor(() => { expect(childRead).toHaveBeenCalledTimes(1) })
  fireEvent.click(screen.getByRole('button', { name: 'new-fleet-child' }))
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Retry' }))
  await waitFor(() => { expect(screen.getAllByText('Child recovered')).toHaveLength(2) })
  fireEvent.click(screen.getByRole('button', { name: 'archived-parent' }))
  expect(screen.queryByText('Live parent finding')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier events' }))
  await waitFor(() => { expect(older).toHaveBeenCalledTimes(3) })
  expect(older.mock.calls[2]?.[2]).toEqual({ activityBefore: 5 })
  fireEvent.click(screen.getByRole('button', { name: 'Refresh context' }))
  expect(older.mock.calls[2]?.[1]?.aborted).toBe(true)
  await settle(wait, outcome, { ...oldPage, activity: [record(2, 'Abandoned old result')] })
  expect(screen.queryByText('Abandoned old result')).toBeNull()
  expect(screen.queryByText('Archived parent finding')).toBeNull()
  expect(screen.getAllByText('Live parent finding')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  expect(childRead).toHaveBeenCalledTimes(2)
})

it('shows an empty Fleet for a Session absent from the roster', () => {
  const read = vi.fn<ContextReads['contextInsights']>()
  const reads: ContextReads = { contextInsights: read, contextDetail: async () => ({ cut: 0, items: [] }),
    contextOverview: async () => [], balance: async () => [],
  }
  render(<Fleet sessionId={SessionId('missing')} sessions={[]} title={row => row.header.id} openSession={vi.fn()} t={t} reads={reads} />)
  expect(screen.getByText('No matching entries.')).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
})

it('serializes Fleet reads and skips a queued member removed before its request starts', async () => {
  const owner = session('queued-parent', '/workspace')
  const child = (id: string): NativeSessionListItem => {
    const row = session(id, '/workspace')
    return { ...row, header: { ...row.header, origin: 'subagent', parentSession: owner.header.id } }
  }
  const removed = child('queued-removed')
  const retained = child('queued-retained')
  const gate = Promise.withResolvers<NativeContextSnapshot>()
  const ready: NativeContextSnapshot = { summary: { days: [], composition, missingUsage: 0 }, steps: [], pending: false,
    activity: [{ kind: 'message', seq: 1, time: now, label: 'Latest queued revision' }],
  }
  const memberRead = vi.fn<ContextReads['contextInsights']>().mockReturnValueOnce(gate.promise).mockResolvedValue(ready)
  const readers: ContextReads = { contextInsights: memberRead, contextDetail: async () => ({ cut: 0, items: [] }),
    contextOverview: async () => [], balance: async () => [],
  }
  const fleet = (sessions: readonly NativeSessionListItem[]) => <Fleet sessionId={owner.header.id} sessions={sessions}
    title={row => row.header.id} openSession={vi.fn()} t={t} reads={readers} />
  const view = render(fleet([owner, removed, retained]))
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  await waitFor(() => { expect(memberRead).toHaveBeenCalledTimes(1) })
  view.rerender(fleet([owner, { ...retained, updatedAt: now + 1 }]))
  view.rerender(fleet([owner, { ...retained, updatedAt: now + 2 }]))
  await settle(gate, 'failure', ready)
  await waitFor(() => { expect(screen.getAllByText('Latest queued revision')).toHaveLength(2) })
  expect(memberRead.mock.calls.map(([id]) => id)).toEqual([owner.header.id, retained.header.id])
  expect(screen.queryByRole('button', { name: 'queued-removed' })).toBeNull()
})

it('leaves last known Fleet evidence visible and retries failed agents without rereading a quiet sibling', async () => {
  const owner = session('quiet-owner', '/workspace')
  const child = (id: string): NativeSessionListItem => {
    const row = session(id, '/workspace')
    return { ...row, header: { ...row.header, origin: 'subagent', parentSession: owner.header.id } }
  }
  const missing = child('unreadable-initial')
  const stale = child('unreadable-refresh')
  const piece = (label: string): NativeContextSnapshot => ({ summary: { days: [], composition, missingUsage: 0 }, steps: [], pending: false,
    activity: [{ kind: 'message', seq: 1, time: now, label }],
  })
  const recovery = Promise.withResolvers<NativeContextSnapshot>()
  const rootRead = vi.fn<ContextReads['contextInsights']>().mockResolvedValue(piece('Quiet parent finding'))
  const missingRead = vi.fn<ContextReads['contextInsights']>().mockRejectedValueOnce(new Error('Initial history unavailable'))
    .mockReturnValueOnce(recovery.promise)
  const staleRead = vi.fn<ContextReads['contextInsights']>().mockResolvedValueOnce(piece('Last known finding'))
    .mockRejectedValueOnce(new Error('Latest history unavailable')).mockResolvedValueOnce(piece('Updated finding'))
  const reads: ContextReads = { contextInsights: (id, signal) => id === owner.header.id ? rootRead(id, signal)
    : id === missing.header.id ? missingRead(id, signal) : staleRead(id, signal),
  contextDetail: async () => ({ cut: 0, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  const fleet = (revision: number) => <Fleet sessionId={owner.header.id} sessions={[owner, missing, { ...stale, updatedAt: revision }]}
    title={row => row.header.id} openSession={vi.fn()} t={t} reads={reads} />
  const view = render(fleet(now))
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  await waitFor(() => { expect(screen.getAllByText('Last known finding')).toHaveLength(2) })
  expect(screen.getByRole('alert').textContent).toContain('Some agents’ latest activity is unavailable.')
  view.rerender(fleet(now + 1))
  await waitFor(() => { expect(screen.getAllByText('Latest activity unavailable')).toHaveLength(2) })
  expect(screen.getAllByText('Last known finding')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: stale.header.id }))
  expect(screen.getByRole('alert').textContent).toContain('Some agents’ latest activity is unavailable.')
  fireEvent.click(screen.getByRole('button', { name: 'All agents' }))
  const retry = within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })
  act(() => { fireEvent.click(retry); fireEvent.click(retry) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('Loading context')
  expect(screen.getAllByText('Quiet parent finding')).toHaveLength(2)
  await settle(recovery, 'result', piece('Recovered initial finding'))
  await waitFor(() => { expect(screen.getAllByText('Updated finding')).toHaveLength(2) })
  expect(screen.getAllByText('Recovered initial finding')).toHaveLength(2)
  expect(screen.queryByText('Last known finding')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(rootRead).toHaveBeenCalledTimes(1)
  expect(missingRead).toHaveBeenCalledTimes(2)
  expect(staleRead).toHaveBeenCalledTimes(3)
})

it('aborts a settled-late Fleet request when its whole panel is closed', async () => {
  const owner = session('closing-fleet', '/workspace')
  const pending = Promise.withResolvers<NativeContextSnapshot>()
  const read = vi.fn<ContextReads['contextInsights']>().mockReturnValue(pending.promise)
  const reads: ContextReads = { contextInsights: read, contextDetail: async () => ({ cut: 0, items: [] }),
    contextOverview: async () => [], balance: async () => [],
  }
  const view = render(<Fleet sessionId={owner.header.id} sessions={[owner]} title={row => row.header.id}
    openSession={vi.fn()} reads={reads} t={t} />)
  await waitFor(() => { expect(read).toHaveBeenCalledTimes(1) })
  view.unmount()
  expect(read.mock.calls[0]?.[1]?.aborted).toBe(true)
  await settle(pending, 'result', { summary: { days: [], composition, missingUsage: 0 }, steps: [], activity: [], pending: false })
})

it('polls Fleet quota and keeps the last counters when a later read fails', async () => {
  const originalTimeout = window.setTimeout.bind(window)
  let refreshed = false
  vi.spyOn(window, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (ms === 4000 && !refreshed) {
      refreshed = true
      const callback = fn as (...parameters: unknown[]) => void
      queueMicrotask(() => { if (typeof fn === 'function') callback(...args) })
      return 1
    }
    return originalTimeout(fn, ms, ...args)
  }) as typeof window.setTimeout)
  const owner = session('parent', '/workspace')
  const reads: ContextReads = {
    contextInsights: async () => ({
      summary: { days: [], composition, missingUsage: 0, pressure: 1 }, pending: false, steps: [], activity: [],
    }),
    contextDetail: async () => ({ cut: 0, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  const state = { defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 1, archived: [] as string[] }
  const read = vi.fn()
    .mockResolvedValueOnce(state)
    .mockRejectedValueOnce(new Error('offline'))
  const update = vi.fn(async () => ({ ...state, active: 2 }))
  render(<Fleet sessionId={owner.header.id} sessions={[owner]} title={row => row.header.id} openSession={() => {}}
    reads={reads} fleetSettings={{ read, update: update as never }} t={t} />)
  expect(await screen.findByText('1 / 4 subagents')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Fleet settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
  await waitFor(() => { expect(update).toHaveBeenCalled() })
  expect(screen.getAllByText('2 / 4 subagents').length).toBeGreaterThan(0)
  await waitFor(() => { expect(read.mock.calls.length).toBeGreaterThan(1) })
  vi.restoreAllMocks()
})

it('shows an inactive archived worker, a lead objective, and a wide branch', async () => {
  const owner = session('lead-agent', '/workspace')
  const child = (id: string, completed = true): NativeSessionListItem => {
    const row = session(id, '/workspace')
    return { ...row, completed, running: false, header: { ...row.header, origin: 'subagent', parentSession: owner.header.id } }
  }
  const idle = child('idle-worker', false)
  const sessions = [owner, child('worker-a'), child('worker-b'), child('worker-c'), idle]
  const snapshot = (purpose?: string): NativeContextSnapshot => ({
    summary: { days: [], composition, missingUsage: 0 }, pending: false, steps: [], activity: [], purpose,
  })
  const reads: ContextReads = {
    contextInsights: async id => snapshot(id === owner.header.id ? 'Ship the fix' : undefined),
    contextDetail: async () => ({ cut: 0, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  const state = { defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 1, archived: [idle.header.id] }
  const view = render(<Fleet sessionId={owner.header.id} sessions={sessions} title={row => row.header.id}
    openSession={() => {}} reads={reads} fleetSettings={{ read: async () => state, update: async () => state }} t={t} />)
  expect(await screen.findByText('Ship the fix')).toBeTruthy()
  expect(screen.getByText('Objective')).toBeTruthy()
  expect(screen.getByText('Inactive')).toBeTruthy()
  expect(screen.getByText('Archived')).toBeTruthy()
  expect(view.container.querySelector('[data-parallel]')).toBeNull()
})

it('includes another member message addressed to the focused agent', async () => {
  const owner = session('focus-lead', '/workspace')
  const entry = session('focus-worker', '/workspace')
  const child = { ...entry, header: { ...entry.header, origin: 'subagent' as const, parentSession: owner.header.id } }
  const snapshot = (label: string, sender?: SessionId): NativeContextSnapshot => ({
    summary: { days: [], composition, missingUsage: 0 }, pending: false, steps: [],
    activity: [{ kind: 'message', seq: 1, time: now, label, text: label, senderSessionId: sender }],
  })
  const reads: ContextReads = {
    contextInsights: async id => id === child.header.id
      ? snapshot('agent-message', owner.header.id) : snapshot('lead note'),
    contextDetail: async () => ({ cut: 0, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  render(<Fleet sessionId={owner.header.id} sessions={[owner, child]} title={row => row.header.id}
    openSession={() => {}} reads={reads} t={t} />)
  expect((await screen.findAllByText('agent-message')).length).toBeGreaterThan(0)
})

it('shows Fleet settings while quota is unread and ignores a read that settles after close', async () => {
  const originalTimeout = window.setTimeout.bind(window)
  vi.spyOn(window, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (ms === 4000) return 1
    return originalTimeout(fn, ms, ...args)
  }) as typeof window.setTimeout)
  const owner = session('quota-lead', '/workspace')
  const reads: ContextReads = {
    contextInsights: async () => ({ summary: { days: [], composition, missingUsage: 0 }, pending: false, steps: [], activity: [] }),
    contextDetail: async () => ({ cut: 0, items: [] }), contextOverview: async () => [], balance: async () => [],
  }
  const loading = Promise.withResolvers<never>()
  const lateOk = Promise.withResolvers<never>()
  const lateFail = Promise.withResolvers<never>()
  const read = vi.fn().mockReturnValueOnce(loading.promise).mockReturnValueOnce(lateOk.promise).mockReturnValueOnce(lateFail.promise)
  const fleet = () => <Fleet sessionId={owner.header.id} sessions={[owner]} title={row => row.header.id}
    openSession={() => {}} reads={reads} fleetSettings={{ read, update: vi.fn() }} t={t} />
  const open = render(fleet())
  fireEvent.click(screen.getByRole('button', { name: 'Fleet settings' }))
  expect(screen.getAllByText('Loading context…').length).toBeGreaterThan(0)
  loading.reject(new Error('quota unread'))
  await loading.promise.catch(() => undefined)
  expect(await screen.findByText('Fleet settings are unavailable.')).toBeTruthy()
  open.unmount()
  const closed = render(fleet())
  await Promise.resolve()
  closed.unmount()
  lateOk.resolve(undefined as never)
  await lateOk.promise
  const failed = render(fleet())
  await Promise.resolve()
  failed.unmount()
  lateFail.reject(new Error('quota closed'))
  await lateFail.promise.catch(() => undefined)
})
