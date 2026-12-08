/** Native adapter from durable Session events to shared chat presentation. */
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { NativeWorkflowRunPanel, navigableWorkflowMembers, workflowRunsFromSessionEvents } from '@redspark/rsh-client-ui-workflow-run/native'
import { foldDeliverables, NativePresentedFiles, PresentedOpenController } from '@redspark/rsh-client-ui-deliverables/native'
import {
  ChatAssistantMessage, ChatContextMessage, ChatMessageActionMeta, ChatMessageActionRow, ChatMessageCopyAction,
  ChatReasoningDisclosure, ChatTranscript, ChatTurnActivity, ChatTurnGroup, ChatUserMessage, JsonBlock, MarkdownText,
} from '@redspark/rsh-client-ui-primitives'
import type { MarkdownLabels } from '@redspark/rsh-client-ui-primitives'
import type { PropsRenderSlots, TranslateNS } from '@redspark/rsh-client-ui-slots'
import { deriveEventMessage, isAppendSurfaceEvent } from '@redspark/rsh-session/surface'
import type { SessionEvent, SessionId } from '@redspark/rsh-session/types'
import type { NativeSessionImage } from '@redspark/rsh-client-native-session/native'
import type { ConversationSnapshot } from './controller.ts'
import { ToolCard, toolCardRecords } from './tool-cards.tsx'
import { NativeMessageImage } from './attachments.tsx'
import { foldNativeCommands, NativeCommandRow } from './command-row.tsx'
import type { NativeCommandRecord } from './command-row.tsx'
import css from './conversation.module.css'

type Translate = TranslateNS<'nativeApplication'>

interface NativeTurn {
  readonly key: string
  readonly turn: number | undefined
  readonly events: readonly SessionEvent[]
}

const TURNS_PER_BLOCK = 8
const ESTIMATED_ROW_HEIGHT = 72
const TURN_MARGIN = 24

type WatchTurn = (target: HTMLElement, show: () => void) => () => void
const TRANSCRIPT_SCROLL = '[data-native-transcript-scroll]'

function useWatchTurn(): WatchTurn {
  const observer = useRef<IntersectionObserver | undefined>(undefined)
  const pending = useRef(new Map<Element, () => void>())

  useEffect(() => () => {
    observer.current?.disconnect()
    observer.current = undefined
  }, [])

  return useCallback((target, show) => {
    if (typeof IntersectionObserver === 'undefined') {
      show()
      return () => {}
    }
    observer.current ??= new IntersectionObserver((entries, active) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const load = pending.current.get(entry.target)
        pending.current.delete(entry.target)
        active.unobserve(entry.target)
        load?.()
      }
    }, { root: target.closest(TRANSCRIPT_SCROLL), rootMargin: '320px 0px' })
    pending.current.set(target, show)
    observer.current.observe(target)
    return () => {
      pending.current.delete(target)
      observer.current?.unobserve(target)
    }
  }, [])
}

function DeferredTurns({ eager, watch, height, render }: {
  eager: boolean
  watch: WatchTurn
  height: number
  render: () => ReactNode
}) {
  const [loaded, setLoaded] = useState(eager)
  const placeholder = useRef<HTMLDivElement>(null)
  const pinnedScroll = useRef<{ viewport: HTMLElement; top: number } | undefined>(undefined)
  useEffect(() => {
    const target = placeholder.current
    if (target === null) return undefined
    return watch(target, () => {
      const viewport = target.closest<HTMLElement>(TRANSCRIPT_SCROLL)
      if (viewport !== null && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 1) {
        pinnedScroll.current = { viewport, top: viewport.scrollTop }
      }
      setLoaded(true)
    })
  }, [loaded, watch])
  useLayoutEffect(() => {
    const pin = pinnedScroll.current
    pinnedScroll.current = undefined
    if (pin !== undefined && Math.abs(pin.viewport.scrollTop - pin.top) < 1) {
      pin.viewport.scrollTop = pin.viewport.scrollHeight
    }
  }, [loaded])

  return loaded ? render() : <div aria-hidden ref={placeholder} style={{ height }} />
}

