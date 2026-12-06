/** Native Session details, projected from the selected roster row and durable history. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createSnapshotStore } from '@redspark/rsh-client-store'
import { resolveSlotLabel } from '@redspark/rsh-client-ui-slots'
import type { SessionEvent, SessionId } from '@redspark/rsh-session/types'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeSessionClient, NativeSourceControlClient, NativeWorkspaceFilesClient } from '@redspark/rsh-client-native-session/native'
import type { NativeWorkspace } from '@redspark/rsh-client-native-session/workspaces'
import {
  Button, IconBranchOutline16, IconBrowseOutline16, IconChatOutline16, IconChevronLeftOutline14, IconCloseOutline16,
  IconAgentMemberOutline16, IconContextInjectionOutline16, IconFolderOpenOutline16, Pill, SidebarPathBar, workspaceLabel,
} from '@redspark/rsh-client-ui-primitives'
import type { SnapshotSelectorHook, TranslateNS } from '@redspark/rsh-client-ui-slots'
import { childInspectionForWorkspace, type NativeConversationSnapshot } from '@redspark/rsh-client-ui-session/native'
import type {} from '@redspark/rsh-client-locale/native'
import type { LayoutInfo, MainPanelId } from '@redspark/rsh-client-ui-layout/native'
import type {} from '@redspark/rsh-client-ui-renderer/native'
import { NativeFilesPanel } from './native-files.tsx'
import { NativeChanges, NativeDiff } from './native-changes.tsx'
import { useWorkspaceSplitPreference } from './native-split.tsx'
import css from './native-ui.module.css'
import { en as rightbarEn, zh as rightbarZh, type NativeRightbarKey } from './locales.ts'

type NativeRightbarTranslate = TranslateNS<'nativeSidebarRight'>
type HistoryState =
  | { readonly sessionId: SessionId; readonly kind: 'loading' }
  | { readonly sessionId: SessionId; readonly kind: 'failed' }
  | { readonly sessionId: SessionId; readonly kind: 'ready'; readonly events: readonly SessionEvent[] }

declare module '@redspark/rsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    nativeSidebarRight: NativeRightbarKey
  }
}



interface HistorySummary {
  readonly turns: number
  readonly userMessages: number
  readonly assistantMessages: number
  readonly toolCalls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly latestRoute?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  readonly contextWindow?: number
}

function summarizeHistory(events: readonly SessionEvent[]): HistorySummary {
  let turns = 0
  let userMessages = 0
  let assistantMessages = 0
  let toolCalls = 0
  let inputTokens = 0
  let outputTokens = 0
  let latestRoute: HistorySummary['latestRoute']
  let contextWindow: number | undefined
  for (const event of events) {
    if (event.type === 'turn/start') turns += 1
    if (event.type === 'user/message') userMessages += 1
    if (event.type === 'tool/call') toolCalls += 1
    if (event.type === 'assistant/message') {
      assistantMessages += 1
      inputTokens += event.data.usage?.inputTokens ?? 0
      outputTokens += event.data.usage?.outputTokens ?? 0
    }
    if (event.type === 'request/header') {
      const { provider, model, reasoningEffort } = event.data.header.config
      latestRoute = { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
    }
    if (event.type === 'request/context') contextWindow = event.data.contextWindow
  }
  return {
    turns, userMessages, assistantMessages, toolCalls, inputTokens, outputTokens,
    ...(latestRoute === undefined ? {} : { latestRoute }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  }
}

function formatTime(value: number): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(value)
}

function DetailField({ label, value }: { label: string; value: string | number | undefined }): ReactNode {
  if (value === undefined) return null
  return <div className={css.field}><dt>{label}</dt><dd>{value}</dd></div>
}

function Overview({ snapshot, t }: { snapshot: NativeConversationSnapshot; t: NativeRightbarTranslate }): ReactNode {
  const header = snapshot.header
  if (header === undefined) return <p className={css.empty}>{t('noSession')}</p>
  const session = snapshot.sessions.find(item => item.header.id === header.id)
  const status = session === undefined ? undefined
    : session.running ? t('statusRunning')
      : session.completed ? t('statusCompleted')
        : session.blank ? t('statusBlank') : t('statusIdle')
  return (
    <div className={css.scroll}>
      {header.cwd === undefined ? null : <SidebarPathBar path={header.cwd} />}
      <section className={css.section}>
        <h3>{t('session')}</h3>
        <dl className={css.fields}>
          <DetailField label={t('sessionId')} value={header.id} />
          <DetailField label={t('status')} value={status} />
          <DetailField label={t('createdAt')} value={formatTime(header.createdAt)} />
          <DetailField label={t('lastActive')} value={session === undefined ? undefined : formatTime(session.updatedAt)} />
          <DetailField label={t('parentSession')} value={header.parentSession} />
          <DetailField label={t('agentPreset')} value={header.agentPreset} />
        </dl>
      </section>
    </div>
  )
}

function Activity({ history, snapshot, t }: {
  history: HistoryState | undefined
  snapshot: NativeConversationSnapshot
  t: NativeRightbarTranslate
}): ReactNode {
  const selected = snapshot.selected
  if (snapshot.header === undefined) return <p className={css.empty}>{t('noSession')}</p>
  const current = history?.sessionId === selected ? history : undefined
  if (current === undefined || current.kind === 'loading') return <p className={css.empty}>{t('loadingHistory')}</p>
  if (current.kind === 'failed') return <p className={css.empty}>{t('historyUnavailable')}</p>
  const summary = summarizeHistory(current.events)
  if (summary.turns === 0 && summary.userMessages === 0 && summary.assistantMessages === 0 && summary.toolCalls === 0) {
    return <p className={css.empty}>{t('noHistory')}</p>
  }
  return (
    <div className={css.scroll}>
      <section className={css.section}>
        <h3>{t('activity')}</h3>
        <p className={css.scope}>{t('activityScope')}</p>
        <dl className={css.fields}>
          <DetailField label={t('turns')} value={summary.turns} />
          <DetailField label={t('userMessages')} value={summary.userMessages} />
          <DetailField label={t('assistantMessages')} value={summary.assistantMessages} />
          <DetailField label={t('toolCalls')} value={summary.toolCalls} />
          <DetailField label={t('inputTokens')} value={summary.inputTokens} />
          <DetailField label={t('outputTokens')} value={summary.outputTokens} />
        </dl>
      </section>
      {summary.latestRoute === undefined ? null : (
        <section className={css.section}>
          <h3>{t('latestModel')}</h3>
          <dl className={css.fields}>
            <DetailField label={t('provider')} value={summary.latestRoute.provider} />
            <DetailField label={t('model')} value={summary.latestRoute.model} />
            <DetailField label={t('reasoningEffort')} value={summary.latestRoute.reasoningEffort} />
          </dl>
        </section>
      )}
      {summary.contextWindow === undefined ? null : (
        <section className={css.section}>
          <h3>{t('requestContext')}</h3>
          <dl className={css.fields}><DetailField label={t('contextWindow')} value={summary.contextWindow} /></dl>
        </section>
      )}
    </div>
  )
}

type DetailsSections = {
  (key: 'native.rightbar.section', owner: { readonly sessionId: SessionId }, options: { entryKey: string }): ReactNode
  (key: 'native.rightbar.side-chat', owner: NativeSideChatOwnerProps): ReactNode
}

/** Context and destination for the mounted side conversation. */
export interface NativeSideChatOwnerProps {
  readonly sessionId: SessionId
  readonly workspaceId: NativeWorkspace['workspaceId'] | undefined
  readonly seed: SideChatRequest | undefined
}

