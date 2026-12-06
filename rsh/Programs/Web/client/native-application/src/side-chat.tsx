/** Compact Native conversation for a side Session in the main Session's workspace. */
import { useEffect, useRef, useState } from 'react'
import { SessionId } from '@redspark/rsh-session/types'
import type { NativeWorkspaceClient } from '@redspark/rsh-client-native-session/workspaces'
import type { NativeSideChatOwnerProps } from '@redspark/rsh-client-ui-sidebar-right/native'
import type { NativeLocaleSnapshot } from '@redspark/rsh-client-locale/native'
import type { SnapshotSelectorHook, TranslateNS } from '@redspark/rsh-client-ui-slots'
import { createSnapshotStore, type SnapshotStore } from '@redspark/rsh-client-store'
import {
  Button, ChatComposerButton, ChatComposerCard, ChatComposerSelect, ChatComposerToolbar, IconChatOutline16, IconPlusOutline16, StateDot,
} from '@redspark/rsh-client-ui-primitives'
import type { ConversationSnapshot, NativeConversationController } from './controller.ts'
import { HumanInteraction } from './human.tsx'
import { ModelPickerControl } from './model-controls.tsx'
import { NativeTranscript } from './native-transcript.tsx'
import css from './conversation.module.css'

type Translate = TranslateNS<'nativeApplication'>
type CreateSession = NativeWorkspaceClient['createWorkspaceSession']
type Seed = NonNullable<NativeSideChatOwnerProps['seed']>
type WorkspaceId = NonNullable<NativeSideChatOwnerProps['workspaceId']>

interface Picker {
  readonly ids: readonly SessionId[]
  readonly busy: boolean
  readonly failed: boolean
}

/** Parent-specific picker and creation state for the right panel. */
export type SideChatPickers = ReadonlyMap<SessionId, Picker>
const emptyPicker: Picker = { ids: [], busy: false, failed: false }

function sideSessionIds(parent: SessionId): SessionId[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`rsh.side-chats.${parent}`) ?? '[]')
    if (!Array.isArray(value)) return []
    return value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id !== parent).map(SessionId)
  } catch (error: unknown) {
    if (error instanceof SyntaxError || error instanceof DOMException) return []
    throw error
  }
}

function rememberSideSession(parent: SessionId, ids: readonly SessionId[]): void {
  try {
    localStorage.setItem(`rsh.side-chats.${parent}`, JSON.stringify(ids))
  } catch (error: unknown) {
    if (!(error instanceof DOMException)) throw error
  }
}

/** Picker actions retain a pending creation while other right-panel views are active. */
export interface SideChatPickerActions {
  readonly store: SnapshotStore<SideChatPickers>
  readonly load: (parent: SessionId) => void
  readonly select: (parent: SessionId, id: SessionId) => void
  readonly create: (parent: SessionId, workspaceId: WorkspaceId, seed: Seed | undefined, requiresContext: boolean) => Promise<void>
}

/** Retain side Session selection and in-flight creation for one Native Application installation.
 * @param actions - workspace creation and pending seed ownership from the Application.
 * @returns the observable picker and its actions.
 */
export function createSideChatPicker(actions: Pick<SideChatActions, 'create' | 'setDraft' | 'claimSeed' | 'finishSeed'>): SideChatPickerActions {
  const store = createSnapshotStore<SideChatPickers>(new Map())
  const get = (parent: SessionId): Picker => store.getSnapshot().get(parent) ?? emptyPicker
  const set = (parent: SessionId, picker: Picker): void => { store.set(new Map(store.getSnapshot()).set(parent, picker)) }
  const select = (parent: SessionId, id: SessionId): void => {
    const picker = get(parent)
    const ids = [id, ...picker.ids.filter(other => other !== id)]
    rememberSideSession(parent, ids)
    set(parent, { ...picker, ids, failed: false })
  }
  return {
    store, select,
    load: (parent) => {
      if (!store.getSnapshot().has(parent)) set(parent, { ...emptyPicker, ids: sideSessionIds(parent) })
    },
    async create(parent, workspaceId, seed, requiresContext) {
      const picker = get(parent)
      if (picker.busy) return
      const claimed = seed?.text !== undefined && actions.claimSeed(seed) ? seed : undefined
      if (requiresContext && claimed === undefined) return
      set(parent, { ...picker, busy: true, failed: false })
      let applied = false
      try {
        const { sessionId } = await actions.create(workspaceId)
        if (claimed?.text !== undefined) actions.setDraft(sessionId, claimed.text)
        select(parent, sessionId)
        applied = true
      } finally {
        if (claimed !== undefined) actions.finishSeed(claimed, applied)
        set(parent, { ...get(parent), busy: false, failed: !applied })
      }
    },
  }
}

