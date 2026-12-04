/** Native Context Insights presentations backed by authorized Session read models. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  NativeAccountWallet, NativeSessionClient, NativeSessionListItem, NativeWorkspaceFilesClient,
} from '@redspark/rsh-client-native-session/native'
import type {
  NativeContextActivity, NativeContextCategory, NativeContextDetail, NativeContextSnapshot, NativeContextStep, NativeContextSummary,
} from '@redspark/rsh-client-native-session/list-types'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import type { SessionId } from '@redspark/rsh-session/types'
import { Button, Pill, WorkspaceCodePreview } from '@redspark/rsh-client-ui-primitives'
import type { ContextKey } from './locales.ts'
import type { ContextPreferences } from './preferences.ts'
import { CompositionChart, DailyTrend, PromptBands, RequestChart } from './charts.tsx'
import { dailySeries, useOverview } from './overview.ts'
import css from './views.module.css'

/** Locale binding for Context Insights. */
export type TranslateContext = TranslateNS<'nativeContextInsight'>

/** Authorized reads used by the Session and Fleet inspectors. */
export type ContextReads = Pick<NativeSessionClient, 'contextInsights' | 'contextDetail' | 'contextOverview'> & {
  readonly fileText?: (id: SessionId, path: string, signal: AbortSignal) => ReturnType<NativeWorkspaceFilesClient['read']>
  readonly balance: (source: 'account' | 'api', signal: AbortSignal) => Promise<readonly NativeAccountWallet[]>
}

type ActivitySource = { readonly id: SessionId; readonly title: string }
type ActivityEntry = NativeContextActivity & { source?: ActivitySource }
type FleetEntry = NativeContextActivity & { source: ActivitySource }
type Day = NativeContextSummary['days'][number]
type Load<T> = { readonly status: 'loading' | 'failed' } | { readonly status: 'ready'; readonly data: T }
const dayMs = 86_400_000
const ranges = { today: 1, week: 7, month: 30 } as const

function useContext(sessionId: SessionId, read: ContextReads['contextInsights'], revision: number, live = true) {
  const [load, setLoad] = useState<Load<NativeContextSnapshot>>({ status: 'loading' })
  const [request, setRequest] = useState(0)
  useEffect(() => {
    if (!live) return undefined
    const controller = new AbortController()
    void read(sessionId, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setLoad({ status: 'ready', data }) },
      () => { if (!controller.signal.aborted) setLoad({ status: 'failed' }) },
    )
    return () => { controller.abort() }
  }, [sessionId, read, request, revision, live])
  return { load, retry: () => { setLoad({ status: 'loading' }); setRequest(value => value + 1) } }
}

function ReadStatus({ status, retry, t }: { status: 'loading' | 'failed'; retry: () => void; t: TranslateContext }) {
  return <p role={status === 'failed' ? 'alert' : 'status'} className={css.muted}>
    {t(status)} {status === 'failed' ? <Button size="sm" onClick={retry}>{t('retry')}</Button> : null}
  </p>
}

function ChoiceSelect<T extends ContextKey>({ label, options, value, change, t }: {
  label: string
  options: readonly T[]
  value: T
  change: (value: T) => void
  t: TranslateContext
}) {
  return <select aria-label={label} value={value} onChange={(event) => {
    const choice = options[event.currentTarget.selectedIndex]
    if (choice !== undefined) change(choice)
  }}>
    {options.map(option => <option key={option} value={option}>{t(option)}</option>)}
  </select>
}

function format(value: number): string {
  return new Intl.NumberFormat().format(value)
}


function count(days: readonly Day[], field: 'turns' | 'steps' | 'tools' | 'missingUsage'): number {
  return days.reduce((total, row) => total + row[field], 0)
}

function tokens(days: readonly Day[]): number {
  return days.reduce((total, row) => total + (row.usage?.total ?? 0), 0)
}


function dollars(value: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(value)
}

function Usage({ summary, t }: { summary: NativeContextSummary; t: TranslateContext }) {
  const sample = summary.totals
  const prompt = sample === undefined ? 0 : sample.total - sample.output
  const hit = sample?.cacheRead === undefined || prompt === 0 ? undefined
    : new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(sample.cacheRead / prompt)
  return <div className={css.grid}>
    <section className={css.card}>
      <h3>{t('pressure')}</h3>
      {summary.pressure === undefined ? <p className={css.muted}>{t('noPressure')}</p> : <>
        <p className={css.value}>{summary.capacity === undefined
          ? t('tokens', { count: format(summary.pressure) })
          : t('occupancy', { used: format(summary.pressure), capacity: format(summary.capacity) })}</p>
        {summary.capacity === undefined ? null
          : <progress aria-label={t('pressure')} value={summary.pressure} max={summary.capacity} />}
      </>}
    </section>
    <section className={css.card}>
      <h3>{t('measured')}</h3>
      <p className={css.value}>{sample === undefined ? t('unavailable') : t('tokens', { count: format(sample.total) })}</p>
      {sample === undefined ? null : <dl className={css.stats}>
        <div><dt>{t('prompt')}</dt><dd>{format(prompt)}</dd></div>
        <div><dt>{t('output')}</dt><dd>{format(sample.output)}</dd></div>
        {sample.cacheRead === undefined ? null : <div><dt>{t('cache')}</dt><dd>{format(sample.cacheRead)}</dd></div>}
        {hit === undefined ? null : <div><dt>{t('cacheRate')}</dt><dd>{hit}</dd></div>}
      </dl>}
      {summary.missingUsage === 0 && (sample?.incomplete ?? 0) === 0 ? null : <p className={css.muted}>{t('partialUsage')}</p>}
    </section>
    <section className={css.card}>
      <h3>{t('cost')}</h3>
      <p className={css.value}>{sample?.estimatedUsd === undefined ? t('unavailable') : dollars(sample.estimatedUsd)}</p>
      {sample?.estimatedUsd === undefined ? null : <p className={css.muted}>{t('listPrice')}</p>}
      {sample === undefined || sample.unpriced === 0 ? null : <p className={css.muted}>{t('partialCost')}</p>}
    </section>
  </div>
}

