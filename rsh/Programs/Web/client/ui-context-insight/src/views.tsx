/** Native Context Insights presentations backed by authorized Session read models. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  NativeAccountWallet, NativeFleetSettingsState, NativeSessionClient, NativeSessionListItem, NativeWorkspaceFilesClient,
} from '@redspark/rsh-client-native-session/native'
import type {
  NativeContextActivity, NativeContextCategory, NativeContextDetail, NativeContextSnapshot, NativeContextStep, NativeContextSummary,
} from '@redspark/rsh-client-native-session/list-types'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import type { SessionId } from '@redspark/rsh-session/types'
import { Button, IconAgentMemberOutline16, IconFleetOutline16, IconRightUpOutline16, IconSettingsOutline16, Pill, StateDot, Tag, WorkspaceCodePreview, type TagTone } from '@redspark/rsh-client-ui-primitives'
import { FleetBranchWork, FleetExchanges } from './fleet-overview.tsx'
import { FleetSettingsForm, type FleetSettingsApi } from './fleet-settings.tsx'
import type { ContextKey } from './locales.ts'
import type { ContextPreferences } from './preferences.ts'
import { CompositionChart, DailyTrend, PromptBands, RequestChart } from './charts.tsx'
import { dailySeries, overviewMeasurements, useOverview } from './overview.ts'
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
type RequestEvidenceData = NonNullable<NativeContextDetail['evidence']>
type Attachment = NonNullable<NativeContextDetail['items'][number]['attachments']>[number]
type ActivityStatus = NonNullable<NativeContextActivity['state'] | NativeContextActivity['taskStatus']
  | NonNullable<NativeContextActivity['workflow']>['status']>
type Load<T> = { readonly status: 'loading' | 'failed' } | { readonly status: 'ready'; readonly data: T }
const dayMs = 86_400_000
const ranges = { today: 1, week: 7, month: 30 } as const
const activityTones: Record<ActivityStatus, TagTone> = {
  ok: 'success', completed: 'success', failed: 'danger', deleted: 'danger', cancelled: 'warning', interrupted: 'warning', timedOut: 'warning',
  pending: 'neutral', background: 'neutral', started: 'info', in_progress: 'info', dispatched: 'info',
}

type ContextSnapshotRead = { readonly snapshot: NativeContextSnapshot; readonly pricingRevision: number }

function useContext(
  sessionId: SessionId, read: ContextReads['contextInsights'], revision: number, pricingRevision: number, live: boolean,
) {
  const [load, setLoad] = useState<Load<ContextSnapshotRead>>({ status: 'loading' })
  const [request, setRequest] = useState(0)
  useEffect(() => {
    if (!live) return undefined
    const controller = new AbortController()
    void read(sessionId, controller.signal).then(
      (snapshot) => { if (!controller.signal.aborted) setLoad({ status: 'ready', data: { snapshot, pricingRevision } }) },
      () => { if (!controller.signal.aborted) setLoad({ status: 'failed' }) },
    )
    return () => { controller.abort() }
  }, [sessionId, read, request, revision, pricingRevision, live])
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

function percent(ratio: number): string {
  return new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(ratio)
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
  const hit = sample?.cacheRead === undefined || prompt === 0 ? undefined : percent(sample.cacheRead / prompt)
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
            <summary className={css.activitySummary}>
              {timeline ? <time>{new Date(record.time).toLocaleTimeString(undefined, { timeStyle: 'short' })}</time> : null}{' '}
              <span className={css.eventKind} data-kind={record.kind}>{t(`kind.${record.kind}`)}</span>{' '}
              <span className={css.eventLabel}>{record.label}</span>{' '}
              {record.source === undefined ? null : <span className={css.eventMeta}>{record.source.title}</span>}{' '}
              {record.state === undefined ? null : <Tag className={css.statusTag} tone={activityTones[record.state]}>
                {t(`state.${record.state}`)}
              </Tag>}{' '}
              {record.workflow?.member === undefined ? null : <span className={css.eventMeta}>
                {t('memberNumber', { index: record.workflow.member })}
              </span>}{' '}
              {record.workflow === undefined ? null : <Tag className={css.statusTag} tone={activityTones[record.workflow.status]}>
                {t(`workflow.${record.workflow.status}`)}
              </Tag>}{' '}
              {record.taskStatus === undefined ? null : <Tag className={css.statusTag} tone={activityTones[record.taskStatus]}>
                {t(`task.${record.taskStatus}`)}
              </Tag>}{' '}
              {record.exitCode === undefined ? null : <span>{t('exit', { code: record.exitCode })}</span>}{' '}
              {record.addedLines === undefined || record.removedLines === undefined ? null
                : <span>{t('changedLines', { added: record.addedLines, removed: record.removedLines })}</span>}{' '}
              {record.durationMs === undefined ? null : <span>{t('duration', { value: format(record.durationMs) })}</span>}
            </summary>
            <time>{new Date(record.time).toLocaleString()}</time>
            {record.participant === undefined ? null : <p>{t('sender', { name: record.participant })}</p>}
            {record.target === undefined ? null : <p>{t('recipient', { name: record.target })}</p>}
            {record.workflow?.member === undefined ? null : <p>{t('workflowMember', { index: record.workflow.member })}</p>}
            {record.workflow?.phase === undefined ? null : <p>{t('workflowPhase', { name: record.workflow.phase })}</p>}
            {record.workflow?.member === undefined || record.workflow.name === undefined ? null
              : <p>{t('workflowRun', { name: record.workflow.name })}</p>}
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

function AttachmentMetadata({ attachments, t }: { attachments: readonly Attachment[]; t: TranslateContext }) {
  return <ul className={css.attachments}>{attachments.map((asset, index) => <li key={index}>
    <strong>{asset.name ?? t('imageAttachment')}</strong>
    <span>{asset.type === 'image'
      ? t('imageMetadata', { width: format(asset.width), height: format(asset.height), type: asset.mediaType, size: format(asset.bytes) })
      : t('fileMetadata', { size: format(asset.bytes) })}</span>
  </li>)}</ul>
}

function RequestPreview({ title, items, clipped, unavailable, t }: {
  title: string
  items: RequestEvidenceData['input']
  clipped?: true | undefined
  unavailable?: true | undefined
  t: TranslateContext
}) {
  return <section className={css.requestPreview}>
    <h4>{title}</h4>
    {items.length === 0 ? <p className={css.muted}>{t(unavailable === true ? 'unavailable' : 'noItems')}</p> : <ul className={css.previewItems}>
      {items.map((item, index) => <li key={index} data-category={item.category}>
        <strong>{t(`category.${item.category}`)}{item.name === undefined ? null : ` · ${item.name}`}</strong>
        {item.text === '' ? null : <pre>{item.text}{item.clipped === true ? '…' : null}</pre>}
        {item.attachments === undefined ? null : <AttachmentMetadata attachments={item.attachments} t={t} />}
      </li>)}
    </ul>}
    {clipped === true ? <p className={css.muted}>{t('requestPreviewLimited')}</p> : null}
  </section>
}

function RequestEvidence({ data, t }: { data: RequestEvidenceData; t: TranslateContext }) {
  const signed = new Intl.NumberFormat(undefined, { signDisplay: 'always' })
  return <section className={css.card}>
    <h3>{t('requestEvidence')}</h3>
    <section className={css.requestChange}>
      <h4>{t('estimatedCategoryChange')}</h4>
      {data.changes === undefined ? <p className={css.muted}>{t('noPriorRequest')}</p>
        : data.changes.length === 0 ? <p className={css.muted}>{t('noCategoryChange')}</p>
          : <dl className={css.stats}>{data.changes.map(({ category, tokens }) => <div key={category} data-category={category}>
            <dt>{t(`category.${category}`)}</dt><dd>{t('tokens', { count: signed.format(tokens) })}</dd>
          </div>)}</dl>}
    </section>
    <div className={css.requestColumns}>
      <RequestPreview title={t('newPromptItems')} items={data.input} clipped={data.inputClipped} t={t} />
      <RequestPreview title={t('recordedReply')} items={data.reply} clipped={data.replyClipped} unavailable={data.replyUnavailable} t={t} />
    </div>
  </section>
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
    {item.text === '' ? null : <pre>{item.text + extra}</pre>}
    {item.attachments === undefined ? null : <AttachmentMetadata attachments={item.attachments} t={t} />}
    {failed ? <p role="alert">{t('failed')}</p> : null}
    {next === undefined ? null : <Button size="sm" disabled={requested !== undefined} onClick={() => {
      setFailed(false); setRequested({ offset: next })
    }}>{t('preview')}</Button>}
  </details></li>
}

function PromptBrowser({ sessionId, seq, read, visible, t }: {
  sessionId: SessionId
  seq?: number | undefined
  read: ContextReads['contextDetail']
  visible: boolean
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
      setCurrent(previous => previous === undefined ? page
        : { ...previous, ...page, cursor: page.cursor, items: [...previous.items, ...page.items] })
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
    `${item.name ?? ''} ${item.text} ${item.attachments?.map(asset => asset.name).join(' ') ?? ''} ${t(`category.${item.category}`)}`
      .toLowerCase().includes(needle))
  return <>
    {current.evidence === undefined ? null : <RequestEvidence data={current.evidence} t={t} />}
    {visible ? <section className={css.card}>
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
    </section> : null}
  </>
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

function useOlderContext(sessionId: SessionId, read: ContextReads['contextInsights'], pricingRevision: number) {
  const [request, setRequest] = useState<OlderRequest & { readonly pricingRevision: number }>()
  const currentPricing = useRef(pricingRevision)
  currentPricing.current = pricingRevision
  const [steps, setSteps] = useState<readonly NativeContextStep[]>([])
  const [activity, setActivity] = useState<readonly NativeContextActivity[]>([])
  const [beforeSteps, setBeforeSteps] = useState<number | null>()
  const [beforeActivity, setBeforeActivity] = useState<number | null>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (request === undefined || request.pricingRevision !== pricingRevision) return undefined
    const controller = new AbortController()
    const isCurrent = (): boolean => !controller.signal.aborted && request.pricingRevision === currentPricing.current
    const page = request.kind === 'steps' ? { stepsBefore: request.before } : { activityBefore: request.before }
    void read(sessionId, controller.signal, page).then((snapshot) => {
      if (!isCurrent()) return
      if (request.kind === 'steps') {
        setSteps(current => [...snapshot.steps, ...current])
        setBeforeSteps(snapshot.olderSteps ?? null)
      } else {
        setActivity(current => [...snapshot.activity, ...current])
        setBeforeActivity(snapshot.olderActivity ?? null)
      }
      setRequest(undefined)
    }, () => {
      if (isCurrent()) {
        setError(true)
        setRequest(undefined)
      }
    })
    return () => { controller.abort() }
  }, [read, request, sessionId, pricingRevision])
  return {
    steps, activity, beforeSteps, beforeActivity, error, loading: request?.pricingRevision === pricingRevision,
    load: (value: OlderRequest) => { setError(false); setRequest({ ...value, pricingRevision }) },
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
export function SessionContext({ sessionId, reads, revision, pricingRevision = 0, preferences, compact = false, t }: {
  sessionId: SessionId
  reads: ContextReads
  revision: number
  pricingRevision?: number
  preferences: ContextPreferences
  compact?: boolean
  t: TranslateContext
}) {
  const [pinned, setPinned] = useState<ContextSnapshotRead>()
  const { load, retry } = useContext(sessionId, reads.contextInsights, revision, pricingRevision, pinned === undefined)
  const older = useOlderContext(sessionId, reads.contextInsights, pricingRevision)
  const preview = useMemo(() => {
    const read = reads.fileText
    return read === undefined ? undefined : (path: string, signal: AbortSignal) => read(sessionId, path, signal)
  }, [reads.fileText, sessionId])
  const [selected, setSelected] = useState<number>()
  const [browser, setBrowser] = useState(false)
  if (load.status !== 'ready') return <ReadStatus status={load.status} retry={retry} t={t} />
  const displayed = pinned ?? load.data
  const { snapshot } = displayed
  const canPage = displayed.pricingRevision === pricingRevision
  const loadEarlier = (request: OlderRequest): void => {
    if (pinned === undefined) setPinned(displayed)
    older.load(request)
  }
  const steps = [...new Map([...older.steps, ...snapshot.steps].map(row => [row.seq, row])).values()]
  const activity = [...new Map([...older.activity, ...snapshot.activity].map(row => [row.seq, row])).values()]
  const step = steps.find(row => row.seq === selected)
  const scoped = step === undefined ? activity : activity.filter(row => row.seq >= step.fromSeq && row.seq <= step.throughSeq)
  const stepsBefore = older.beforeSteps === undefined ? snapshot.olderSteps : older.beforeSteps
  const activityBefore = older.beforeActivity === undefined ? snapshot.olderActivity : older.beforeActivity
  const promptToggle = <Button aria-expanded={browser} size="sm" onClick={() => { setBrowser(open => !open) }}>
    {t(browser ? 'hideDetail' : 'openDetail')}
  </Button>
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
    {stepsBefore === undefined || stepsBefore === null ? null : <Button size="sm" disabled={!canPage || older.loading}
      onClick={() => { loadEarlier({ kind: 'steps', before: stepsBefore }) }}>{t('olderSteps')}</Button>}
    {older.error ? <p role="alert">{t('failed')}</p> : null}
    {step === undefined ? <div className={css.requestActions}>{promptToggle}</div> : <section className={css.card}>
      <div className={css.requestHeader}><h3>{t('request')}</h3>{promptToggle}</div>
      <p className={css.muted}>{[step.provider, step.model].filter(value => value !== undefined).join(' / ')}</p>
      {step.usage === undefined ? null : <p className={css.requestUsage}>
        {t('measured')} · {t('tokens', { count: format(step.usage.total) })}
      </p>}
      {step.usage?.estimatedUsd === undefined ? null : <p>{t('cost')} · {dollars(step.usage.estimatedUsd)}</p>}
      <dl className={css.stats}>
        {([['modelTime', step.modelMs], ['toolTime', step.toolMs], ['elapsed', step.durationMs]] as const)
          .map(([key, value]) => value === undefined ? null : <div key={key}>
            <dt>{t(key)}</dt><dd>{t('duration', { value: format(value) })}</dd>
          </div>)}
      </dl>
    </section>}
    {browser || step !== undefined ? <PromptBrowser key={step?.seq ?? 'current'}
      sessionId={sessionId} seq={step?.seq} read={reads.contextDetail} visible={browser} t={t} /> : null}
    {compact ? null : <>
      <Activity title={t('activity')} records={scoped.filter(row => row.kind !== 'file' && row.kind !== 'command')} t={t} />
      <Activity title={t('files')} records={scoped.filter(row => row.kind === 'file')} preview={preview} t={t} />
      <Activity title={t('commands')} records={scoped.filter(row => row.kind === 'command')} t={t} />
      {activityBefore === undefined || activityBefore === null ? null : <Button size="sm" disabled={!canPage || older.loading}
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
export function Insights({ sessions, title, openSession, close, preferences, read, balance, pricingRevision = 0, setRangeDefault, t }: {
  sessions: readonly NativeSessionListItem[]
  title: (row: NativeSessionListItem) => string
  openSession: (id: SessionId) => void
  close: () => void
  preferences: ContextPreferences
  read: ContextReads['contextOverview']
  pricingRevision?: number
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
  const overview = useOverview(recent, read, pricingRevision)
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
  const { activeMs, cacheHit } = overviewMeasurements(usageDays, incompleteHistory)
  const children = filtered.filter(({ row }) => row.header.origin === 'subagent').length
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
  return <main className={`${css.page} ${css.overview}`} tabIndex={0} aria-label={t('insights')}>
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
    <div className={css.overviewMetrics}>
      <section className={css.card}><h3>{t('measured')}</h3>
        <p className={css.value} data-unavailable={samples.length === 0}>{samples.length === 0 ? t('unavailable')
          : t('tokens', { count: format(tokens(usageDays)) })}</p>
        {count(usageDays, 'missingUsage') === 0 && !samples.some(sample => sample.incomplete > 0)
          ? null : <p className={css.muted}>{t('partialUsage')}</p>}
      </section>
      <section className={css.card}><h3>{t('cost')}</h3>
        <p className={css.value} data-unavailable={priced.length === 0}>{priced.length === 0 ? t('unavailable')
          : dollars(priced.reduce((sum, value) => sum + value, 0))}</p>
        {priced.length === 0 ? null : <p className={css.muted}>{t('listPrice')}</p>}
        {samples.some(sample => sample.unpriced > 0) ? <p className={css.muted}>{t('partialCost')}</p> : null}
      </section>
      <section className={css.card}><h3>{t('cacheRate')}</h3>
        <p className={css.value} data-unavailable={cacheHit === undefined}>{cacheHit === undefined ? t('unavailable') : percent(cacheHit)}</p>
      </section>
      <section className={css.card}><h3>{t('activeStepTime')}</h3>
        <p className={css.value} data-unavailable={activeMs === undefined}>{activeMs === undefined ? t('unavailable')
          : new Intl.NumberFormat(undefined, { style: 'unit', unit: 'second', maximumFractionDigits: 1 }).format(activeMs / 1000)}</p>
        {activeMs === undefined ? null : <p className={css.muted}>{t('agentTimeNote')}</p>}
      </section>
      <section className={css.card}><h3>{t('sessions')}</h3><p className={css.value}>{format(filtered.length)}</p>
        <dl className={css.stats}>
          <div><dt>{t('rootSessions')}</dt><dd>{format(filtered.length - children)}</dd></div>
          <div><dt>{t('childSessions')}</dt><dd>{format(children)}</dd></div>
        </dl>
      </section>
      {preferences.balance === 'hidden' ? null : <AccountBalance read={balance} source={preferences.balance} t={t} />}
    </div>
    <div className={css.overviewCharts}>
      <div className={css.overviewTrends}>
        {([['usageByDay', 'total'], ['dailyCache', 'cache']] as const).map(([label, field]) =>
          <DailyTrend key={label} label={t(label)} points={rows.map(row => ({ label: dayLabel(row.day), value: row[field] }))}
            formatValue={format} unavailable={t('unavailable')} />)}
        <div className={css.costTrend} data-priced={rows.some(row => row.cost !== undefined)}>
          <DailyTrend label={t('dailyCost')} points={rows.map(row => ({ label: dayLabel(row.day), value: row.cost }))}
            formatValue={dollars} unavailable={t('unavailable')} />
        </div>
      </div>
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
        <p className={css.muted}>{t('utcDays')}</p>
      </section>
    </div>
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
      <div className={css.sessionFilters}>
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
          <span className={css.sessionToken}>{days.some(day => day.usage !== undefined)
            ? t('tokens', { count: format(tokens(days)) }) : t('unavailable')}</span>
          <span className={css.sessionCounts}>{summary === undefined ? t('unavailable')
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

function LaneGlyph({ kind }: { kind: FleetEntry['kind'] }) {
  if (kind === 'task') {
    return <svg className={css.laneGlyph} viewBox="0 0 12 12" aria-hidden="true">
      <rect x="1.4" y="1.4" width="9.2" height="9.2" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M3.4 6.1 5.1 7.8 8.7 4.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  }
  if (kind === 'message') {
    return <svg className={css.laneGlyph} viewBox="0 0 12 12" aria-hidden="true">
      <path d="M1.8 2.6h8.4v5.1H6.3L4 9.6V7.7H1.8Z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  }
  return <svg className={css.laneGlyph} viewBox="0 0 12 12" aria-hidden="true">
    <circle cx="6" cy="3.7" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <path d="M3 9.5c.45-1.7 1.55-2.5 3-2.5s2.55.8 3 2.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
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
    <ul className={css.chartLegend}>{(['agent', 'task', 'message'] as const).map(kind => <li key={kind}>
      <span className={css.laneMarker} data-kind={kind} aria-hidden="true"><LaneGlyph kind={kind} /></span>{t(`kind.${kind}`)}
    </li>)}</ul>
    <div className={css.trendTicks}><span>{time(first)}</span><span>{time(last)}</span></div>
    <ul className={css.swimlanes}>{[...lanes.entries()].map(([id, lane]) => <li key={id}>
      <strong>{lane.title}</strong>
      <div className={css.lane} role="group" aria-label={lane.title}>
        {lane.records.map((row, index) => {
          const state = row.workflow !== undefined ? ` · ${t(`workflow.${row.workflow.status}`)}`
            : row.taskStatus === undefined ? '' : ` · ${t(`task.${row.taskStatus}`)}`
          const label = `${time(row.time)} · ${t(`kind.${row.kind}`)} · ${row.label}${state}`
          return <button key={row.seq} type="button" aria-pressed={selected === row}
            data-kind={row.kind} aria-label={label} title={label}
            style={{ left: `${3 + (row.time - first) / duration * 94}%`, top: `${4 + (index % 3) * 14}px` }}
            onClick={() => { select({ id, seq: row.seq }) }}><LaneGlyph kind={row.kind} /></button>
        })}
      </div>
    </li>)}</ul>
    {selected === undefined ? null : <Activity title={t('fleetEvents')} records={[selected]} t={t} />}
  </section>
}

function FleetRecords({ records, t }: { records: readonly FleetEntry[]; t: TranslateContext }) {
  const collaboration = records.filter(row => row.kind === 'message' || row.kind === 'agent' || row.workflow !== undefined)
  const evidence = records.filter(row => row.kind === 'agent' || row.kind === 'message' || row.kind === 'task')
  const tasks = new Map<string, ActivityEntry>()
  for (const row of records) {
    if (row.workflow?.member !== undefined) {
      const key = JSON.stringify([row.source.id, row.workflow.runId, row.workflow.member])
      const prior = tasks.get(key)
      if (prior === undefined || prior.seq < row.seq) tasks.set(key, row)
    } else if (row.kind === 'task' && row.taskId !== undefined) {
      tasks.set(`${row.teamId ?? row.source.id}:${row.taskId}`, row)
    }
  }
  return <>
    <Swimlanes records={evidence} t={t} />
    <div className={css.fleetActivityColumns}>
      <Activity title={t('tasks')} records={[...tasks.values()].filter(row => row.taskStatus !== 'deleted')} t={t} />
      <Activity title={t('cooperation')} records={collaboration} timeline t={t} />
    </div>
    <Activity title={t('fleetEvents')} records={evidence} t={t} />
  </>
}

type FleetRead = (id: SessionId, signal: AbortSignal, start: () => void) => Promise<NativeContextSnapshot>
type FleetMemberSnapshot = {
  readonly snapshot: NativeContextSnapshot | undefined
  readonly status: 'ready' | 'failed' | 'retrying'
  readonly retry: number
}

function FamilyMemberEvidence({ id, revision, read, publish }: {
  id: SessionId
  revision: string
  read: FleetRead
  publish: (id: SessionId, snapshot: NativeContextSnapshot | null) => void
}) {
  const update = useRef<(revision: string) => void>()
  useEffect(() => {
    const controller = new AbortController()
    let wanted: string | undefined
    let settled: string | undefined
    let pending = false
    const refresh = async (): Promise<void> => {
      if (pending) return
      pending = true
      while (!controller.signal.aborted && wanted !== settled) {
        try {
          const data = await read(id, controller.signal, () => { settled = wanted })
          if (controller.signal.reason === undefined) publish(id, data)
        } catch {
          // Retain previously read evidence if this member becomes inaccessible.
          if (controller.signal.reason === undefined) publish(id, null)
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

function useFleetMemberSnapshots(read: ContextReads['contextInsights']) {
  const [members, setMembers] = useState<ReadonlyMap<SessionId, FleetMemberSnapshot>>(new Map())
  const readMember = useMemo<FleetRead>(() => {
    let queued = Promise.resolve()
    return (id, signal, start) => {
      const next = queued.then(() => {
        signal.throwIfAborted()
        start()
        return read(id, signal)
      })
      queued = next.then(() => undefined, () => undefined)
      return next
    }
  }, [read])
  const publish = useCallback((id: SessionId, snapshot: NativeContextSnapshot | null) => {
    setMembers((current) => {
      const prior = current.get(id)
      return new Map(current).set(id, { snapshot: snapshot ?? prior?.snapshot,
        status: snapshot === null ? 'failed' : 'ready', retry: prior?.retry ?? 0,
      })
    })
  }, [])
  const retry = (ids: readonly SessionId[]): void => {
    setMembers((current) => {
      const next = new Map(current)
      for (const id of ids) {
        const prior = current.get(id)
        if (prior?.status === 'failed') next.set(id, { ...prior, status: 'retrying', retry: prior.retry + 1 })
      }
      return next
    })
  }
  return { members, read: readMember, publish, retry }
}

type FleetArchive = {
  readonly activity: readonly NativeContextActivity[]
  readonly before: number | undefined
}

function useFleetArchive(read: ContextReads['contextInsights']) {
  const [archives, setArchives] = useState<ReadonlyMap<SessionId, FleetArchive>>(new Map())
  const [request, setRequest] = useState<{ id: SessionId; before: number; currentActivity: readonly NativeContextActivity[] }>()
  const [failure, setFailure] = useState<SessionId>()
  useEffect(() => {
    if (request === undefined) return undefined
    const controller = new AbortController()
    const { id, before, currentActivity } = request
    void read(id, controller.signal, { activityBefore: before }).then((page) => {
      if (controller.signal.aborted) return
      setArchives(current => new Map(current).set(id, { activity: [...page.activity, ...currentActivity], before: page.olderActivity }))
      setRequest(undefined)
    }, () => {
      if (controller.signal.aborted) return
      setFailure(id)
      setRequest(undefined)
    })
    return () => { controller.abort() }
  }, [read, request])
  return { archives, loading: request !== undefined, failure,
    load: (id: SessionId, snapshot: NativeContextSnapshot, before: number) => {
      const currentActivity = archives.get(id)?.activity ?? snapshot.activity
      setArchives(current => current.has(id) ? current : new Map(current).set(id, { activity: snapshot.activity, before }))
      setFailure(undefined)
      setRequest({ id, before, currentActivity })
    },
    reset: (id: SessionId) => {
      setArchives((current) => { const updated = new Map(current); updated.delete(id); return updated })
      setFailure(current => current === id ? undefined : current)
      setRequest(current => current?.id === id ? undefined : current)
    },
  }
}

function FleetTree({ row, childrenOf, parentId, parentName, lead, selected, focused, snapshots, archived, focus, title, openSession, t }: {
  row: NativeSessionListItem
  childrenOf: ReadonlyMap<SessionId, readonly NativeSessionListItem[]>
  parentId: SessionId | undefined
  parentName?: string
  lead: boolean
  selected: SessionId
  focused: SessionId | undefined
  snapshots: ReadonlyMap<SessionId, FleetMemberSnapshot>
  archived: ReadonlySet<SessionId>
  focus: (id: SessionId) => void
  title: (row: NativeSessionListItem) => string
  openSession: (id: SessionId) => void
  t: TranslateContext
}) {
  const children = childrenOf.get(row.header.id) ?? []
  const member = snapshots.get(row.header.id)
  const summary = member?.snapshot?.summary
  const purpose = lead ? member?.snapshot?.purpose : undefined
  const parent = parentId === undefined ? undefined : snapshots.get(parentId)?.snapshot
  const Glyph = lead ? IconFleetOutline16 : IconAgentMemberOutline16
  const status = row.running ? 'running' : row.completed ? 'task.completed' : 'inactive'
  return <li className={css.topologyNode}>
    {lead ? null : <span className={css.topologyArrow} aria-hidden="true" />}
    <div className={css.familyNode} data-lead={lead} data-selected={row.header.id === selected} data-focused={row.header.id === focused}
      data-archived={archived.has(row.header.id)} data-fleet-member={archived.has(row.header.id) ? 'archived' : undefined}>
      <div className={css.familyIdentity}>
        <span className={css.memberGlyph} aria-hidden="true"><Glyph size={16} /></span>
        <div className={css.identityCopy}>
          <Pill className={css.familyTitle} active={focused === row.header.id} aria-pressed={focused === row.header.id}
            onClick={() => { focus(row.header.id) }}>{title(row)}</Pill>
          <span className={css.roleRow}>
            <Tag className={css.statusTag} tone={lead ? 'info' : 'neutral'}>{t(lead ? 'fleetLead' : 'fleetWorker')}</Tag>
            {row.header.id === selected ? <Tag className={css.statusTag} tone="solid">{t('currentAgent')}</Tag> : null}
            {archived.has(row.header.id) ? <Tag className={css.statusTag} tone="quiet">{t('fleetArchived')}</Tag> : null}
          </span>
        </div>
      </div>
      <div className={css.familyMeta}>
        {parentName === undefined ? null : <span className={css.parentLabel}>{t('parent', { name: parentName })}</span>}
        <span className={css.memberStatus}>
          <StateDot size={8} state={row.running ? 'ongoing' : row.completed ? 'done' : 'idle'} />
          <Tag className={css.statusTag} tone={row.running || row.completed ? 'success' : 'quiet'}>{t(status)}</Tag>
        </span>
        {member?.status === 'failed' ? <Tag className={css.statusTag} tone="danger">{t('fleetMemberUnavailable')}</Tag> : null}
        {summary?.pressure === undefined ? null : <span>{t('tokens', { count: format(summary.pressure) })}</span>}
      </div>
      {purpose === undefined || purpose.trim() === '' ? null : <p className={css.purpose} title={purpose}>
        <span className={css.purposeLabel}>{t('fleetGoal')}</span>
        <span>{purpose}</span>
      </p>}
      {parentName === undefined ? null : <FleetBranchWork row={row} parentName={parentName} childName={title(row)}
        parent={parent} child={member?.snapshot} t={t} />}
      <Button className={css.openSession} size="sm" variant="outline" icon={<IconRightUpOutline16 size={14} />}
        aria-label={t('enterDetails', { name: title(row) })}
        onClick={() => { openSession(row.header.id) }}>{t('openSession')}</Button>
    </div>
    {children.length === 0 ? null : <div className={css.branchFrame}>
      <ul className={css.topologyChildren} data-parallel={children.length <= 3 ? '' : undefined}>
        {children.map(child => <FleetTree key={child.header.id} row={child} childrenOf={childrenOf}
          parentId={row.header.id} parentName={title(row)} lead={false} selected={selected} focused={focused}
          snapshots={snapshots} archived={archived} focus={focus} title={title} openSession={openSession} t={t} />)}
      </ul>
    </div>}
  </li>
}

/**
 * Read the selected Session's family and inspect one member's durable contribution at a time.
 * @param props - selected identity, index and authorized reads.
 * @returns family view.
 */