function eventTurn(event: SessionEvent): number | undefined {
  switch (event.type) {
    case 'turn/end':
    case 'step/start':
    case 'step/end':
    case 'assistant/message':
    case 'assistant/attempt':
    case 'tool/call':
    case 'tool/result':
      return event.data.turn
    default:
      return undefined
  }
}

function transcriptMessage(event: SessionEvent) {
  if (!isAppendSurfaceEvent(event) || event.type === 'tool/result') return null
  const message = deriveEventMessage(event)
  if (message === null || message.role === 'system') return null
  if (event.type === 'user/message' && event.data.source.kind === 'plugin'
    && event.data.source.plugin === 'native-time-context') return null
  return message
}

function contextSourceDetails(source: unknown): {
  role: 'inject' | 'recall'
  label: string
  summary: string | null
  form: string | undefined
} {
  const record = source as Record<string, unknown>
  const kind = String(record.kind)
  const names = record.references ?? record.changes
  const labels = Array.isArray(names) ? names.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return []
    const value = entry as Record<string, unknown>
    const label = value.label ?? value.path
    return typeof label === 'string' ? [label] : []
  }).join(', ') : ''
  return {
    role: kind === 'session-reference' ? 'recall' : 'inject',
    label: typeof record.plugin === 'string' ? record.plugin
      : typeof record.name === 'string' ? record.name : labels || kind,
    summary: typeof record.summary === 'string' ? record.summary : null,
    form: typeof record.form === 'string' ? record.form : undefined,
  }
}

/** Group consecutive rendered Session facts without reordering session-scope runs.
 * @param events - accepted live or restored Session events.
 * @param cards - root Tool presentations indexed by their call event sequence.
 * @param commands - command records indexed by the seq that renders them.
 * @returns ordered display segments; session-scope runs have no owning turn.
 */
export function groupNativeTranscriptEvents(
  events: readonly SessionEvent[],
  cards: ReadonlyMap<number, ReturnType<typeof toolCardRecords>[number]['block']>,
  commands: ReadonlyMap<number, NativeCommandRecord> = new Map(),
): readonly NativeTurn[] {
  const grouped: { key: string; turn: number | undefined; events: SessionEvent[] }[] = []
  let currentTurn: number | undefined
  for (const event of events) {
    if (event.type === 'turn/start') currentTurn = event.data.turn
    const turn = eventTurn(event) ?? currentTurn
    if (turn !== undefined) currentTurn = turn
    if (cards.has(event.seq) || commands.has(event.seq) || event.type === 'tool-workflow/run-start'
      || event.type === 'turn/end' && event.data.reason.kind === 'max-tokens'
      || transcriptMessage(event) !== null) {
      const previous = grouped.at(-1)
      if (turn !== undefined && previous?.turn === turn) previous.events.push(event)
      else grouped.push({ key: `${turn === undefined ? 'session' : `turn:${turn}`}:${event.seq}`, turn, events: [event] })
    }
    if (event.type === 'turn/end') currentTurn = undefined
  }
  return grouped
}

function transcriptFormats(locale: 'en' | 'zh') {
  const language = locale === 'zh' ? 'zh-CN' : 'en-US'
  return {
    count: new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }),
    time: new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  }
}

function formatDuration(ms: number, t: Translate): string {
  const seconds = ms / 1_000
  if (seconds < 60) return t('durationSeconds', { seconds: Math.round(seconds * 10) / 10 })
  const whole = Math.round(seconds)
  return t('durationMinutes', { minutes: Math.floor(whole / 60), seconds: whole % 60 })
}