function Activity({ title, records, timeline = false, preview, t }: {
  title: string
  records: readonly ActivityEntry[]
  timeline?: boolean
  preview?: ((path: string, signal: AbortSignal) => ReturnType<NativeWorkspaceFilesClient['read']>) | undefined
  t: TranslateContext
}) {
  const [query, setQuery] = useState('')
  const matching = records.filter(row => `${row.label} ${row.text ?? ''}`.toLowerCase().includes(query.toLowerCase()))
  return <section className={css.card}>
    <h3>{title}</h3>
    {records.length === 0 ? <p className={css.muted}>{t('noItems')}</p> : <>
      <input aria-label={t('filter')} placeholder={t('filter')} value={query} onChange={(event) => { setQuery(event.target.value) }} />
      <ul className={timeline ? css.collaborationTimeline : css.records}>
        {[...matching].reverse().map(record => <li key={`${record.source?.id ?? ''}:${record.seq}`}>
          <details>
            <summary>
              {timeline ? <time>{new Date(record.time).toLocaleTimeString(undefined, { timeStyle: 'short' })}</time> : null}
              {t(`kind.${record.kind}`)} <span>{record.label}</span>
              {record.source === undefined ? null : <span>{record.source.title}</span>}
              {record.state === undefined ? null : <span>{t(`state.${record.state}`)}</span>}
              {record.exitCode === undefined ? null : <span>{t('exit', { code: record.exitCode })}</span>}
              {record.addedLines === undefined || record.removedLines === undefined ? null
                : <span>{t('changedLines', { added: record.addedLines, removed: record.removedLines })}</span>}
              {record.durationMs === undefined ? null : <span>{t('duration', { value: format(record.durationMs) })}</span>}
            </summary>
            <time>{new Date(record.time).toLocaleString()}</time>
            {record.participant === undefined ? null : <p>{t('sender', { name: record.participant })}</p>}
            {record.target === undefined ? null : <p>{t('recipient', { name: record.target })}</p>}
            {record.taskStatus === undefined ? null : <p>{t(`task.${record.taskStatus}`)}</p>}
            {record.dependencies === undefined || record.dependencies.length === 0 ? null
              : <p>{t('blockedBy', { tasks: record.dependencies.join(', ') })}</p>}
            {record.text === undefined ? null : <pre>{record.text}</pre>}
            {record.filePath === undefined || record.state !== 'ok' || preview === undefined ? null
              : <FilePreview path={record.filePath} read={preview} t={t} />}
          </details>
        </li>)}
      </ul>
    </>}
  </section>
}

function FilePreview({ path, read, t }: {
  path: string
  read: (path: string, signal: AbortSignal) => ReturnType<NativeWorkspaceFilesClient['read']>
  t: TranslateContext
}) {
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<Load<Awaited<ReturnType<NativeWorkspaceFilesClient['read']>>>>({ status: 'loading' })
  useEffect(() => {
    if (!open) return undefined
    const controller = new AbortController()
    void read(path, controller.signal).then((data) => {
      if (!controller.signal.aborted) setFile({ status: 'ready', data })
    }, () => {
      if (!controller.signal.aborted) setFile({ status: 'failed' })
    })
    return () => { controller.abort() }
  }, [open, path, read])
  return <div>
    <Button size="sm" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>{t('filePreview')}</Button>
    {!open ? null : file.status === 'ready' ? <WorkspaceCodePreview path={path} text={file.data.text}
      eof={file.data.eof} wrap copyLabel={t('fileCopy')} copiedLabel={t('fileCopied')} />
      : <p role={file.status === 'failed' ? 'alert' : 'status'}>{t(file.status)}</p>}
  </div>
}

function PromptItem({ item, sessionId, cut, read, seq, selected, t }: {
  item: NativeContextDetail['items'][number]
  sessionId: SessionId
  cut: number
  read: ContextReads['contextDetail']
  seq: number | undefined
  selected: boolean
  t: TranslateContext
}) {
  const [extra, setExtra] = useState('')
  const [next, setNext] = useState(item.nextOffset)
  const [requested, setRequested] = useState<{ offset: number }>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (requested === undefined) return undefined
    const controller = new AbortController()
    void read(sessionId, { seq, cut, entry: item.entry, offset: requested.offset }, controller.signal).then((page) => {
      if (controller.signal.aborted) return
      const following = page.items[0]
      if (following !== undefined) {
        setExtra(value => value + following.text)
        setNext(following.nextOffset)
      }
      setRequested(undefined)
    }, () => {
      if (controller.signal.aborted) return
      setFailed(true)
      setRequested(undefined)
    })
    return () => { controller.abort() }
  }, [cut, item.entry, read, requested, seq, sessionId])
  return <li><details open={selected || undefined}>
    <summary>{t(`category.${item.category}`)} <span>{item.name}</span> <span>{t('tokens', { count: format(item.tokens) })}</span></summary>
    <pre>{item.text + extra}</pre>
    {failed ? <p role="alert">{t('failed')}</p> : null}
    {next === undefined ? null : <Button size="sm" disabled={requested !== undefined} onClick={() => {
      setFailed(false); setRequested({ offset: next })
    }}>{t('preview')}</Button>}
  </details></li>
}