/** Actions and retained UI state shared by the right-side conversation's mounts. */
export interface SideChatActions {
  readonly create: CreateSession
  readonly open: (id: SessionId, signal: AbortSignal) => Promise<boolean>
  readonly draft: (id: SessionId) => { readonly text: string } | undefined
  readonly setDraft: (id: SessionId, text: string) => void
  readonly clearDraft: (id: SessionId, expected: { readonly text: string }) => boolean
  readonly send: (id: SessionId, text: string) => Promise<boolean>
  readonly selectModel: (id: SessionId, selection: Parameters<NativeConversationController['selectModel']>[0]) => Promise<void>
  readonly refreshModelControls: (id: SessionId) => Promise<void>
  readonly cancel: () => void
  readonly answerHuman: NativeConversationController['answerHuman']
  readonly loadImage: NativeConversationController['image']
  readonly claimSeed: (seed: Seed) => boolean
  readonly finishSeed: (seed: Seed, applied: boolean) => void
}

/** Guard model-control mutations against a stale picker after side Session navigation. */
export function createSideChatModelActions(controller: Pick<NativeConversationController,
  'getSnapshot' | 'selectModel' | 'refreshModelControls'>): Pick<SideChatActions, 'selectModel' | 'refreshModelControls'> {
  return {
    selectModel: async (id, selection) => {
      if (controller.getSnapshot().selected === id) await controller.selectModel(selection)
    },
    refreshModelControls: async (id) => {
      if (controller.getSnapshot().selected === id) await controller.refreshModelControls()
    },
  }
}

/** Render one side chat and its parent-specific session picker.
 * @param props - parent Session, side Session projection, and actions from the Native Application.
 * @returns a compact Session transcript and composer.
 */
