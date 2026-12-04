/** Management workspace for durable schedules over the Native Session client. */
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { NativeScheduleClient, NativeScheduleFrame, NativeScheduledJob, NativeSessionClient } from '@redspark/rsh-client-native-session/native'
import type { NativeScheduleDetail, NativeScheduleDraft, NativeScheduleOptions } from '@redspark/rsh-client-native-session/schedule-types'
import type { NativeLocaleSnapshot } from '@redspark/rsh-client-locale/native'
import type { SnapshotSelectorHook, TranslateNS } from '@redspark/rsh-client-ui-slots'
import { Button, IconClockOutline16 } from '@redspark/rsh-client-ui-primitives'
import { scheduleActions, type ScheduleAction } from './schedule-actions.ts'
import css from './schedule-manager.module.css'

type Translate = TranslateNS<'nativeSidebar'>
type Catalog = Awaited<ReturnType<NativeSessionClient['modelCatalog']>>
type SessionId = NativeScheduledJob['sessionId']
type Frequency = 'once' | 'daily' | 'weekdays' | 'weekly' | 'interval'
const frequencies = ['once', 'daily', 'weekdays', 'weekly', 'interval'] as const
const filters = ['all', 'active', 'paused', 'completed', 'failed'] as const
const beijingOffset = 8 * 3_600_000

function applyFrame(jobs: readonly NativeScheduledJob[], frame: NativeScheduleFrame): readonly NativeScheduledJob[] {
  switch (frame.type) {
    case 'baseline': return frame.jobs
    case 'remove': return jobs.filter(job => job.id !== frame.id)
    case 'upsert': return jobs.some(job => job.id === frame.job.id)
      ? jobs.map(job => job.id === frame.job.id ? frame.job : job) : [...jobs, frame.job]
  }
}

function formatTime(timestamp: number, locale: string, zone = 'UTC+08:00'): string {
  const offset = zone === 'UTC' ? 0 : (zone[3] === '-' ? -1 : 1)
    * (Number(zone.slice(4, 6)) * 60 + Number(zone.slice(7, 9)))
  const shifted = timestamp + offset * 60_000
  return Number.isFinite(shifted)
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(shifted) : '—'
}

function timing(job: NativeScheduledJob, locale: string, t: Translate): string {
  const [at = '', recurrence] = job.schedule.split('; every ')
  const values = { time: formatTime(Date.parse(at), locale, job.timeZone), zone: job.timeZone }
  if (job.calendar !== undefined) return `${t(`schedule.frequency.${job.calendar}`)} · ${values.time} (${values.zone})`
  if (recurrence === undefined) return t('schedule.once', values)
  const seconds = Number.parseInt(recurrence, 10)
  const interval = seconds % 3600 === 0 ? t('schedule.hours', { n: seconds / 3600 })
    : seconds % 60 === 0 ? t('schedule.minutes', { n: seconds / 60 }) : t('schedule.seconds', { n: seconds })
  return t('schedule.every', { ...values, interval })
}

function inputTime(at: string): string {
  const time = Date.parse(at)
  return Number.isFinite(time) ? new Date(time + beijingOffset).toISOString().slice(0, 19) : ''
}