function PromptBrowser({ sessionId, seq, read, t }: {
  sessionId: SessionId
  seq?: number | undefined
  read: ContextReads['contextDetail']
  t: TranslateContext
}) {
  type Page = { cursor?: number; cut?: number }
  const [current, setCurrent] = useState<NativeContextDetail>()
  const [request, setRequest] = useState<Page | undefined>({})
  const [failed, setFailed] = useState<Page>()
  const [query, setQuery] = useState('')
  const [ordered, setOrdered] = useState(false)
  const [selected, setSelected] = useState<number>()
  useEffect(() => {
    if (request === undefined) return undefined
    const controller = new AbortController()
    void read(sessionId, { seq, ...request }, controller.signal).then((page) => {
      if (controller.signal.aborted) return
      setCurrent(previous => ({ ...page, items: previous === undefined ? page.items : [...previous.items, ...page.items] }))
      setRequest(undefined)
    }, () => {
      if (controller.signal.aborted) return
      setFailed(request)
      setRequest(undefined)
    })
    return () => { controller.abort() }
  }, [sessionId, seq, read, request])
  const retry = (): void => {
    setRequest(failed)
    setFailed(undefined)
  }
  if (current === undefined) return <ReadStatus status={failed === undefined ? 'loading' : 'failed'} retry={retry} t={t} />
  const needle = query.toLowerCase()
  const nextCursor = current.cursor
  const matching = current.items.filter(item =>
    `${item.name ?? ''} ${item.text} ${t(`category.${item.category}`)}`.toLowerCase().includes(needle))
  return <section className={css.card}>
    <h3>{t('detail')}</h3>
    <div className={css.controls}>
      <Pill active={ordered} aria-pressed={ordered} onClick={() => { setOrdered(value => !value) }}>{t('ordered')}</Pill>
    </div>
    {ordered ? <PromptBands items={matching} selected={selected} select={setSelected} t={t} /> : null}
    <input aria-label={t('filter')} placeholder={t('filter')} value={query} onChange={(event) => { setQuery(event.target.value) }} />
    {matching.length === 0 ? <p className={css.muted}>{t('noItems')}</p> : <ol className={css.records}>
      {matching.map(item => <PromptItem key={item.entry} item={item} sessionId={sessionId}
        cut={current.cut} read={read} seq={seq} selected={selected === item.entry} t={t} />)}
    </ol>}
    {failed === undefined ? null : <ReadStatus status="failed" retry={retry} t={t} />}
    {nextCursor === undefined ? null : <Button size="sm" disabled={request !== undefined || failed !== undefined} onClick={() => {
      setRequest(active => active ?? { cursor: nextCursor, cut: current.cut })
    }}>{t('more')}</Button>}
  </section>
}

function Timeline({ rows, events, selected, select, preferences, t }: {
  events: readonly NativeContextActivity[]
  rows: readonly NativeContextStep[]
  selected: number | undefined
  select: (seq: number | undefined) => void
  preferences: ContextPreferences
  t: TranslateContext
}) {
  const [granularity, setGranularity] = useState(preferences.granularity)
  const [mode, setMode] = useState(preferences.mode)
  const visible = granularity === 'steps' ? rows : [...new Map(rows.map(row => [row.turn, row])).values()]
  return <section className={css.card}>
    <h3>{t('timeline')}</h3>
    <div className={css.controls}>
      {(['steps', 'turns'] as const).map(key => <Pill key={key} active={granularity === key}
        aria-pressed={granularity === key} onClick={() => { setGranularity(key) }}>{t(key)}</Pill>)}
      {(['total', 'delta'] as const).map(key => <Pill key={key} active={mode === key}
        aria-pressed={mode === key} onClick={() => { setMode(key) }}>{t(key)}</Pill>)}
      <Pill active={selected === undefined} aria-pressed={selected === undefined}
        onClick={() => { select(undefined) }}>{t('current')}</Pill>
    </div>
    {visible.length === 0 ? <p className={css.muted}>{t('noAttempts')}</p>
      : <RequestChart rows={visible} events={events} firstEvent={rows[0]?.fromSeq}
        selected={selected} delta={mode === 'delta'} select={select} t={t} />}
  </section>
}

type OlderRequest = { kind: 'steps' | 'activity'; before: number }

function useOlderContext(sessionId: SessionId, read: ContextReads['contextInsights']) {
  const [request, setRequest] = useState<OlderRequest>()
  const [steps, setSteps] = useState<readonly NativeContextStep[]>([])
  const [activity, setActivity] = useState<readonly NativeContextActivity[]>([])
  const [beforeSteps, setBeforeSteps] = useState<number | null>()
  const [beforeActivity, setBeforeActivity] = useState<number | null>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (request === undefined) return undefined
    const controller = new AbortController()
    const page = request.kind === 'steps' ? { stepsBefore: request.before } : { activityBefore: request.before }
    void read(sessionId, controller.signal, page).then((snapshot) => {
      if (controller.signal.aborted) return
      if (request.kind === 'steps') {
        setSteps(current => [...snapshot.steps, ...current])
        setBeforeSteps(snapshot.olderSteps ?? null)
      } else {
        setActivity(current => [...snapshot.activity, ...current])
        setBeforeActivity(snapshot.olderActivity ?? null)
      }
      setRequest(undefined)
    }, () => {
      if (!controller.signal.aborted) {
        setError(true)
        setRequest(undefined)
      }
    })
    return () => { controller.abort() }
  }, [read, request, sessionId])
  return {
    steps, activity, beforeSteps, beforeActivity, error, loading: request !== undefined,
    load: (value: OlderRequest) => { setError(false); setRequest(value) },
    reset: () => {
      setRequest(undefined)
      setSteps([])
      setActivity([])
      setBeforeSteps(undefined)
      setBeforeActivity(undefined)
      setError(false)
    },
  }
}