export function Fleet({ sessionId, sessions, title, openSession, reads, fleetSettings, pricingRevision = 0, t }: {
  sessionId: SessionId
  sessions: readonly NativeSessionListItem[]
  title: (row: NativeSessionListItem) => string
  openSession: (id: SessionId) => void
  reads: ContextReads
  fleetSettings?: FleetSettingsApi
  pricingRevision?: number
  t: TranslateContext
}) {
  const family = useMemo(() => familyOf(sessions, sessionId), [sessions, sessionId])
  const [focused, setFocused] = useState<SessionId | undefined>(sessionId)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [fleetQuotaRecord, setFleetQuotaRecord] = useState<{ root: SessionId; state: NativeFleetSettingsState }>()
  const fleetQuotaVersion = useRef(0)
  const [fleetQuotaFailed, setFleetQuotaFailed] = useState(false)
  const [visited, setVisited] = useState<ReadonlySet<SessionId>>(() => new Set([sessionId]))
  const snapshots = useFleetMemberSnapshots(reads.contextInsights)
  const archive = useFleetArchive(reads.contextInsights)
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
  useEffect(() => {
    if (focused !== undefined) return
    setVisited(previous => members.every(row => previous.has(row.header.id))
      ? previous : new Set([...previous, ...members.map(row => row.header.id)]))
  }, [focused, members])
  const duplicateLabels = useMemo(() => {
    const groups = new Map<string, NativeSessionListItem[]>()
    const labels = new Map<SessionId, string>()
    for (const member of members) {
      const name = title(member)
      const group = groups.get(name) ?? []
      group.push(member)
      groups.set(name, group)
    }
    for (const [name, group] of groups) {
      if (group.length === 1) continue
      group.sort((left, right) => left.header.createdAt - right.header.createdAt || left.header.id.localeCompare(right.header.id))
      for (const [index, row] of group.entries()) {
        labels.set(row.header.id, t('memberTitle', { name, index: index + 1 }))
      }
    }
    return labels
  }, [members, title, t])
  const memberTitle = (row: NativeSessionListItem): string => duplicateLabels.get(row.header.id) ?? title(row)
  const rootId = tree.root?.header.id
  const fleetQuota = fleetQuotaRecord?.root === rootId ? fleetQuotaRecord?.state : undefined
  const archived = useMemo(() => new Set(fleetQuota?.archived ?? []), [fleetQuota?.archived])
  useEffect(() => {
    if (fleetSettings === undefined || rootId === undefined) return undefined
    const controller = new AbortController()
    setFleetQuotaFailed(false)
    let timer: number | undefined
    const load = async (): Promise<void> => {
      const version = fleetQuotaVersion.current
      try {
        const next = await fleetSettings.read(rootId, controller.signal)
        if (!controller.signal.aborted && version === fleetQuotaVersion.current) {
          setFleetQuotaRecord({ root: rootId, state: next })
          setFleetQuotaFailed(false)
        }
      } catch {
        // Keep the last retrieved Fleet counters during a transport failure.
        if (!controller.signal.aborted && version === fleetQuotaVersion.current) setFleetQuotaFailed(true)
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => { void load() }, 4000)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [fleetSettings, rootId])
  const focus = (id?: SessionId): void => {
    setFocused(id)
    setVisited(previous => new Set([...previous, ...id === undefined ? members.map(row => row.header.id) : [id]]))
  }
  const visible = focused === undefined ? members : members.filter(row => row.header.id === focused)
  const parent = focused === tree.root?.header.id || visible.length !== 1 ? undefined : visible[0]?.header.parentSession
  const directChildren = focused === undefined || tree.root?.header.origin === 'subagent' ? [] : tree.children.get(focused) ?? []
  const requested = members.filter(row => focused === undefined || visited.has(row.header.id)
    || snapshots.members.has(row.header.id) || row.header.id === tree.root?.header.id || row.header.id === parent
    || (directChildren.length <= 3 && directChildren.includes(row)))
  const visibleStates = visible.map(({ header }) => ({ id: header.id, state: snapshots.members.get(header.id) }))
  const loading = visibleStates.some(({ state }) => state === undefined || state.status === 'retrying')
  const failures = visibleStates.filter(({ state }) => state?.status === 'failed').map(({ id }) => id)
  const current = focused === undefined ? undefined : snapshots.members.get(focused)?.snapshot
  const earlier = focused === undefined ? undefined : archive.archives.get(focused)
  const before = earlier === undefined ? current?.olderActivity : earlier.before
  const records = visible.flatMap((member) => {
    const source = { id: member.header.id, title: memberTitle(member) }
    const latest = snapshots.members.get(source.id)?.snapshot?.activity ?? []
    const archived = archive.archives.get(source.id)?.activity
    const activity = archived === undefined ? latest : focused !== undefined ? archived
      : [...new Map([...archived, ...latest].map(row => [row.seq, row])).values()]
    return activity.map(row => ({ ...row, source }))
  }).sort((left, right) => left.time - right.time)
  const exchanges = focused === undefined ? records : [...records, ...members.flatMap((member) => {
    const id = member.header.id
    if (id === focused) return []
    const source = { id, title: memberTitle(member) }
    return (snapshots.members.get(id)?.snapshot?.activity ?? []).flatMap(item =>
      item.target === focused || item.senderSessionId === focused ? [{ ...item, source }] : [])
  })]
  return <div className={css.page}>
    {requested.map(row => <FamilyMemberEvidence key={row.header.id}
      id={row.header.id} revision={`${row.updatedAt}:${pricingRevision}:${snapshots.members.get(row.header.id)?.retry ?? 0}`}
      read={snapshots.read} publish={snapshots.publish} />)}
    <section className={css.card}>
      <div className={css.fleetLayout}>
        <div className={css.fleetToolbar}>
          <h3 className={css.fleetHeading}><IconFleetOutline16 size={16} />{t('agents')}</h3>
          <span className={css.fleetSettingsActions}>
            {fleetQuota === undefined ? null : <span className={css.muted}>
              {t('fleetUsage', { used: fleetQuota.active, max: (fleetQuota.override ?? fleetQuota.defaults).maxAgents })}
            </span>}
            <Pill active={focused === undefined} aria-pressed={focused === undefined}
              onClick={() => { focus() }}>{t('allAgents')}</Pill>
            {fleetSettings === undefined ? null : <Button data-fleet-action="open" size="sm" aria-pressed={settingsOpen}
              aria-label={t('fleetSettingsOpen')} icon={<IconSettingsOutline16 size={14} />}
              onClick={() => { setSettingsOpen(open => !open) }}>{t('fleetSettings')}</Button>}
          </span>
        </div>
        {tree.root === undefined ? <p className={css.muted}>{t('noItems')}</p>
          : <div className={css.fleetBoard} data-settings={settingsOpen ? 'open' : 'closed'}>
            <div className={css.topologyScroll}><ul className={css.topologyRoot}><FleetTree row={tree.root}
              childrenOf={tree.children} parentId={undefined} lead selected={sessionId} focused={focused}
              snapshots={snapshots.members} archived={archived} focus={focus} title={memberTitle}
              openSession={openSession} t={t} /></ul></div>
            {settingsOpen && fleetSettings !== undefined && rootId !== undefined
              ? fleetQuota === undefined
                ? <p role={fleetQuotaFailed ? 'alert' : 'status'}>{t(fleetQuotaFailed ? 'fleetSettingsError' : 'loading')}</p>
                : <FleetSettingsForm key={rootId} scope="session" sessionId={rootId} settings={fleetSettings}
                  observed={fleetQuota} onState={(state) => {
                    fleetQuotaVersion.current++
                    setFleetQuotaRecord({ root: rootId, state })
                  }} t={t} />
              : null}
          </div>}
      </div>
    </section>
    <FleetExchanges records={exchanges} members={members} title={memberTitle} focused={focused} t={t} />
    {loading ? <p role="status">{t('loading')}</p> : null}
    {failures.length === 0 ? null : <p role="alert" className={css.muted}>
      {t(focused === undefined || current !== undefined ? 'fleetPartial' : 'failed')}{' '}
      <Button size="sm" onClick={() => { snapshots.retry(failures) }}>{t('retry')}</Button>
    </p>}
    {current === undefined ? null : <Usage summary={current.summary} t={t} />}
    {focused === undefined || current === undefined || before === undefined ? null : <Button size="sm" disabled={archive.loading}
      onClick={() => { archive.load(focused, current, before) }}>{t('olderEvents')}</Button>}
    {focused === undefined || earlier === undefined ? null : <Button size="sm"
      onClick={() => { archive.reset(focused) }}>{t('refreshContext')}</Button>}
    {archive.failure !== undefined && archive.failure === focused ? <p role="alert">{t('failed')}</p> : null}
    {focused === undefined || current !== undefined ? <FleetRecords key={focused} records={records} t={t} /> : null}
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