interface SideChatRequest {
  readonly sessionId: SessionId
  readonly revision: number
  readonly text: string | undefined
}

type Change = Parameters<NativeSourceControlClient['diff']>[1]
type DocumentInput = { readonly kind: 'file'; readonly path: string } | { readonly kind: 'diff'; readonly change: Change }
type WorkspaceDocument = DocumentInput & { readonly sessionId: SessionId; readonly cwd: string | undefined }
const documentPanel = 'workspace-document' as MainPanelId

declare module '@redspark/rsh-client-ui-slots' {
  interface SlotMap {
    /** Sections contributed by optional Native right-panel features. */
    'native.rightbar.section': { kind: 'keyed'; scope: 'root'; owner: { readonly sessionId: SessionId } }
    /** Side conversation contributed by the Native Application. */
    'native.rightbar.side-chat': { kind: 'single'; scope: 'root'; owner: NativeSideChatOwnerProps }
  }
}

type DetailsSectionLabel = { readonly key: string; readonly label: string }

function WorkspaceSectionButton({ label, icon, active, onClick }: {
  readonly label: string
  readonly icon: ReactNode
  readonly active: boolean
  readonly onClick: () => void
}) {
  return <Button className={css.sectionButton} icon={icon} variant="ghost" size="sm"
    aria-pressed={active} aria-label={label} title={label} onClick={onClick}>
    <span className={css.sectionText}>{label}</span>
  </Button>
}