/**
 * Display one Session's context, selected timeline step, and lazily opened request browser.
 * @param props - selected identity, authorized reads and view preferences.
 * @returns context view.
 */
export function SessionContext({ sessionId, reads, revision, preferences, compact = false, t }: {
  sessionId: SessionId
  reads: ContextReads
  revision: number
  preferences: ContextPreferences
  compact?: boolean
  t: TranslateContext
}) {
  const [pinned, setPinned] = useState<NativeContextSnapshot>()
  const { load, retry } = useContext(sessionId, reads.contextInsights, revision, pinned === undefined)
  const older = useOlderContext(sessionId, reads.contextInsights)
  const preview = useMemo(() => {
    const read = reads.fileText
    return read === undefined ? undefined : (path: string, signal: AbortSignal) => read(sessionId, path, signal)
  }, [reads.fileText, sessionId])
  const [selected, setSelected] = useState<number>()
  const [browser, setBrowser] = useState(false)
  if (load.status !== 'ready') return <ReadStatus status={load.status} retry={retry} t={t} />
  const snapshot = pinned ?? load.data
  const loadEarlier = (request: OlderRequest): void => {
    if (pinned === undefined) setPinned(snapshot)
    older.load(request)
  }
  const steps = [...new Map([...older.steps, ...snapshot.steps].map(row => [row.seq, row])).values()]
  const activity = [...new Map([...older.activity, ...snapshot.activity].map(row => [row.seq, row])).values()]
  const step = steps.find(row => row.seq === selected)
  const scoped = step === undefined ? activity : activity.filter(row => row.seq >= step.fromSeq && row.seq <= step.throughSeq)
  const stepsBefore = older.beforeSteps === undefined ? snapshot.olderSteps : older.beforeSteps
  const activityBefore = older.beforeActivity === undefined ? snapshot.olderActivity : older.beforeActivity
  return <div className={css.page}>
    {pinned === undefined ? null : <Button size="sm" onClick={() => {
      older.reset()
      setPinned(undefined)
      setSelected(undefined)
      setBrowser(false)
    }}>{t('refreshContext')}</Button>}
    <Usage summary={snapshot.summary} t={t} />
    <CompositionChart composition={step?.composition ?? snapshot.summary.composition} t={t} />
    <Timeline rows={steps} events={activity} selected={step?.seq} select={(seq) => {
      setSelected(seq)
      setBrowser(seq !== undefined)
    }} preferences={preferences} t={t} />
    {stepsBefore === undefined || stepsBefore === null ? null : <Button size="sm" disabled={older.loading}
      onClick={() => { loadEarlier({ kind: 'steps', before: stepsBefore }) }}>{t('olderSteps')}</Button>}
    {older.error ? <p role="alert">{t('failed')}</p> : null}
    {step === undefined ? null : <section className={css.card}>
      <h3>{t('request')}</h3>
      <p>{[step.provider, step.model].filter(value => value !== undefined).join(' / ')}</p>
      {step.usage === undefined ? null : <p>{t('measured')} · {t('tokens', { count: format(step.usage.total) })}</p>}
      {step.usage?.estimatedUsd === undefined ? null : <p>{t('cost')} · {dollars(step.usage.estimatedUsd)}</p>}
      <dl className={css.stats}>
        {([['modelTime', step.modelMs], ['toolTime', step.toolMs], ['elapsed', step.durationMs]] as const)
          .map(([key, value]) => value === undefined ? null : <div key={key}>
            <dt>{t(key)}</dt><dd>{t('duration', { value: format(value) })}</dd>
          </div>)}
      </dl>
    </section>}
    <Button aria-expanded={browser} size="sm" onClick={() => { setBrowser(open => !open) }}>
      {t(browser ? 'hideDetail' : 'openDetail')}
    </Button>
    {browser ? <PromptBrowser key={step?.seq ?? 'current'} sessionId={sessionId} seq={step?.seq} read={reads.contextDetail} t={t} /> : null}
    {compact ? null : <>
      <Activity title={t('activity')} records={scoped.filter(row => row.kind !== 'file' && row.kind !== 'command')} t={t} />
      <Activity title={t('files')} records={scoped.filter(row => row.kind === 'file')} preview={preview} t={t} />
      <Activity title={t('commands')} records={scoped.filter(row => row.kind === 'command')} t={t} />
      {activityBefore === undefined || activityBefore === null ? null : <Button size="sm" disabled={older.loading}
        onClick={() => { loadEarlier({ kind: 'activity', before: activityBefore }) }}>{t('olderEvents')}</Button>}
    </>}
  </div>
}

function AccountBalance({ read, source, t }: {
  read: ContextReads['balance']
  source: 'account' | 'api'
  t: TranslateContext
}) {
  const [wallets, setWallets] = useState<readonly NativeAccountWallet[]>([])
  useEffect(() => {
    const controller = new AbortController()
    void read(source, controller.signal).then((items) => {
      if (!controller.signal.aborted) setWallets(items)
    }, () => {
      if (!controller.signal.aborted) setWallets([])
    })
    return () => { controller.abort() }
  }, [read, source])
  return wallets.length === 0 ? null : <section className={css.card}>
    <h3>{t('balance')}</h3>
    <ul className={css.records}>{wallets.map(wallet =>
      <li key={wallet.currency}>{wallet.currency} {wallet.balance}</li>)}</ul>
  </section>
}

/**
 * Compare visible Sessions by reported usage, step activity and estimated composition.
 * @param props - Session index, display labels, navigation, settings and locale.
 * @returns overview page.
 */