function saveTime(value: string, original?: string): string {
  if (original !== undefined && inputTime(original) === value) return original
  const seconds = value.length === 16 ? `${value}:00` : value
  return `${seconds}+08:00`
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface ManagerProps {
  client: NativeScheduleClient
  close: () => void
  useLocale: SnapshotSelectorHook<NativeLocaleSnapshot>
  t: Translate
  modelCatalog?: NativeSessionClient['modelCatalog']
  openSession?: (id: SessionId) => Promise<void>
}

interface EditorProps {
  options: NativeScheduleOptions
  catalog: Catalog
  detail?: NativeScheduleDetail | undefined
  owner?: SessionId | undefined
  saving: boolean
  cancel: () => void
  submit: (owner: SessionId, draft: NativeScheduleDraft) => void
  t: Translate
}

interface EditorFields {
  title: string
  prompt: string
  at: string
  endAt: string
  owner: string
  delivery: 'agent' | 'reminder'
  frequency: Frequency
  interval: string
  model: string
  effort: string
}

function TaskEditor({ options, catalog, detail, owner, saving, cancel, submit, t }: EditorProps) {
  const initial = detail?.draft
  const now = Math.ceil((Date.now() + 60_000) / 60_000) * 60_000
  const [fields, setFields] = useState<EditorFields>({
    title: initial?.title ?? '', prompt: initial?.prompt ?? '', at: inputTime(initial?.at ?? new Date(now).toISOString()),
    endAt: initial?.endAt === undefined ? '' : inputTime(initial.endAt),
    owner: String(owner ?? options.owners[0]?.id ?? ''), delivery: initial?.delivery ?? 'agent',
    frequency: initial?.calendar ?? (initial?.everySeconds === undefined ? 'once' : 'interval'),
    interval: String(initial?.everySeconds ?? options.minEverySeconds),
    model: initial?.selection === undefined ? '' : JSON.stringify([initial.selection.provider, initial.selection.model]),
    effort: initial?.selection?.reasoningEffort ?? '',
  })
  const choices = catalog?.groups.flatMap(group => group.models.map(model => ({
    value: JSON.stringify([group.id, model.id]), label: `${model.name} · ${group.name}`, provider: group.id, model: model.id,
    efforts: model.reasoning?.efforts ?? [],
  }))) ?? []
  const model = choices.find(choice => choice.value === fields.model)
  const customModel = fields.model === '' || model !== undefined ? undefined : initial?.selection
  const edit = <K extends keyof typeof fields>(key: K, value: (typeof fields)[K]): void => {
    setFields(current => ({ ...current, [key]: value }))
  }
  const send = (event: FormEvent): void => {
    event.preventDefault()
    const planOwner = owner ?? options.owners.find(candidate => candidate.id === fields.owner)?.id
    if (planOwner === undefined || saving) return
    const everySeconds = fields.frequency === 'once' ? undefined : fields.frequency === 'interval' ? Number(fields.interval)
      : fields.frequency === 'weekly' ? 604800 : 86400
    const selection = fields.delivery === 'reminder' ? undefined : model === undefined ? customModel
      : { provider: model.provider, model: model.model, reasoningEffort: fields.effort || undefined }
    submit(planOwner, {
      title: fields.title, prompt: fields.prompt, at: saveTime(fields.at, initial?.at),
      endAt: fields.endAt === '' ? undefined : saveTime(fields.endAt, initial?.endAt), everySeconds,
      calendar: fields.frequency === 'once' || fields.frequency === 'interval' ? undefined : fields.frequency,
      delivery: fields.delivery, selection,
    })
  }
  return <form className={css.editor} onSubmit={send}>
    <h2>{t(detail === undefined ? 'schedule.create' : 'schedule.edit')}</h2>
    <label>{t('schedule.title')}<input required maxLength={200} value={fields.title}
      onChange={(event) => { edit('title', event.target.value) }} /></label>
    <label>{t('schedule.instructions')}<textarea required rows={5} maxLength={32000} value={fields.prompt}
      onChange={(event) => { edit('prompt', event.target.value) }} /></label>
    {owner === undefined && <label>{t('schedule.owner')}<select aria-label={t('schedule.owner')} value={fields.owner}
      onChange={(event) => { edit('owner', event.target.value) }}>
      {options.owners.map(item => <option value={item.id} key={item.id}>{item.workspace || item.id}
        {item.workspace && options.owners.some(other => other.id !== item.id && other.workspace === item.workspace)
          ? ` · ${item.id.slice(-8)}` : ''}</option>)}
    </select></label>}
    <fieldset><legend>{t('schedule.timing')}</legend>
      <label>{t('schedule.repeat')}<select aria-label={t('schedule.repeat')} value={fields.frequency}
        onChange={(event) => { edit('frequency', event.target.value as Frequency) }}>
        {frequencies.map(item => <option key={item} value={item}>{t(`schedule.frequency.${item}`)}</option>)}
      </select></label>
      <label>{t('schedule.start')}<input required type="datetime-local" step={1} value={fields.at}
        onChange={(event) => { edit('at', event.target.value) }} /></label>
      {fields.frequency === 'interval' && <label>{t('schedule.intervalSeconds')}
        <input required type="number" min={options.minEverySeconds} value={fields.interval}
          onChange={(event) => { edit('interval', event.target.value) }} /></label>}
      <label>{t('schedule.end')}<input type="datetime-local" step={1} value={fields.endAt}
        onChange={(event) => { edit('endAt', event.target.value) }} /></label>
      <p>{t('schedule.beijing')}</p>
    </fieldset>
    <fieldset><legend>{t('schedule.execution')}</legend>
      <label>{t('schedule.delivery')}<select aria-label={t('schedule.delivery')} value={fields.delivery}
        disabled={(detail?.runs.length ?? 0) > 0}
        onChange={(event) => { edit('delivery', event.target.value as 'agent' | 'reminder') }}>
        <option value="agent">{t('schedule.agent')}</option><option value="reminder">{t('schedule.reminder')}</option>
      </select></label>
      {fields.delivery === 'agent' && options.modelOverrides && <>
        <label>{t('schedule.model')}<select aria-label={t('schedule.model')} value={fields.model} onChange={(event) => {
          const value = event.target.value
          setFields(current => ({ ...current, model: value, effort: '' }))
        }}>
          <option value="">{t('schedule.modelDefault')}</option>
          {customModel !== undefined && <option value={fields.model}>{customModel.provider} / {customModel.model}</option>}
          {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select></label>
        {model !== undefined && model.efforts.length > 0 && <label>{t('schedule.effort')}<select aria-label={t('schedule.effort')} value={fields.effort}
          onChange={(event) => { edit('effort', event.target.value) }}>
          <option value="">{t('schedule.effortDefault')}</option>
          {model.efforts.map(effort => <option key={effort.id} value={effort.id}>{effort.name}</option>)}
        </select></label>}
      </>}
      <p>{t(fields.delivery === 'agent' ? 'schedule.localAgent' : 'schedule.localReminder')}</p>
    </fieldset>
    <div className={css.actions}>
      <Button variant="outline" disabled={saving} onClick={cancel}>{t('cancel')}</Button>
      <Button variant="primary" type="submit" disabled={saving || fields.owner === ''}>{t('schedule.save')}</Button>
    </div>
  </form>
}

/**
 * Follow committed plans and render their editor, settings, and retained runs.
 * @param props - Native client, route actions, and localized presentation.
 * @returns the schedule management panel.
 */
export function NativeScheduledTasksPanel({ client, close, useLocale, t, modelCatalog, openSession }: ManagerProps) {
  const locale = useLocale(snapshot => snapshot.locale)
  const [jobs, setJobs] = useState<readonly NativeScheduledJob[]>([])
  const [ready, setReady] = useState(false)
  const [feedError, setFeedError] = useState(false)
  const [reload, setReload] = useState(0)
  const [filter, setFilter] = useState<typeof filters[number]>('all')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string>()
  const [confirming, setConfirming] = useState<string>()
  const [failure, setFailure] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [editor, setEditor] = useState<'create' | 'edit'>()
  const [editTarget, setEditTarget] = useState<{ job: NativeScheduledJob; detail: NativeScheduleDetail }>()
  const [options, setOptions] = useState<NativeScheduleOptions>()
  const [models, setModels] = useState<Catalog>(null)
  const [detail, setDetail] = useState<{ id: string; value: NativeScheduleDetail }>()
  const [detailFailure, setDetailFailure] = useState<{ id: string; message: string }>()
  const manage = client.manage
  const visible = jobs.filter(job => (filter === 'all' || job.state === filter)
    && job.title.toLocaleLowerCase(locale).includes(query.trim().toLocaleLowerCase(locale)))
  const job = visible.find(item => item.id === picked) ?? visible[0]
  const selectedId = job?.id
  const controllable = job?.controllable === true
  const revision = job?.revision
  const lastRunAt = job?.lastRunAt
  const nextRunAt = job?.nextRunAt
  const state = job?.state
  const lastRunState = job?.lastRunState
  const currentDetail = detail?.id === selectedId ? detail?.value : undefined

  useEffect(() => {
    const controller = new AbortController()
    setFeedError(false)
    void (async () => {
      try {
        for await (const frame of client.follow(controller.signal)) {
          if (frame.type === 'baseline') setReady(true)
          setJobs(current => applyFrame(current, frame))
        }
      } catch {
        if (!controller.signal.aborted) setFeedError(true)
      }
    })()
    return () => { controller.abort() }
  }, [client, reload])

  useEffect(() => {
    if (manage === undefined) return
    const controller = new AbortController()
    void manage.options(controller.signal).then((value) => {
      if (!controller.signal.aborted) setOptions(value)
    }).catch((error: unknown) => { if (!controller.signal.aborted) setFailure(message(error)) })
    return () => { controller.abort() }
  }, [manage, reload])

  useEffect(() => {
    if (manage === undefined || selectedId === undefined || !controllable) return
    const controller = new AbortController()
    setDetailFailure(undefined)
    void manage.detail(selectedId, controller.signal).then((value) => {
      if (!controller.signal.aborted) setDetail({ id: selectedId, value })
    }).catch((error: unknown) => { if (!controller.signal.aborted) setDetailFailure({ id: selectedId, message: message(error) }) })
    return () => { controller.abort() }
  }, [manage, selectedId, controllable, revision, lastRunAt, nextRunAt, state, lastRunState, reload])

  useEffect(() => {
    if (editor === undefined || modelCatalog === undefined || options?.modelOverrides !== true) return
    const controller = new AbortController()
    void modelCatalog(controller.signal).then((value) => {
      if (!controller.signal.aborted) setModels(value)
    }).catch((error: unknown) => { if (!controller.signal.aborted) setFailure(message(error)) })
    return () => { controller.abort() }
  }, [editor, modelCatalog, options?.modelOverrides])

  const mutate = async (operation: () => Promise<void>): Promise<void> => {
    setSaving(true)
    setFailure(undefined)
    try { await operation() }
    catch (error: unknown) { setFailure(message(error)) }
    finally { setSaving(false) }
  }
  const control = (id: string, action: ScheduleAction): void => {
    if (action === 'delete' && confirming !== id) { setConfirming(id); return }
    setConfirming(undefined)
    void mutate(async () => { setJobs(await client[action](id)) })
  }
  const save = (owner: SessionId, draft: NativeScheduleDraft): void => {
    if (manage === undefined || editor === undefined || (editor === 'edit' && editTarget === undefined)) return
    void mutate(async () => {
      const id = editTarget !== undefined
        ? await manage.edit(editTarget.job.id, editTarget.detail.revision, draft) : await manage.create(owner, draft)
      setPicked(id)
      setFilter('all')
      setQuery('')
      setEditor(undefined)
      setEditTarget(undefined)
    })
  }
  const open = (id: SessionId): void => {
    if (openSession !== undefined) void mutate(async () => { await openSession(id) })
  }
  return <section className={css.manager} aria-labelledby="native-scheduled-tasks-title">
    <header className={css.header}>
      <span className={css.icon}><IconClockOutline16 size={22} /></span>
      <h1 id="native-scheduled-tasks-title">{t('scheduleAction')}</h1>
      <Button variant="outline" onClick={close}>{t('schedule.close')}</Button>
    </header>
    {failure !== undefined && <p role="alert" className={css.error}>{t('schedule.actionFailed', { reason: failure })}</p>}
    {feedError && <div className={css.error} role="alert">{t('schedule.error')} <button type="button"
      onClick={() => { setReload(value => value + 1) }}>{t('schedule.retry')}</button></div>}
    <div className={css.workspace}>
      <section className={css.list} aria-label={t('schedule.plans')}>
        <div className={css.listHeader}>
          <h2>{t('schedule.plans')} <span>{jobs.length}</span></h2>
          {manage !== undefined && <Button variant="primary" disabled={saving || editor !== undefined || !options?.owners.length}
            onClick={() => { setFailure(undefined); setEditor('create') }}>{t('schedule.create')}</Button>}
        </div>
        {manage !== undefined && options?.owners.length === 0 && <p className={css.muted}>{t('schedule.needsOwner')}</p>}
        <div className={css.filters}>
          <input type="search" aria-label={t('schedule.search')} placeholder={t('schedule.search')}
            disabled={editor !== undefined} value={query} onChange={(event) => { setQuery(event.target.value) }} />
          <select aria-label={t('schedule.filter')} disabled={editor !== undefined} value={filter}
            onChange={(event) => { setFilter(event.target.value as typeof filter) }}>
            {filters.map(item => <option value={item} key={item}>{t(`schedule.filter.${item}`)}</option>)}
          </select>
        </div>
        {!ready && !feedError && <p className={css.muted} role="status">{t('schedule.loading')}</p>}
        {ready && visible.length === 0 && <div className={css.empty}>
          <p>{t(jobs.length === 0 ? 'schedule.empty' : 'schedule.noMatches')}</p>
          {jobs.length === 0 && <p className={css.muted}>{t('schedule.emptyHint')}</p>}
        </div>}
        {visible.length > 0 && <ul className={css.rows}>{visible.map(item => <li key={item.id}>
          <button className={css.row} type="button" aria-label={item.title} aria-pressed={item.id === selectedId} disabled={editor !== undefined}
            onClick={() => { setPicked(item.id); setConfirming(undefined); setFailure(undefined) }}>
            <span className={css.dot} data-state={item.state} />
            <span className={css.rowCopy}><span>{item.title}</span><small>{item.nextRunAt === undefined
              ? t(`schedule.state.${item.state}`) : formatTime(item.nextRunAt, locale, item.timeZone)}</small></span>
          </button>
        </li>)}</ul>}
      </section>
      <section className={css.detail} aria-label={t('schedule.details')}>
        {editor !== undefined && options !== undefined ? <TaskEditor options={options} catalog={models}
          detail={editTarget?.detail} owner={editTarget?.job.sessionId}
          saving={saving} t={t} cancel={() => { setEditor(undefined); setEditTarget(undefined); setFailure(undefined) }} submit={save} />
          : job === undefined ? <div className={css.blank}>{t('schedule.selectPlan')}</div> : <>
            <div className={css.detailHeading}><h2>{job.title}</h2>
              <span className={css.badge} data-state={job.state}>{t(`schedule.state.${job.state}`)}</span></div>
            <p className={css.timing}>{timing(job, locale, t)}</p>
            <div className={css.next}><span>{t('schedule.nextRun')}</span><strong>{job.nextRunAt === undefined
              ? t('schedule.noNextRun') : formatTime(job.nextRunAt, locale, job.timeZone)}</strong></div>
            {currentDetail !== undefined && <><h3>{t('schedule.instructions')}</h3><p className={css.instructions}>{currentDetail.draft.prompt}</p>
              <dl className={css.specs}>
                <dt>{t('schedule.delivery')}</dt><dd>{t(job.delivery === 'reminder' ? 'schedule.reminder' : 'schedule.agent')}</dd>
                {job.delivery !== 'reminder' && <><dt>{t('schedule.model')}</dt><dd>{currentDetail.draft.selection === undefined
                  ? t('schedule.modelDefault') : `${currentDetail.draft.selection.model} · ${currentDetail.draft.selection.reasoningEffort ?? t('schedule.effortDefault')}`}</dd></>}
                {currentDetail.draft.endAt !== undefined && <><dt>{t('schedule.ends')}</dt>
                  <dd>{formatTime(Date.parse(currentDetail.draft.endAt), locale, job.timeZone)}</dd></>}
              </dl></>}
            <div className={css.actions}>
              {job.kind !== 'goal' && controllable && currentDetail !== undefined && options !== undefined
                && <Button variant="outline" disabled={saving} onClick={() => {
                  setFailure(undefined); setEditTarget({ job, detail: currentDetail }); setEditor('edit')
                }}>{t('schedule.edit')}</Button>}
              {scheduleActions(job).map(action => <Button key={action} variant="outline" disabled={saving}
                onClick={() => { control(job.id, action) }}>
                {t(action === 'delete' && confirming === job.id ? 'schedule.confirmDelete' : `schedule.${action}`)}
              </Button>)}
              {confirming === job.id && <Button variant="outline" disabled={saving} onClick={() => { setConfirming(undefined) }}>{t('cancel')}</Button>}
              {!controllable && openSession !== undefined && <Button variant="outline" disabled={saving}
                onClick={() => { open(job.sessionId) }}>{t('schedule.openOwner')}</Button>}
            </div>
            {!controllable && <p className={css.muted}>{t('schedule.notControllable')}</p>}
            {detailFailure?.id === job.id && <p className={css.error} role="alert">{detailFailure.message}</p>}
            {currentDetail !== undefined && <section className={css.history} aria-label={t('schedule.history')}>
              <h3>{t('schedule.history')}</h3>
              {currentDetail.runs.length === 0 && <p className={css.muted}>{t('schedule.noRuns')}</p>}
              {currentDetail.runs.map(run => <article className={css.run} key={run.id}>
                <div><strong>{t(`schedule.run.${run.state}`)}</strong>
                  <time dateTime={new Date(run.startedAt).toISOString()}>{formatTime(run.startedAt, locale, job.timeZone)}</time></div>
                {run.detail !== '' && <p>{run.detail}</p>}
                {run.sessionId !== null && run.state !== 'running' && openSession !== undefined && <Button variant="outline" disabled={saving}
                  onClick={() => {
                    if (run.sessionId === null) return
                    if (manage === undefined) open(run.sessionId)
                    else void mutate(async () => { await openSession(await manage.openRun(job.id, run.id)) })
                  }}>{t('schedule.openRun')}</Button>}
              </article>)}
            </section>}
          </>}
      </section>
    </div>
  </section>
}