function Message({ event, stepStartedAt, formats, t, sessionId, loadImage, markdownLabels, imageGroupClassName, renderSlot }: {
  event: SessionEvent
  stepStartedAt: number | undefined
  formats: ReturnType<typeof transcriptFormats>
  t: Translate
  sessionId: SessionId
  loadImage: (sessionId: SessionId, image: NativeSessionImage, signal: AbortSignal) => Promise<Blob>
  markdownLabels: MarkdownLabels
  imageGroupClassName: string | undefined
  renderSlot: PropsRenderSlots<'native.conversation.message.actions'>['renderSlot']
}) {
  const message = transcriptMessage(event)
  if (message === null) return null
  const content = message.content.filter(block => block.type !== 'tool-call')
  if (content.length === 0 && event.type !== 'assistant/message') return null
  if (message.role === 'user') {
    if (event.type === 'user/message' && event.data.source.kind !== 'user') {
      const source = contextSourceDetails(event.data.source)
      return <ChatContextMessage role={source.role}
        title={t(source.role === 'recall' ? 'contextRecall' : 'contextInjection')}
        source={source.label} summary={source.summary} bodyFormat={source.form}>
        {content.map((block, index) => block.type === 'text'
          ? <pre key={index}>{block.text}</pre>
          : <JsonBlock key={index} label={t('extraBlock')} payload={block}
            truncatedLabel={total => t('jsonTruncated', { total })} />)}
      </ChatContextMessage>
    }
    const text = content.filter(block => block.type === 'text').map(block => block.text).join('\n\n')
    const attachments = content.flatMap((block, index) => block.type === 'image'
      ? [<NativeMessageImage key={index} image={block.attachment} sessionId={sessionId} loadImage={loadImage} t={t} />]
      : [])
    const extra = content.filter(block => block.type !== 'image' && block.type !== 'text')
    return <ChatUserMessage eventSeq={event.seq}
      attachments={attachments.length === 0 ? undefined : <div className={imageGroupClassName}>{attachments}</div>}
      bubble={text.length === 0 ? undefined : text}
      summary={extra.length === 0 ? undefined : <JsonBlock label={t('extraBlock')} payload={extra}
        truncatedLabel={total => t('jsonTruncated', { total })} />} />
  }
  const text = content.filter(block => block.type === 'text').map(block => block.text).join('\n\n')
  const usage = event.type === 'assistant/message' ? event.data.usage : undefined
  const totalTokens = usage === undefined ? undefined
    : usage.totalTokens ?? usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  const tokenLabel = totalTokens === undefined ? undefined : t('tokenUsage', { count: formats.count.format(totalTokens) })
  const stats = [
    tokenLabel === undefined ? null : <ChatMessageActionMeta key="usage" label={tokenLabel}>{tokenLabel}</ChatMessageActionMeta>,
    event.type !== 'assistant/message' || stepStartedAt === undefined ? null
      : <ChatMessageActionMeta key="duration" label={t('durationLabel')}>
        {formatDuration(Math.max(0, event.time - stepStartedAt), t)}
      </ChatMessageActionMeta>,
    event.type !== 'assistant/message' ? null : <ChatMessageActionMeta key="time" label={t('timeLabel')}>
      {formats.time.format(event.time)}
    </ChatMessageActionMeta>,
  ]
  // A finalized assistant message may host contributed actions (message
  // feedback, and whatever else registers). The entry is addressed by the
  // durable message id, delivered through the owner props exactly as the
  // browser-side transcript does. An interrupted partial addresses no settled
  // message, so it contributes no actions — matching the browser transcript.
  //
  // The contributions sit beside the standard copy and metadata, never in
  // place of them: an empty slot (nobody registered, or nothing for this
  // message) leaves the original row exactly as it was.
  const messageId = event.type === 'assistant/message' && event.data.interrupted !== true
    ? event.data.message.id
    : undefined
  const contributed = messageId === undefined
    ? null
    : renderSlot('native.conversation.message.actions', { messageId })
  const actions = event.type === 'assistant/message' ? <ChatMessageActionRow>
    {text.length === 0 ? null : <ChatMessageCopyAction text={text} copyLabel={t('copy')} copiedLabel={t('copied')} />}
    {stats}
    {contributed}
  </ChatMessageActionRow> : undefined
  return <ChatAssistantMessage eventSeq={event.seq} actions={actions}>
    {content.map((block, index) => block.type === 'text'
      ? <MarkdownText key={index} text={block.text} labels={markdownLabels} />
      : block.type === 'reasoning'
        ? <ChatReasoningDisclosure key={index} text={block.text} title={t('reasoningDisclosure')} />
        : block.type === 'image'
          ? <NativeMessageImage key={index} image={block.attachment} sessionId={sessionId} loadImage={loadImage} t={t} />
          : <JsonBlock key={index} label={t('extraBlock')} payload={block}
            truncatedLabel={total => t('jsonTruncated', { total })} />)}
  </ChatAssistantMessage>
}