export function Insights({ sessions, title, openSession, close, preferences, read, balance, setRangeDefault, t }: {
  sessions: readonly NativeSessionListItem[]
  title: (row: NativeSessionListItem) => string
  openSession: (id: SessionId) => void
  close: () => void
  preferences: ContextPreferences
  read: ContextReads['contextOverview']
  balance: ContextReads['balance']
  setRangeDefault: (value: ContextPreferences['range']) => void
  t: TranslateContext
}) {
  const [range, setRange] = useState(preferences.range)
  const [query, setQuery] = useState('')
  const [dayFilter, setDayFilter] = useState<number>()
  const [intensity, setIntensity] = useState<'steps' | 'byTokens'>('steps')
  const [workspace, setWorkspace] = useState('')
  const [ledger, setLedger] = useState<{ kind: 'programs' | 'skills' | 'toolNames'; name: string }>()
  const [sort, setSort] = useState<'recent' | 'byTokens' | 'bySize'>('recent')
  const end = Math.floor(Date.now() / dayMs)
  const start = end - ranges[range] + 1
  const workspaces = [...new Set(sessions.flatMap(row => row.header.cwd === undefined ? [] : [row.header.cwd]))].sort()
  const heatStart = end - 55
  const recent = useMemo(() => sessions.filter(row => !row.blank && row.updatedAt >= heatStart * dayMs), [sessions, heatStart])
  const overview = useOverview(recent, read)
  const candidates = recent.filter(row => (workspace === '' || row.header.cwd === workspace)
    && `${title(row)} ${row.header.cwd ?? ''}`.toLowerCase().includes(query.toLowerCase()))
    .map((row) => {
      const summary = overview.values.get(row.header.id)?.summary
      return { row, summary, days: summary?.days.filter(day => day.day >= heatStart && day.day <= end) ?? [] }
    })
  const within = (day: Day): boolean => dayFilter === undefined ? day.day >= start : day.day === dayFilter
  const matching = candidates.filter(({ days }) =>
    ledger === undefined || days.some(day => within(day) && day[ledger.kind].some(item => item.name === ledger.name)))
  const rows = dailySeries(matching, dayFilter ?? start, dayFilter ?? end)
  const heat = dailySeries(matching, heatStart, end)
  const maxIntensity = Math.max(1, ...heat.map(row => intensity === 'steps' ? row.activity : row.total ?? 0))
  const filtered = matching.flatMap((item) => {
    const days = item.days.filter(within)
    const recentRow = dayFilter === undefined && item.row.updatedAt >= start * dayMs
    return days.length > 0 || recentRow ? [{ ...item, days }] : []
  }).sort((left, right) => {
    if (sort === 'byTokens') return tokens(right.days) - tokens(left.days)
    if (sort === 'bySize') return (right.summary?.pressure ?? 0) - (left.summary?.pressure ?? 0)
    return right.row.updatedAt - left.row.updatedAt
  })
  const usageDays = filtered.flatMap(item => item.days)
  const incompleteHistory = candidates.some(({ summary }) => summary === undefined)
  const samples = usageDays.flatMap(day => day.usage === undefined ? [] : [day.usage])
  const priced = samples.flatMap(sample => sample.estimatedUsd === undefined ? [] : [sample.estimatedUsd])
  const names = (kind: 'programs' | 'skills' | 'toolNames') => {
    const counts = new Map<string, number>()
    for (const candidate of candidates) for (const day of candidate.days) {
      if (!within(day)) continue
      for (const item of day[kind]) counts.set(item.name, (counts.get(item.name) ?? 0) + item.count)
    }
    return [...counts].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).slice(0, 10)
  }
  const composition = { system: 0, tools: 0, user: 0, injected: 0, skills: 0, reasoning: 0, answers: 0, toolCalls: 0, toolResults: 0 }
  for (const day of usageDays) {
    for (const part of Object.keys(composition) as NativeContextCategory[]) composition[part] += day.composition[part]
  }
  const dayLabel = (day: number): string => new Date(day * dayMs).toLocaleDateString(undefined, { timeZone: 'UTC' })
  return <main className={css.page}>
    <header className={css.header}><h1>{t('insights')}</h1><Button size="sm" onClick={close}>{t('close')}</Button></header>
    {overview.status === 'ready' ? null : <ReadStatus status={overview.status} retry={overview.retry} t={t} />}
    {overview.status === 'ready' && incompleteHistory ? <p className={css.muted}>{t('partialHistory')}</p> : null}
    {ledger === undefined ? null : <Button size="sm" onClick={() => { setLedger(undefined) }}>
      {t('clearFilter', { name: ledger.name })}
    </Button>}
    {filtered.some(({ summary }) => summary?.ledgersTruncated === true) ? <p className={css.muted}>{t('truncatedLedger')}</p> : null}
    <div className={css.controls} role="group" aria-label={t('dateRange')}>
      {(['today', 'week', 'month'] as const).map(value => <Pill key={value} active={dayFilter === undefined && value === range}
        aria-pressed={dayFilter === undefined && value === range}
        onClick={() => { setRange(value); setRangeDefault(value); setDayFilter(undefined) }}>{t(value)}</Pill>)}
      {dayFilter === undefined ? null : <Pill active onClick={() => { setDayFilter(undefined) }}>
        {t('selectedDay', { day: dayLabel(dayFilter) })} · {t('allDays')}
      </Pill>}
    </div>
    <div className={css.grid}>
      <section className={css.card}><h3>{t('measured')}</h3>
        <p className={css.value}>{samples.length === 0 ? t('unavailable')
          : t('tokens', { count: format(tokens(usageDays)) })}</p>
        {count(usageDays, 'missingUsage') === 0 && !samples.some(sample => sample.incomplete > 0)
          ? null : <p className={css.muted}>{t('partialUsage')}</p>}
      </section>
      <section className={css.card}><h3>{t('cost')}</h3>
        <p className={css.value}>{priced.length === 0 ? t('unavailable') : dollars(priced.reduce((sum, value) => sum + value, 0))}</p>
        {priced.length === 0 ? null : <p className={css.muted}>{t('listPrice')}</p>}
        {samples.some(sample => sample.unpriced > 0) ? <p className={css.muted}>{t('partialCost')}</p> : null}
      </section>
      <section className={css.card}><h3>{t('sessions')}</h3><p className={css.value}>{format(filtered.length)}</p></section>
      {preferences.balance === 'hidden' ? null : <AccountBalance read={balance} source={preferences.balance} t={t} />}
    </div>
    <div className={css.grid}>
      {([['usageByDay', 'total'], ['dailyCost', 'cost'], ['dailyCache', 'cache']] as const).map(([label, field]) =>
        <DailyTrend key={label} label={t(label)} points={rows.map(row => ({ label: dayLabel(row.day), value: row[field] }))}
          formatValue={field === 'cost' ? dollars : format} unavailable={t('unavailable')} />)}
      <section className={css.card}>
        <h3>{t('activityByDay')} · {t('eightWeeks')}</h3>
        <div className={css.controls} role="group" aria-label={t('intensity')}>
          {(['steps', 'byTokens'] as const).map(item => <Pill key={item} active={intensity === item}
            aria-pressed={intensity === item} onClick={() => { setIntensity(item) }}>{t(item)}</Pill>)}
        </div>
        <div className={css.activityDays}>
          {heat.map((row) => {
            const value = intensity === 'steps' ? row.activity === 0 && incompleteHistory ? undefined : row.activity : row.total
            const ratio = (value ?? 0) / maxIntensity
            const color = value === undefined ? 'unavailable' : ratio === 0 ? 'empty' : ratio < 0.33 ? 'low' : ratio < 0.66 ? 'medium' : 'high'
            const label = `${dayLabel(row.day)} · ${value === undefined ? t('unavailable') : format(value)}`
            return <button aria-label={label} title={label} key={row.day} type="button"
              data-intensity={color} aria-pressed={dayFilter === row.day}
              onClick={() => { setDayFilter(dayFilter === row.day ? undefined : row.day) }} />
          })}
        </div>
      </section>
    </div>
    <p className={css.muted}>{t('utcDays')}</p>
    <div className={css.grid}>
      {(['programs', 'skills', 'toolNames'] as const).map((kind) => {
        const entries = names(kind)
        return <section key={kind} className={css.card}>
          <h3>{t(kind)}</h3>
          {entries.length === 0 ? <p className={css.muted}>{t(incompleteHistory ? 'unavailable' : 'noItems')}</p>
            : <div className={css.controls}>{entries.map(([name, hits]) => {
              const active = ledger?.kind === kind && ledger.name === name
              return <Pill key={name} active={active} aria-pressed={active}
                onClick={() => { setLedger(active ? undefined : { kind, name }) }}>{name} · {format(hits)}</Pill>
            })}</div>}
        </section>
      })}
    </div>
    {incompleteHistory && usageDays.length === 0 ? <section className={css.card}>
      <h3>{t('composition')}</h3><p className={css.muted}>{t('unavailable')}</p>
    </section> : <CompositionChart composition={composition} t={t} />}
    <section className={css.card}>
      <h3>{t('sessions')}</h3>
      <div className={css.controls}>
        <input value={query} aria-label={t('searchSessions')} placeholder={t('searchSessions')}
          onChange={(event) => { setQuery(event.target.value) }} />
        <select aria-label={t('workspace')} value={workspace} onChange={(event) => { setWorkspace(event.target.value) }}>
          <option value="">{t('everyWorkspace')}</option>{workspaces.map(path => <option key={path} value={path}>{path}</option>)}
        </select>
        <ChoiceSelect label={t('sort')} value={sort} options={['recent', 'byTokens', 'bySize']} change={setSort} t={t} />
      </div>
      {filtered.length === 0 ? <p className={css.muted}>{t('noSessions')}</p> : <ul className={css.records}>
        {filtered.map(({ row, summary, days }) => <li className={css.sessionRow} key={row.header.id}>
          <Button variant="ghost" onClick={() => { openSession(row.header.id) }}>{title(row)}</Button>
          <span>{days.some(day => day.usage !== undefined) ? t('tokens', { count: format(tokens(days)) }) : t('unavailable')}</span>
          <span>{summary === undefined ? t('unavailable')
            : t('counts', { turns: count(days, 'turns'), steps: count(days, 'steps'), tools: count(days, 'tools') })}</span>
        </li>)}
      </ul>}
    </section>
  </main>
}