function SessionDetails({ useConversation, useLayoutInfo, useExtraSections, useSideRequest, useHasSideChat,
  canShow, viewportWidth, present, readHistory, workspaceFiles, sourceControl, close, expand, ask, t, renderSlot }: {
  useConversation: SnapshotSelectorHook<NativeConversationSnapshot>
  useLayoutInfo: SnapshotSelectorHook<LayoutInfo>
  useExtraSections: SnapshotSelectorHook<readonly DetailsSectionLabel[]>
  useSideRequest: SnapshotSelectorHook<SideChatRequest | undefined>
  useHasSideChat: SnapshotSelectorHook<boolean>
  canShow: boolean
  viewportWidth: number
  present: (docked: boolean) => void
  readHistory: NativeSessionClient['history']
  workspaceFiles: NativeWorkspaceFilesClient | undefined
  sourceControl: NativeSourceControlClient | undefined
  close: () => void
  expand: (input: DocumentInput) => void
  ask: (seed?: string) => void
  t: NativeRightbarTranslate
  renderSlot: DetailsSections
}) {
  const snapshot = useConversation(value => value)
  const { rightbarShown: visible, rightbarFullscreen: fullscreen } = useLayoutInfo(value => value)
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    if (visible && fullscreen === canShow) present(canShow)
  }, [canShow, fullscreen, present, visible])
  useEffect(() => {
    const active = panel.current
    if (!visible || !fullscreen || active === null) return
    const previous = document.activeElement
    const frame = active.closest('[data-rightbar-fullscreen]')
    const behind = [...(frame?.querySelectorAll<HTMLElement>(':scope > [data-center-col], :scope > [data-sidebar-col]') ?? [])]
    const states = behind.map(element => element.inert)
    behind.forEach((element) => { element.inert = true })
    active.focus()
    return () => {
      behind.forEach((element, index) => { element.inert = states[index] === true })
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [fullscreen, visible])
  const available = useExtraSections(value => value)
  const request = useSideRequest(value => value)
  const hasSideChat = useHasSideChat(value => value)
  const sessionId = snapshot.selected
  const requestForSession = request?.sessionId === sessionId ? request : undefined
  const initialSection = workspaceFiles === undefined ? 'overview' : 'files'
  const [selected, setSection] = useState<string>(initialSection)
  const [sideParent, setSideParent] = useState<SessionId>()
  const [seen, setSeen] = useState<number>()
  if (requestForSession !== undefined && seen !== requestForSession.revision) {
    setSeen(requestForSession.revision)
    setSideParent(sessionId)
    setSection('sideChat')
  } else if (selected === 'sideChat' && sideParent !== sessionId) {
    setSection(initialSection)
  }
  const childEntry = available.find(entry => entry.key === 'childSessions')
  const showChildren = sessionId !== undefined && childEntry !== undefined
    && snapshot.sessions.some(({ header }) => header.origin === 'subagent' && header.parentSession === sessionId)
  const childInspection = snapshot.childInspection
  const addressedInspection = sessionId === undefined ? undefined
    : childInspectionForWorkspace(sessionId, snapshot.sessions, childInspection)
  const inspectedRevision = useRef<number>()
  useEffect(() => {
    if (!showChildren || addressedInspection === undefined
      || inspectedRevision.current === addressedInspection.revision) return
    inspectedRevision.current = addressedInspection.revision
    setSection('childSessions')
    present(canShow)
  }, [addressedInspection, canShow, present, showChildren])
  const extra = selected === 'childSessions' ? undefined : available.find(entry => entry.key === selected)
  const section = selected === 'overview' || selected === 'activity' || selected === 'files' || selected === 'preview'
    || selected === 'changes' && sourceControl !== undefined || selected === 'sideChat' && hasSideChat
    || selected === 'childSessions' && showChildren
    ? selected : extra === undefined || snapshot.selected === undefined ? 'overview' : undefined
  const details = section === 'overview' || section === 'activity' || extra !== undefined
  const [history, setHistory] = useState<HistoryState>()
  const [filesSplitRatio, setFilesSplitRatio] = useWorkspaceSplitPreference('files')
  const [changesSplitRatio, setChangesSplitRatio] = useWorkspaceSplitPreference('changes')
  const workspaceId = snapshot.sessions.find(row => row.header.id === sessionId)?.workspaceId
  const workspacePath = snapshot.header?.cwd
  const workspaceName = workspaceLabel(workspacePath)
  const fileSection = section === 'files' || section === 'preview'

  useEffect(() => {
    if (!visible || section !== 'activity' || sessionId === undefined) {
      setHistory(undefined)
      return undefined
    }
    const controller = new AbortController()
    let active = true
    setHistory({ sessionId, kind: 'loading' })
    void readHistory(sessionId, controller.signal).then(
      (result) => { if (active) setHistory({ sessionId, kind: 'ready', events: result.events }) },
      () => { if (active) setHistory({ sessionId, kind: 'failed' }) },
    )
    return () => { active = false; controller.abort() }
  }, [readHistory, section, sessionId, visible])

  return (
    <aside ref={panel} className={css.panel} aria-label={t('workspaceTools')} hidden={!visible} aria-hidden={!visible}
      style={fullscreen ? { width: viewportWidth } : undefined}
      role={fullscreen ? 'dialog' : undefined} aria-modal={fullscreen || undefined} tabIndex={fullscreen ? -1 : undefined}
      onKeyDown={(event) => { if (fullscreen && event.key === 'Escape' && !event.defaultPrevented) close() }}>
      <div className={css.chrome}>
        <header className={css.header}>
          <div className={css.headerIdentity}>
            <span className={css.headerIcon} aria-hidden="true"><IconBrowseOutline16 /></span>
            <h2>{t('workspaceTools')}</h2>
            {workspaceName ? <span className={css.workspaceName} title={workspacePath}>{workspaceName}</span> : null}
          </div>
          <Button className={css.close} icon={<IconCloseOutline16 size={14} />} variant="ghost" size="sm"
            onClick={close} aria-label={t('close')} title={t('close')} />
        </header>
        <div className={css.sections} role="group" aria-label={t('workspaceTools')}>
          {workspaceFiles === undefined ? null : <WorkspaceSectionButton label={t('files')} icon={<IconFolderOpenOutline16 />}
            active={fileSection} onClick={() => { setSection('files') }} />}
          {sourceControl === undefined ? null : <WorkspaceSectionButton label={t('changes')} icon={<IconBranchOutline16 />}
            active={section === 'changes'} onClick={() => { setSection('changes') }} />}
          {!hasSideChat || sessionId === undefined ? null : <WorkspaceSectionButton label={t('sideChat')} icon={<IconChatOutline16 />}
            active={section === 'sideChat'} onClick={() => { setSideParent(sessionId); setSection('sideChat') }} />}
          {!showChildren ? null : <WorkspaceSectionButton label={childEntry.label} icon={<IconAgentMemberOutline16 />}
            active={section === 'childSessions'} onClick={() => { setSection('childSessions') }} />}
          <WorkspaceSectionButton label={t('details')} icon={<IconContextInjectionOutline16 />}
            active={details} onClick={() => { setSection('overview') }} />
        </div>
      </div>
      {details ? <div className={css.detailSections} role="group" aria-label={t('sections')}>
        <Pill active={section === 'overview'} aria-pressed={section === 'overview'}
          onClick={() => { setSection('overview') }}>{t('overview')}</Pill>
        <Pill active={section === 'activity'} aria-pressed={section === 'activity'}
          onClick={() => { setSection('activity') }}>{t('activity')}</Pill>
        {sessionId === undefined ? null : available.filter(entry => entry.key !== 'childSessions').map(entry =>
          <Pill key={entry.key} active={extra?.key === entry.key} aria-pressed={extra?.key === entry.key}
            onClick={() => { setSection(entry.key) }}>{entry.label}</Pill>)}
      </div> : null}
      <div className={css.content}>
        {section === 'overview' ? <Overview snapshot={snapshot} t={t} /> : null}
        {extra === undefined || sessionId === undefined ? null : <div className={css.scroll}>
          {renderSlot('native.rightbar.section', { sessionId }, { entryKey: extra.key })}
        </div>}
        {section === 'activity' ? <Activity history={history} snapshot={snapshot} t={t} /> : null}
        {sourceControl === undefined || sessionId === undefined ? null
          : <NativeChanges key={`changes:${sessionId}`} sessionId={sessionId} service={sourceControl} ask={ask}
            expand={(change) => { expand({ kind: 'diff', change }) }} ratio={changesSplitRatio}
            onRatioChange={setChangesSplitRatio} active={visible && section === 'changes'} t={t} />}
        {visible && section === 'sideChat' && sessionId !== undefined ? renderSlot('native.rightbar.side-chat', {
          sessionId, workspaceId, seed: requestForSession,
        }) : null}
        {visible && section === 'childSessions' && sessionId !== undefined
          ? renderSlot('native.rightbar.section', { sessionId }, { entryKey: 'childSessions' }) : null}
        {workspaceFiles === undefined ? null : <NativeFilesPanel
          key={`files:${sessionId ?? 'no-session'}`}
          sessionId={sessionId}
          workspaceRoot={snapshot.header?.cwd}
          section={visible && fileSection ? section : 'overview'}
          service={workspaceFiles}
          expand={(path) => { expand({ kind: 'file', path }) }}
          ask={hasSideChat ? ask : undefined}
          splitRatio={filesSplitRatio}
          onSplitRatioChange={setFilesSplitRatio}
          t={t}
        />}
      </div>
    </aside>
  )
}

function DetailsAction({ useLayoutInfo, toggle, t }: {
  useLayoutInfo: SnapshotSelectorHook<LayoutInfo>
  toggle: () => void
  t: NativeRightbarTranslate
}) {
  const visible = useLayoutInfo(value => value.rightbarShown)
  return <>
    <Button icon={<span className={css.actionIcon} aria-hidden="true"><IconBrowseOutline16 size={15} /></span>}
      variant="outline" size="sm" aria-pressed={visible} onClick={toggle}>
      {t('workspaceTools')}
    </Button>
  </>
}

/** Native right surface over the selected Session's roster and history facts. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-client-ui-sidebar-right',
  targets: ['client'],
  requires: ['clientSlots', 'clientNativeLayout', 'clientNativeConversation', 'clientNativeSession', 'clientLocale'],
  optional: ['clientNativeWorkspaceFiles', 'clientNativeSourceControl'],
  provides: [],
  resolve: () => (context) => {
    const slots = context.require('clientSlots')
    const layout = context.require('clientNativeLayout')
    const controller = context.require('clientNativeConversation')
    const session = context.require('clientNativeSession')
    const workspaceFiles = context.optional('clientNativeWorkspaceFiles')
    const sourceControl = context.optional('clientNativeSourceControl')
    const readHistory: NativeSessionClient['history'] = (sessionId, signal) => session.history(sessionId, signal)
    const locale = context.require('clientLocale')
    context.own(locale.register('nativeSidebarRight', { en: rightbarEn, zh: rightbarZh }))
    const extraSections = createSnapshotStore<readonly DetailsSectionLabel[]>([])
    const sideRequest = createSnapshotStore<SideChatRequest | undefined>(undefined)
    const hasSideChat = createSnapshotStore(false)
    const document = createSnapshotStore<WorkspaceDocument | undefined>(undefined)
    const present = (docked: boolean): (void) => { layout.openRightbar(docked, !docked) }
    const openRightbar = () => {
      if (layout.isRightbarShown()) return
      layout.collapseNarrow()
      present(layout.layoutInfo.getSnapshot().viewportWidth >= 768)
    }
    const ask = (text?: string): (void) => {
      const sessionId = controller.getSnapshot().selected
      if (sessionId === undefined || !hasSideChat.getSnapshot()) return
      sideRequest.set({ sessionId, revision: (sideRequest.getSnapshot()?.revision ?? 0) + 1, text })
      openRightbar()
    }
    const expand = (input: DocumentInput): (void) => {
      const snapshot = controller.getSnapshot()
      if (snapshot.selected === undefined) return
      document.set({ ...input, sessionId: snapshot.selected, cwd: snapshot.header?.cwd })
      layout.selectPanel(documentPanel, true)
      if (layout.layoutInfo.getSnapshot().rightbarFullscreen) layout.closeRightbar()
    }
    const syncSideChat = () => { hasSideChat.set(slots.entries('native.rightbar.side-chat').length > 0) }
    context.own(slots.subscribe('native.rightbar.side-chat', syncSideChat))
    const syncSections = (): (void) => {
      const next = slots.entries('native.rightbar.section').flatMap(({ options }) => {
        const label = resolveSlotLabel(options.label)
        return options.key === undefined || label === undefined ? [] : [{ key: options.key, label }]
      })
      const current = extraSections.getSnapshot()
      if (next.length !== current.length || next.some((entry, index) =>
        entry.key !== current.at(index)?.key || entry.label !== current.at(index)?.label)) extraSections.set(next)
    }
    context.own(slots.subscribe('native.rightbar.section', syncSections))
    context.own(locale.subscribe(syncSections))
    context.effect(slots.inject('main', () => slots.register({ name: 'main', key: documentPanel, locale: 'nativeSidebarRight',
      inject: () => ({ hooks: { document, conversation: controller }, workspaceFiles, sourceControl, ask,
        close: () => { layout.selectPanel(null) } }),
    }, ({ useDocument, useConversation, workspaceFiles, sourceControl, ask, close, t }: {
      useDocument: SnapshotSelectorHook<WorkspaceDocument | undefined>
      useConversation: SnapshotSelectorHook<NativeConversationSnapshot>
      workspaceFiles: NativeWorkspaceFilesClient | undefined
      sourceControl: NativeSourceControlClient | undefined
      ask: (text: string) => void
      close: () => void
      t: NativeRightbarTranslate
    }) => {
      const selected = useConversation(value => value.selected)
      const current = useDocument(value => value)
      const open = current?.sessionId === selected ? current : undefined
      useEffect(() => { if (open === undefined) close() }, [close, open])
      return open === undefined ? null : <section className={css.expandedDocument}>
        <header className={css.expandedHeader}>
          <Button icon={<IconChevronLeftOutline14 />} variant="ghost" size="sm" onClick={close}>{t('backToConversation')}</Button>
        </header>
        {open.kind === 'file' && workspaceFiles !== undefined ? <NativeFilesPanel key={open.path}
          sessionId={open.sessionId} workspaceRoot={open.cwd} section="preview" initialPath={open.path}
          service={workspaceFiles} ask={ask} t={t} /> : null}
        {open.kind === 'diff' && sourceControl !== undefined ? <NativeDiff key={`${open.change.group}:${open.change.path}`}
          sessionId={open.sessionId} change={open.change} service={sourceControl} ask={ask} t={t} /> : null}
      </section>
    })))
    context.effect(slots.inject('rightbar', () => slots.register({ name: 'rightbar', locale: 'nativeSidebarRight',
      children: { 'native.rightbar.section': { kind: 'keyed', scope: 'root' }, 'native.rightbar.side-chat': { kind: 'single', scope: 'root' } },
      inject: () => ({
        hooks: { conversation: controller, layoutInfo: layout.layoutInfo, extraSections, sideRequest, hasSideChat },
        readHistory, workspaceFiles, sourceControl, expand, ask, present,
        close: () => { layout.closeRightbar() },
      }) },
    SessionDetails)))
    syncSideChat()
    context.effect(slots.inject('native.conversation.actions', () => slots.register({
      name: 'native.conversation.actions', id: 'native-workspace-tools', locale: 'nativeSidebarRight',
      inject: () => ({ hooks: { layoutInfo: layout.layoutInfo },
        toggle: () => { if (layout.isRightbarShown()) layout.closeRightbar(); else openRightbar() } }),
    }, DetailsAction)))
  },
}
