/** Read-only transcripts for direct subagent children of one parent Session. */
import { useEffect, useMemo, useState } from 'react'
import type { NativeSessionClient, NativeSessionImage } from '@redspark/rsh-client-native-session/native'
import { StateDot, type MarkdownLabels } from '@redspark/rsh-client-ui-primitives'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import { SessionId, type SessionEvent, type SessionHeader } from '@redspark/rsh-session/types'
import type { ConversationSnapshot } from './controller.ts'
import { NativeTranscript } from './native-transcript.tsx'
import css from './child-transcripts.module.css'

type Translate = TranslateNS<'nativeApplication'>

interface LoadedChild {
  readonly childSessionId: SessionId
  readonly header: SessionHeader
  readonly events: readonly SessionEvent[]
  readonly inheritedEventCount: number
}

type ChildView =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'ready'; readonly loaded: LoadedChild }

function directChildren(rows: ConversationSnapshot['sessions'], parentSessionId: SessionId): ConversationSnapshot['sessions'] {
  return rows.filter(row => row.header.origin === 'subagent' && row.header.parentSession === parentSessionId)
}

function childTitle(row: ConversationSnapshot['sessions'][number], t: Translate): string {
  return row.titleProjection.status === 'resolved' ? row.titleProjection.title : t('untitledSession')
}

/**
 * Show addressed subagent history inside the parent workspace without composer or child navigation.
 * @param props.parentSessionId - parent whose direct subagent children are listed.
 * @param props.preferredChildId - child to select when this view is mounted.
 * @param props.rememberChild - records a child chosen in the selector.
 * @param props.rows - full Session index, including the parent and unrelated rows.
 * @param props.client - addressed history reader.
 * @param props.loadImage - image bytes for the selected child transcript.
 * @param props.locale - transcript locale.
 * @param props.t - native application copy.
 * @returns a compact selector and the selected child's read-only transcript.
 */
export function ChildTranscripts({
  parentSessionId, preferredChildId, rememberChild, rows, client, loadImage, locale, t,
}: {
  parentSessionId: SessionId
  preferredChildId?: SessionId | undefined
  rememberChild?: ((id: SessionId) => void) | undefined
  rows: ConversationSnapshot['sessions']
  client: Pick<NativeSessionClient, 'subagentHistory'>
  loadImage: (sessionId: SessionId, image: NativeSessionImage, signal: AbortSignal) => Promise<Blob>
  locale: 'en' | 'zh'
  t: Translate
}) {
  const children = useMemo(() => directChildren(rows, parentSessionId), [rows, parentSessionId])
  const [choice, setChoice] = useState<{ readonly parentSessionId: SessionId; readonly childSessionId: SessionId } | undefined>(
    preferredChildId === undefined ? undefined : { parentSessionId, childSessionId: preferredChildId },
  )
  const retained = choice?.parentSessionId === parentSessionId ? choice.childSessionId : preferredChildId
  const selectedId = children.some(row => row.header.id === retained) ? retained
    : children.some(row => row.header.id === preferredChildId) ? preferredChildId
      : children[0]?.header.id
  const selected = children.find(row => row.header.id === selectedId)
  const rosterStamp = selected === undefined ? '' : `${selected.updatedAt}:${selected.running}:${selected.completed}`
  const [view, setView] = useState<ChildView>({ status: 'loading' })
  const markdownLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('markdownCopy'), copiedLabel: t('markdownCopied') },
    footnotes: t('markdownFootnotes'),
  }), [locale, t])

  useEffect(() => {
    if (selectedId === undefined) return undefined
    const controller = new AbortController()
    const childSessionId = selectedId
    setView(current => current.status === 'ready' && current.loaded.childSessionId === childSessionId ? current : { status: 'loading' })
    void client.subagentHistory({ parentSessionId, childSessionId }, controller.signal).then((history) => {
      if (controller.signal.aborted) return
      setView({
        status: 'ready',
        loaded: {
          childSessionId,
          header: history.header,
          events: history.events,
          inheritedEventCount: history.inheritedEventCount,
        },
      })
    }).catch((error: unknown) => {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return
      setView({ status: 'unavailable' })
    })
    return () => { controller.abort() }
  }, [client, parentSessionId, rosterStamp, selectedId])

  if (children.length === 0) return <p className={css.empty} role="status">{t('childTranscriptsEmpty')}</p>

  const transcript = view.status === 'ready' && view.loaded.childSessionId === selectedId
    ? <NativeTranscript
      snapshot={{
        sessions: rows,
        selected: view.loaded.childSessionId,
        header: view.loaded.header,
        events: view.loaded.events,
        inheritedEventCount: view.loaded.inheritedEventCount,
        state: 'ready',
        readOnly: true,
      }}
      sessionId={view.loaded.childSessionId}
      locale={locale}
      loadImage={loadImage}
      t={t}
      markdownLabels={markdownLabels}
      imageGroupClassName={css.images}
      truncatedClassName={css.truncated}
      renderSlot={() => null}
      compactContext
    />
    : <p className={css.status} role={view.status === 'unavailable' ? 'alert' : 'status'}>
      {t(view.status === 'unavailable' ? 'childTranscriptUnavailable' : 'childTranscriptLoading')}
    </p>

  const selectedTitle = selected === undefined ? '' : childTitle(selected, t)
  return <section className={css.root} aria-label={t('childTranscripts')}>
    <div className={css.bar}>
      <label className={css.selector}>
        <span className={css.selectField}>
          <span className={css.selectValue} aria-hidden="true">{selectedTitle}</span>
          <select
            className={css.select}
            aria-label={t('childTranscripts')}
            value={selectedId}
            onChange={(event) => {
              const id = SessionId(event.currentTarget.value)
              setChoice({ parentSessionId, childSessionId: id })
              rememberChild?.(id)
            }}
          >
            {children.map(row => <option key={row.header.id} value={row.header.id}>{childTitle(row, t)}</option>)}
          </select>
        </span>
      </label>
      <div className={css.meta}>
        {selected?.running !== true ? null : <p className={css.running} role="status">
          <StateDot state="ongoing" size={10} />
          <span>{t('rowRunning')}</span>
        </p>}
        <p className={css.note}>
          <svg className={css.lock} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <rect x="2.25" y="5.2" width="7.5" height="5.15" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <path d="M3.9 5.2V3.7a2.1 2.1 0 0 1 4.2 0V5.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
          <span>{t('childTranscriptReadOnly')}</span>
        </p>
      </div>
    </div>
    <div className={css.transcript} data-native-transcript-scroll>{transcript}</div>
  </section>
}