function familyOf(sessions: readonly NativeSessionListItem[], selected: SessionId) {
  const byId = new Map(sessions.map(row => [row.header.id, row]))
  let root = byId.get(selected)
  if (root === undefined) return []
  const chain = new Set<SessionId>()
  while (root.header.origin === 'subagent' && root.header.parentSession !== undefined) {
    if (chain.has(root.header.id)) break
    chain.add(root.header.id)
    const parent = byId.get(root.header.parentSession)
    if (parent === undefined || parent.header.cwd !== root.header.cwd) break
    root = parent
  }
  const children = new Map<SessionId, NativeSessionListItem[]>()
  for (const row of sessions) {
    const parent = row.header.parentSession
    if (row.header.origin !== 'subagent' || parent === undefined) continue
    const direct = children.get(parent) ?? []
    direct.push(row)
    children.set(parent, direct)
  }
  const family = [{ row: root, depth: 0 }]
  const found = new Set([root.header.id])
  for (const member of family) {
    for (const row of children.get(member.row.header.id) ?? []) {
      if (found.has(row.header.id) || row.header.cwd !== member.row.header.cwd) continue
      found.add(row.header.id)
      family.push({ row, depth: member.depth + 1 })
    }
  }
  return family
}

function FleetEvidence({ member, title, reads, t }: {
  member: NativeSessionListItem
  title: string
  reads: ContextReads
  t: TranslateContext
}) {
  const { load, retry } = useContext(member.header.id, reads.contextInsights, member.updatedAt)
  if (load.status !== 'ready') return <ReadStatus status={load.status} retry={retry} t={t} />
  const source = { id: member.header.id, title }
  return <>
    <Usage summary={load.data.summary} t={t} />
    <FleetRecords records={load.data.activity.map(row => ({ ...row, source }))} t={t} />
  </>
}