function compactContextRows(events: readonly SessionEvent[], rows: readonly ReactNode[], t: Translate): readonly ReactNode[] {
  const displayed: ReactNode[] = []
  let context: ReactNode[] = []
  let first = 0
  const flush = (): void => {
    if (context.length === 0) return
    if (context.length > 1) {
      displayed.push(<details className={css.sideChatContext} key={`context-${first}`}>
        <summary>{t('sideChatContext', { count: context.length })}</summary>
        <div>{context}</div>
      </details>)
    } else displayed.push(...context)
    context = []
  }
  events.forEach((event, index) => {
    if (event.type === 'user/message' && event.data.source.kind !== 'user') {
      if (context.length === 0) first = event.seq
      context.push(rows[index])
    } else {
      flush()
      displayed.push(rows[index])
    }
  })
  flush()
  return displayed
}

function navigableForRun(
  sessions: ConversationSnapshot['sessions'],
  phases: Parameters<typeof navigableWorkflowMembers>[0],
  parentId: SessionId,
): readonly SessionId[] {
  const byId = new Map(sessions.map(session => [session.header.id, session]))
  return navigableWorkflowMembers(phases, parentId, (childId) => {
    const item = byId.get(childId)
    if (item === undefined) return undefined
    return {
      ...item.header.origin === 'subagent' ? { origin: 'subagent' as const } : {},
      ...item.header.parentSession === undefined ? {} : { parentId: item.header.parentSession },
      running: item.running,
    }
  })
}

/** Render native turns, message metadata and the existing root Tool cards.
 * Workflow member rows open only when `openSession` is provided and the ordinary Session list proves the child eligible.
 * @param props - current Session events, image loader, locale-owned copy, and the optional child select callback.
 * @returns grouped Native transcript rows.
 */