export function SideChat({
  sessionId: parent, workspaceId, seed, useConversation, useLocale, usePickers, picker, actions, t,
}: NativeSideChatOwnerProps & {
  readonly useConversation: SnapshotSelectorHook<ConversationSnapshot>
  readonly useLocale: SnapshotSelectorHook<NativeLocaleSnapshot>
  readonly usePickers: SnapshotSelectorHook<SideChatPickers>
  readonly picker: SideChatPickerActions
  readonly actions: SideChatActions
  readonly t: Translate
}) {
  const snapshot = useConversation(value => value)
  const locale = useLocale(value => value.locale)
  const row = usePickers(value => value.get(parent))
  const { ids: sessions, busy, failed } = row ?? emptyPicker
  const target = sessions[0]
  const [openFailed, setOpenFailed] = useState(false)
  const active = useRef(true)
  const attemptedSeed = useRef<Seed>()
  const targetRef = useRef(target)
  targetRef.current = target
  const scroll = useRef<HTMLDivElement>(null)
  const followEnd = useRef(true)
  const current = target !== undefined && target === snapshot.selected ? target : undefined
  const [draft, setDraft] = useState(() => target === undefined ? '' : actions.draft(target)?.text ?? '')

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  useEffect(() => { picker.load(parent) }, [parent, picker])

  useEffect(() => {
    if (target === undefined) return
    const request = new AbortController()
    setOpenFailed(false)
    setDraft(actions.draft(target)?.text ?? '')
    followEnd.current = true
    void actions.open(target, request.signal).then((opened) => {
      if (!request.signal.aborted && !opened) setOpenFailed(true)
    }, () => {
      if (!request.signal.aborted) setOpenFailed(true)
    })
    return () => { request.abort() }
  }, [actions, target])

  useEffect(() => {
    const view = scroll.current
    if (view !== null && followEnd.current) view.scrollTop = view.scrollHeight
  }, [current, snapshot.events, snapshot.liveText])

  function create(workspace: WorkspaceId, request?: Seed, requiresContext = false): void {
    void picker.create(parent, workspace, request, requiresContext).catch(() => { /* Picker reports the declined creation. */ })
  }

  useEffect(() => {
    if (row === undefined || busy) return
    if (target === undefined) {
      if (workspaceId === undefined) return
      if (seed?.text === undefined || attemptedSeed.current === seed) {
        if (!failed) create(workspaceId)
        return
      }
      attemptedSeed.current = seed
      create(workspaceId, seed, true)
      return
    }
    if (seed?.text === undefined || attemptedSeed.current === seed) return
    attemptedSeed.current = seed
    if (!actions.claimSeed(seed)) return
    const previous = actions.draft(target)?.text
    const next = previous === undefined ? seed.text : `${previous}\n\n${seed.text}`
    actions.setDraft(target, next)
    actions.finishSeed(seed, true)
    setDraft(next)
  })

  const ready = current !== undefined && snapshot.state === 'ready' && !busy && !openFailed
  const running = current !== undefined && (snapshot.state === 'sending' || snapshot.state === 'cancelling')
  const blank = ready && !snapshot.events.some(event => event.type === 'user/message')
  const labels = { code: { copyLabel: t('markdownCopy'), copiedLabel: t('markdownCopied') }, footnotes: t('markdownFootnotes') }
  const submit = (): void => {
    if (current === undefined || !ready || draft.trim() === '') return
    const attempt = actions.draft(current)
    if (attempt === undefined || !actions.clearDraft(current, attempt)) return
    setDraft('')
    const restore = (): void => {
      if (actions.draft(current) !== undefined) return
      actions.setDraft(current, attempt.text)
      if (active.current && targetRef.current === current) setDraft(attempt.text)
    }
    void actions.send(current, attempt.text).then((accepted) => { if (!accepted) restore() }, restore)
  }
  return <section className={css.sideChat} aria-label={t('sideChatTitle')}>
    <header className={css.sideChatHeader}>
      <div className={css.sideChatPicker}>
        <span className={css.sideChatIdentity} aria-hidden="true">
          {running ? <StateDot state="ongoing" /> : <IconChatOutline16 size={15} />}
        </span>
        {sessions.length === 0 ? <strong>{t('sideChatTitle')}</strong> : <>
          <ChatComposerSelect className={css.sideChatSelect} label={t('sideChatTitle')}
            value={target} disabled={busy || snapshot.state === 'loading' && snapshot.selected !== undefined}
            onChange={(event) => { picker.select(parent, SessionId(event.currentTarget.value)) }}>
            {sessions.map((id, index) => {
              const projection = snapshot.sessions.find(row => row.header.id === id)?.titleProjection
              return <option key={id} value={id}>
                {projection?.status === 'resolved' ? projection.title : t('sideChatNumber', { number: sessions.length - index })}
              </option>
            })}
          </ChatComposerSelect>
        </>}
      </div>
      <Button className={css.sideChatNew} icon={<IconPlusOutline16 size={14} />} variant="outline" size="sm"
        disabled={workspaceId === undefined || busy}
        onClick={workspaceId === undefined ? undefined : () => { create(workspaceId, seed) }}>
        {t('sideChatNew')}
      </Button>
    </header>
    <div className={css.sideChatTranscript} data-native-transcript-scroll ref={scroll} onScroll={(event) => {
      const view = event.currentTarget
      followEnd.current = view.scrollHeight - view.scrollTop - view.clientHeight < 36
    }}>
      {failed || openFailed ? <p role="alert">{t('sideChatUnavailable')}</p> : current === undefined || blank
        ? <div className={css.sideChatEmpty} role={blank ? undefined : 'status'}>
          <span className={css.sideChatEmptyIcon}><IconChatOutline16 size={21} /></span>
          <p>{t(blank ? 'sideChatEmpty' : workspaceId === undefined ? 'sideChatNoWorkspace' : 'sideChatLoading')}</p>
        </div>
        : <NativeTranscript snapshot={snapshot} sessionId={current} locale={locale} loadImage={actions.loadImage}
          markdownLabels={labels} imageGroupClassName={css.images} truncatedClassName={css.extra} t={t} renderSlot={() => null}
          compactContext activity={running ? t(snapshot.state === 'cancelling' ? 'cancelling' : 'sending') : undefined} />}
      {current !== undefined && snapshot.error !== undefined ? <p role="alert">{snapshot.error}</p> : null}
    </div>
    {current === undefined || snapshot.readOnly === true ? null : <div className={css.sideChatComposer}>
      {snapshot.human === undefined ? null : <HumanInteraction key={snapshot.human.id}
        answerHuman={actions.answerHuman} prompt={snapshot.human} disabled={snapshot.answeringHuman === true} locale={locale} />}
      <ChatComposerCard className={css.sideChatCard}>
        <textarea className={`${css.editor} ${css.sideChatEditor}`} aria-label={t('sideChatPrompt')}
          placeholder={t('sideChatPrompt')} value={draft} onChange={(event) => {
            const text = event.currentTarget.value
            setDraft(text)
            actions.setDraft(current, text)
          }} rows={2}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            submit()
          }} />
        <ChatComposerToolbar className={css.sideChatSubmit}>
          <ModelPickerControl key={current} snapshot={snapshot}
            selectModel={selection => actions.selectModel(current, selection)}
            refreshModelControls={() => actions.refreshModelControls(current)} t={t} />
          {running
            ? <ChatComposerButton className={css.sideChatAction} kind="stop" label={t('cancel')} disabled={snapshot.state === 'cancelling'} onClick={actions.cancel} />
            : <ChatComposerButton className={css.sideChatAction} kind="send" label={t('send')} disabled={!ready || draft.trim() === ''} onClick={submit} />}
        </ChatComposerToolbar>
      </ChatComposerCard>
    </div>}
  </section>
}