function Swimlanes({ records, t }: { records: readonly FleetEntry[]; t: TranslateContext }) {
  const [selection, select] = useState<{ id: SessionId; seq: number }>()
  const selected = selection === undefined ? undefined
    : records.find(row => row.source.id === selection.id && row.seq === selection.seq)
  const lanes = new Map<SessionId, { title: string; records: FleetEntry[] }>()
  let first = Number.POSITIVE_INFINITY
  let last = Number.NEGATIVE_INFINITY
  for (const row of records) {
    first = Math.min(first, row.time)
    last = Math.max(last, row.time)
    const lane = lanes.get(row.source.id) ?? { title: row.source.title, records: [] }
    lane.records.push(row)
    lanes.set(row.source.id, lane)
  }
  if (lanes.size === 0) return null
  const duration = Math.max(1, last - first)
  const clock = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' })
  const time = (value: number): string => {
    const date = new Date(value)
    return Number.isNaN(date.valueOf()) ? t('unavailable') : clock.format(date)
  }
  return <section className={css.card}>
    <h3>{t('swimlanes')}</h3>
    <div className={css.trendTicks}><span>{time(first)}</span><span>{time(last)}</span></div>
    <ul className={css.swimlanes}>{[...lanes.entries()].map(([id, lane]) => <li key={id}>
      <strong>{lane.title}</strong>
      <div className={css.lane} role="group" aria-label={lane.title}>
        {lane.records.map((row, index) => {
          const state = row.taskStatus === undefined ? '' : ` · ${t(`task.${row.taskStatus}`)}`
          const label = `${time(row.time)} · ${t(`kind.${row.kind}`)} · ${row.label}${state}`
          return <button key={row.seq} type="button" aria-pressed={selected === row}
            data-kind={row.kind} aria-label={label} title={label}
            style={{ left: `${2 + (row.time - first) / duration * 96}%`, top: `${(index % 3) * 10}px` }}
            onClick={() => { select({ id, seq: row.seq }) }} />
        })}
      </div>
    </li>)}</ul>
    {selected === undefined ? null : <Activity title={t('fleetEvents')} records={[selected]} t={t} />}
  </section>
}

function FleetRecords({ records, t }: { records: readonly FleetEntry[]; t: TranslateContext }) {
  const collaboration = records.filter(row => row.kind === 'message' || row.kind === 'agent')
  const evidence = records.filter(row => row.kind === 'agent' || row.kind === 'message' || row.kind === 'task')
  const tasks = new Map<string, ActivityEntry>()
  for (const row of records) {
    if (row.kind === 'task' && row.taskId !== undefined) {
      tasks.set(`${row.teamId ?? row.source.id}:${row.taskId}`, row)
    }
  }
  return <>
    <Swimlanes records={evidence} t={t} />
    <Activity title={t('cooperation')} records={collaboration} timeline t={t} />
    <Activity title={t('tasks')} records={[...tasks.values()].filter(row => row.taskStatus !== 'deleted')} t={t} />
    <Activity title={t('fleetEvents')} records={evidence} t={t} />
  </>
}

function FamilyMemberEvidence({ id, revision, read, publish }: {
  id: SessionId
  revision: number
  read: ContextReads['contextInsights']
  publish: (id: SessionId, rows: readonly NativeContextActivity[] | undefined) => void
}) {
  const update = useRef<(revision: number) => void>()
  useEffect(() => {
    const controller = new AbortController()
    let wanted: number | undefined
    let settled: number | undefined
    let pending = false
    const refresh = async (): Promise<void> => {
      if (pending) return
      pending = true
      while (!controller.signal.aborted && wanted !== settled) {
        settled = wanted
        try {
          const data = await read(id, controller.signal)
          if (controller.signal.reason === undefined) publish(id, data.activity)
        } catch {
          // Retain previously read evidence if this member becomes inaccessible.
          if (controller.signal.reason === undefined) publish(id, undefined)
        }
      }
      pending = false
    }
    update.current = (next) => {
      wanted = next
      void refresh()
    }
    return () => { controller.abort() }
  }, [id, publish, read])
  useEffect(() => { update.current?.(revision) }, [id, publish, read, revision])
  return null
}

function FamilyEvidence({ members, reads, title, t }: {
  members: readonly NativeSessionListItem[]
  reads: ContextReads
  title: (row: NativeSessionListItem) => string
  t: TranslateContext
}) {
  const [byId, setById] = useState<ReadonlyMap<SessionId, readonly NativeContextActivity[]>>(new Map())
  const publish = useCallback((id: SessionId, rows: readonly NativeContextActivity[] | undefined) => {
    setById(current => rows === undefined && current.has(id) ? current : new Map(current).set(id, rows ?? []))
  }, [])
  const loading = members.some(member => !byId.has(member.header.id))
  const records = members.flatMap((member) => {
    const source = { id: member.header.id, title: title(member) }
    return (byId.get(source.id) ?? []).map(row => ({ ...row, source }))
  }).sort((left, right) => left.time - right.time)
  return <>
    {members.map(row => <FamilyMemberEvidence key={row.header.id} id={row.header.id}
      revision={row.updatedAt} read={reads.contextInsights} publish={publish} />)}
    {loading ? <p role="status">{t('loading')}</p> : null}
    <FleetRecords records={records} t={t} />
  </>
}