export function NativeTranscript({
  snapshot, sessionId, locale, loadImage, t, markdownLabels, imageGroupClassName, truncatedClassName, activity, renderSlot,
  openSession, compactContext,
}: {
  snapshot: ConversationSnapshot
  sessionId: SessionId
  locale: 'en' | 'zh'
  loadImage: (sessionId: SessionId, image: NativeSessionImage, signal: AbortSignal) => Promise<Blob>
  t: Translate
  markdownLabels: MarkdownLabels
  imageGroupClassName: string | undefined
  truncatedClassName: string | undefined
  activity?: string | undefined
  /** Group consecutive context disclosures for the narrow transcript. */
  compactContext?: boolean
  renderSlot: PropsRenderSlots<'native.conversation.message.actions'>['renderSlot']
  /** Selects a child Session. Omitted keeps workflow members non-interactive. */
  openSession?: (id: SessionId) => void
}) {
  const workflows = useMemo(
    () => new Map(workflowRunsFromSessionEvents(snapshot.events).map(run => [run.seq, run.data])),
    [snapshot.events],
  )
  const cards = useMemo(() => new Map(toolCardRecords(snapshot.events).map(record => [record.seq, record.block])), [snapshot.events])
  const commands = useMemo(() => foldNativeCommands(snapshot.events), [snapshot.events])
  const turns = useMemo(() => groupNativeTranscriptEvents(snapshot.events, cards, commands),
    [snapshot.events, cards, commands])
  const deliverables = useMemo(() => new Map(foldDeliverables(snapshot.events).map(item => [item.turn, item.presented])), [snapshot.events])
  const presentedOpen = useState(() => new PresentedOpenController())[0]
  useEffect(() => () => { void presentedOpen.dispose() }, [presentedOpen])
  const stepStarts = useMemo(() => new Map(snapshot.events.flatMap(event =>
    event.type === 'step/start' ? [[`${event.data.turn}:${event.data.step}`, event.time] as const] : [])), [snapshot.events])
  const liveTurn = turns.at(-1)?.turn
  const watchTurn = useWatchTurn()
  const formats = useMemo(() => transcriptFormats(locale), [locale])
  const { sessions, header } = snapshot
  const cwd = header?.cwd
  const blocks = useMemo(() => {
    const result: { key: string; turns: readonly NativeTurn[]; height: number }[] = []
    for (let index = 0; index < turns.length; index += TURNS_PER_BLOCK) {
      const first = turns[index]
      if (first === undefined) break
      const items = turns.slice(index, index + TURNS_PER_BLOCK)
      result.push({
        key: first.key,
        turns: items,
        height: items.reduce((height, item) => height + item.events.length * ESTIMATED_ROW_HEIGHT + TURN_MARGIN, 0),
      })
    }
    return result
  }, [turns])

  const renderTurn = useCallback(({ key, turn, events }: NativeTurn) => {
    const rows = events.map((event) => {
      if (event.type === 'turn/end' && event.data.reason.kind === 'max-tokens') {
        return <div key={event.seq} className={css.outputLimit} role="status">
          <strong>{t('outputLimit')}</strong>
          <span>{t('outputLimitHint')}</span>
        </div>
      }
      const workflow = workflows.get(event.seq)
      if (workflow !== undefined) {
        const navigation = openSession === undefined ? {} : {
          navigable: navigableForRun(sessions, workflow.phases, sessionId),
          openSession,
        }
        return <NativeWorkflowRunPanel key={`${sessionId}:${event.seq}`} data={workflow} locale={locale} {...navigation} />
      }
      const card = cards.get(event.seq)
      if (card === undefined) {
        const command = commands.get(event.seq)
        if (command !== undefined) return <NativeCommandRow key={event.seq} record={command} t={t} />
      }
      return card === undefined
        ? <Message key={event.seq} event={event}
          stepStartedAt={event.type === 'assistant/message' ? stepStarts.get(`${event.data.turn}:${event.data.step}`) : undefined}
          formats={formats} t={t} sessionId={sessionId} loadImage={loadImage} markdownLabels={markdownLabels}
          imageGroupClassName={imageGroupClassName} renderSlot={renderSlot} />
        : <ToolCard key={event.seq} block={card} locale={locale} cwd={cwd}
          renderImages={images => <div className={imageGroupClassName}>
            {images.map(({ attachment }, index) => <NativeMessageImage key={`${attachment.attachmentId}:${index}`}
              image={attachment} sessionId={sessionId} loadImage={loadImage} t={t} />)}
          </div>} />
    })
    const displayed = compactContext ? compactContextRows(events, rows, t) : rows
    const itemKey = `${sessionId}:${key}`
    return turn === undefined
      ? <Fragment key={itemKey}>{displayed}</Fragment>
      : <ChatTurnGroup key={itemKey} turn={turn}>
        {displayed}
        <NativePresentedFiles sessionId={sessionId} files={deliverables.get(turn) ?? []}
          cwd={cwd} controller={presentedOpen} locale={locale} />
      </ChatTurnGroup>
  }, [cards, commands, compactContext, cwd, deliverables, formats, imageGroupClassName, loadImage, locale, markdownLabels,
    openSession, presentedOpen, renderSlot, sessionId, sessions, stepStarts, t, workflows])
  const historyRows = useMemo(() => blocks.map((block, index) => <DeferredTurns key={`${sessionId}:${block.key}`}
    eager={index >= blocks.length - 2} height={block.height} watch={watchTurn}
    render={() => block.turns.map(renderTurn)} />), [blocks, renderTurn, sessionId, watchTurn])

  return <ChatTranscript>
    {historyRows}
    {snapshot.liveText === undefined && activity === undefined ? null : <ChatTurnGroup turn={liveTurn ?? 0}>
      <ChatAssistantMessage streaming>
        {snapshot.liveText === undefined || snapshot.liveText.length === 0 ? <ChatTurnActivity>{activity ?? t('sending')}</ChatTurnActivity>
          : <MarkdownText text={snapshot.liveText} streaming labels={markdownLabels} />}
        {snapshot.liveTruncated === true ? <p className={truncatedClassName}>{t('truncated')}</p> : null}
      </ChatAssistantMessage>
    </ChatTurnGroup>}
  </ChatTranscript>
}