function FleetTree({ row, childrenOf, parentName, selected, focused, summaries, focus, title, openSession, t }: {
  row: NativeSessionListItem
  childrenOf: ReadonlyMap<SessionId, readonly NativeSessionListItem[]>
  parentName?: string
  selected: SessionId
  focused: SessionId | undefined
  summaries: ReadonlyMap<SessionId, { summary?: NativeContextSummary }>
  focus: (id: SessionId) => void
  title: (row: NativeSessionListItem) => string
  openSession: (id: SessionId) => void
  t: TranslateContext
}) {
  const children = childrenOf.get(row.header.id) ?? []
  const summary = summaries.get(row.header.id)?.summary
  return <ul className={css.familyTree}>
    <li>
      <div className={css.familyNode}>
        <Pill active={focused === row.header.id} aria-pressed={focused === row.header.id}
          onClick={() => { focus(row.header.id) }}>{title(row)}</Pill>
        {parentName === undefined ? null : <span className={css.parentLabel}>
          {t('parent', { name: parentName })}
        </span>}
        {row.header.id === selected ? <span>{t('currentAgent')}</span> : null}
        <span>{t(row.running ? 'running' : 'inactive')}</span>
        {summary?.pressure === undefined ? null : <span>{t('tokens', { count: format(summary.pressure) })}</span>}
        <Button size="sm" onClick={() => { openSession(row.header.id) }}>{t('enterDetails', { name: title(row) })}</Button>
      </div>
      {children.map(child => <FleetTree key={child.header.id} row={child} childrenOf={childrenOf}
        parentName={title(row)} selected={selected} focused={focused} summaries={summaries}
        focus={focus} title={title} openSession={openSession} t={t} />)}
    </li>
  </ul>
}

/**
 * Read the selected Session's family and inspect one member's durable contribution at a time.
 * @param props - selected identity, index and authorized reads.
 * @returns family view.
 */
export function Fleet({ sessionId, sessions, title, openSession, reads, t }: {
  sessionId: SessionId
  sessions: readonly NativeSessionListItem[]
  title: (row: NativeSessionListItem) => string
  openSession: (id: SessionId) => void
  reads: ContextReads
  t: TranslateContext
}) {
  const family = useMemo(() => familyOf(sessions, sessionId), [sessions, sessionId])
  const [focused, setFocused] = useState<SessionId | undefined>(sessionId)
  const current = family.find(member => member.row.header.id === focused)
  const tree = useMemo(() => {
    const root = family[0]?.row
    const children = new Map<SessionId, NativeSessionListItem[]>()
    for (const { row, depth } of family) {
      const parent = row.header.parentSession
      if (depth === 0 || parent === undefined) continue
      const list = children.get(parent) ?? []
      list.push(row)
      children.set(parent, list)
    }
    return { root, children }
  }, [family])
  const members = useMemo(() => family.map(member => member.row), [family])
  const overview = useOverview(members, reads.contextOverview)
  return <div className={css.page}>
    <section className={css.card}>
      <h3>{t('agents')}</h3>
      <div className={css.controls}>
        <Pill active={focused === undefined} aria-pressed={focused === undefined}
          onClick={() => { setFocused(undefined) }}>{t('allAgents')}</Pill>
      </div>
      {tree.root === undefined ? <p className={css.muted}>{t('noItems')}</p>
        : <FleetTree row={tree.root} childrenOf={tree.children} selected={sessionId} focused={focused}
          summaries={overview.values} focus={setFocused} title={title} openSession={openSession} t={t} />}
    </section>
    {focused === undefined ? <FamilyEvidence members={members} reads={reads} title={title} t={t} />
      : current === undefined ? null : <FleetEvidence key={focused} member={current.row} title={title(current.row)}
        reads={reads} t={t} />}
  </div>
}

/**
 * Set saved Context Insights presentation defaults.
 * @param props - current defaults, commit callback, and localized labels.
 * @returns settings entry.
 */
export function ContextSettings({ value, change, t }: {
  value: ContextPreferences
  change: (value: ContextPreferences) => void
  t: TranslateContext
}) {
  return <section className={css.card}>
    <h3>{t('settings')}</h3>
    <label>{t('placement')}
      <ChoiceSelect label={t('placement')} value={value.placement} options={['both', 'tabOnly', 'rightbarOnly', 'hidden']}
        change={(placement) => { change({ ...value, placement }) }} t={t} />
    </label>
    <label><input type="checkbox" checked={value.fleet} onChange={(event) => {
      change({ ...value, fleet: event.target.checked })
    }} />{t('showFleet')}</label>
    <label><input type="checkbox" checked={value.overview} onChange={(event) => {
      change({ ...value, overview: event.target.checked })
    }} />{t('showOverview')}</label>
    <label>{t('balance')}
      <ChoiceSelect label={t('balance')} value={value.balance} options={['account', 'api', 'hidden']}
        change={(balance) => { change({ ...value, balance }) }} t={t} />
    </label>
    <label>{t('defaultRange')}
      <ChoiceSelect label={t('defaultRange')} value={value.range} options={['today', 'week', 'month']}
        change={(range) => { change({ ...value, range }) }} t={t} />
    </label>
    <label>{t('defaultGranularity')}
      <ChoiceSelect label={t('defaultGranularity')} value={value.granularity} options={['steps', 'turns']}
        change={(granularity) => { change({ ...value, granularity }) }} t={t} />
    </label>
    <label>{t('defaultMode')}
      <ChoiceSelect label={t('defaultMode')} value={value.mode} options={['total', 'delta']}
        change={(mode) => { change({ ...value, mode }) }} t={t} />
    </label>
  </section>
}
