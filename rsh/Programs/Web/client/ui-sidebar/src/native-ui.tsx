/** Native navigation surface over the Session, layout, and schedule owners. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import {
  Button, DirectoryBrowser, IconClockOutline16, IconPersonalizationOutline16, IconProjectAddOutline16, Menu, Modal, Tooltip,
  ProjectRowItem, SearchResultItem, SessionNodeItem, WorkspaceSectionEmpty, WorkspaceSectionHeader, workspaceLabel,
} from '@redspark/rsh-client-ui-primitives'
import type { DirectoryBrowserListing, MenuEntry, SessionSearchRow, WorkspaceGroupRow } from '@redspark/rsh-client-ui-primitives'
import { resolveSlotLabel } from '@redspark/rsh-client-ui-slots'
import { createSnapshotStore } from '@redspark/rsh-client-store'
import type { HostObservable } from '@redspark/rsh-client-ui-slots'
import type {
  NativeScheduleClient, NativeScheduleFrame, NativeScheduledJob, NativeSessionClient, NativeSessionListItem, NativeSessionRpcError,
} from '@redspark/rsh-client-native-session/native'
import type {
  NativeDirectoryPickerClient, NativeWorkspace, NativeWorkspaceBaseline, NativeWorkspaceClient, NativeWorkspaceFrame,
}
  from '@redspark/rsh-client-native-session/workspaces'
import type {
  NativeConversationService, NativeConversationSnapshot, NativeSessionPresentation,
} from '@redspark/rsh-client-ui-session/native'
import type { MainPanelId } from '@redspark/rsh-client-ui-layout/native'
import type {
  InjectFace, PropsLocale, PropsRuntime, SnapshotSelectorHook, TranslateNS,
} from '@redspark/rsh-client-ui-slots'
import type { NativeLocaleSnapshot } from '@redspark/rsh-client-locale/native'
import type {} from '@redspark/rsh-client-ui-renderer/native'
import type {} from '@redspark/rsh-client-ui-layout/native'
import type {} from '@redspark/rsh-client-ui-session/native'
import type {} from '@redspark/rsh-client-native-session/native'
import type {} from '@redspark/rsh-client-locale/native'
import type { SidebarPanelMetadata, SidebarRootInjected } from './client/contract/slots.ts'
import { SidebarRoot } from './client/SidebarRoot.tsx'
import css from './client/SidebarRoot.module.css'
import { en as sidebarEn, zh as sidebarZh, type SidebarKey } from './client/locales.ts'
import { en as nativeSidebarEn, zh as nativeSidebarZh, type NativeSidebarKey } from './locales.ts'
import { scheduleActions, type ScheduleAction } from './schedule-actions.ts'

declare module '@redspark/rsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    sidebar: SidebarKey
    nativeSidebar: NativeSidebarKey
  }
}

type NativeSidebarTranslate = TranslateNS<'nativeSidebar'>
type NativeSessionId = Parameters<NativeConversationService['select']>[0]
type NativeWorkspaceId = NativeWorkspace['workspaceId']
type NativeSessionGroup = WorkspaceGroupRow<NativeWorkspaceId, NativeSessionId>
type NativeOrderDrag =
  | { kind: 'session'; workspaceId: NativeWorkspaceId; id: NativeSessionId; over?: { id: NativeSessionId; half: 'before' | 'after' } }
  | { kind: 'workspace'; id: NativeWorkspaceId; over?: { id: NativeWorkspaceId; half: 'before' | 'after' } }
interface NativeWorkspaceSnapshot extends NativeWorkspaceBaseline {
  readonly ready: boolean
}
type NativeWorkspacesInjected = {
  hooks: {
    conversation: NativeConversationService
    workspaceRegistry: HostObservable<NativeWorkspaceSnapshot>
    homeDirectory: HostObservable<string | undefined>
  }
  displayTitle: NativeSessionPresentation['displayTitle']
  admitSession: (id: NativeSessionId, trust?: boolean) => Promise<void>
  selectSession: NativeConversationService['select']
  deselectSession: NativeConversationService['deselect']
  beginNavigation: NativeConversationService['beginNavigation']
  isCurrentNavigation: NativeConversationService['isCurrentNavigation']
  renameTitle: (id: Parameters<NativeConversationService['renameTitle']>[0], title: string) => Promise<boolean>
  refreshTitle: NativeConversationService['refreshTitle']
  searchSessions: NativeSessionClient['search']
  archiveSession: NativeSessionClient['archive']
  selectWorkspace: (id: NativeWorkspaceId, trust?: boolean) => Promise<void>
  listDirectory: (path?: string, signal?: AbortSignal) => Promise<DirectoryBrowserListing>
  createDirectory: NativeDirectoryPickerClient['createDirectory']
  createWorkspace: (path: string, trust?: boolean) => Promise<void>
  renameWorkspace: NativeWorkspaceClient['rename']
  reorderWorkspace: NativeWorkspaceClient['reorder']
  reorderSession: NativeWorkspaceClient['reorderSession']
  deleteWorkspace: NativeWorkspaceClient['delete']
  collapseNarrow: () => void
  toggleSidebar: () => void
}
type NativeWorkspacesProps = PropsRuntime<'sidebar.workspaces'> & InjectFace<NativeWorkspacesInjected> & PropsLocale<'nativeSidebar'>

function groupNativeSessions(
  sessions: NativeConversationSnapshot['sessions'],
  registry: NativeWorkspaceSnapshot,
  selected: NativeConversationSnapshot['selected'],
  displayTitle: NativeSessionPresentation['displayTitle'],
  collapsedGroups: ReadonlySet<string>,
  order: 'updated' | 'manual',
  groupBy: 'workspace' | 'flat',
  t: NativeSidebarTranslate,
): NativeSessionGroup[] {
  const archived = new Set(registry.archivedSessionIds)
  const visible = sessions.filter(session => !archived.has(session.header.id)
    && (!session.blank || session.header.id === selected))
  const workspaceIds = new Set(registry.workspaces.map(workspace => workspace.workspaceId))
  const rows = (items: readonly NativeSessionListItem[], workspace?: NativeWorkspace): NativeSessionGroup['sessions'] => {
    const ordered = [...items]
    if (order === 'updated') ordered.sort((left, right) => right.updatedAt - left.updatedAt)
    else if (workspace !== undefined) {
      const position = new Map(workspace.sessionIds.map((id, index) => [id, index]))
      ordered.sort((left, right) => (position.get(left.header.id) ?? Number.MAX_SAFE_INTEGER)
        - (position.get(right.header.id) ?? Number.MAX_SAFE_INTEGER) || left.header.createdAt - right.header.createdAt)
    } else ordered.sort((left, right) => right.header.createdAt - left.header.createdAt)
    return ordered.map(session => ({
      id: session.header.id,
      title: displayTitle(session),
      blank: session.blank,
      ...(session.pendingInteraction === undefined ? {} : { pendingInteraction: session.pendingInteraction.kind }),
      running: session.running,
      runningSubagentCount: session.runningSubagentCount,
      completed: session.completed,
      hasActiveSchedule: session.hasActiveSchedule,
      updatedAt: session.updatedAt,
    }))
  }
  const groups: NativeSessionGroup[] = registry.workspaces.map((workspace) => {
    const key = workspace.workspaceId
    const children = rows(visible.filter(session => session.workspaceId === key), workspace)
    return {
      key,
      workspaceId: key,
      cwd: workspace.path,
      createdAt: new Date(workspace.createdAt).getTime(),
      label: workspace.title,
      sessionCount: children.length,
      expanded: !collapsedGroups.has(key),
      containsCurrent: children.some(session => session.id === selected),
      sessions: children,
    }
  })
  const ungrouped = visible.filter(session => session.workspaceId === undefined || !workspaceIds.has(session.workspaceId))
  if (ungrouped.length > 0) {
    const children = rows(ungrouped)
    groups.push({
      key: 'ungrouped', workspaceId: undefined, cwd: undefined, createdAt: undefined,
      label: t('group.ungrouped'), sessionCount: children.length, expanded: !collapsedGroups.has('ungrouped'),
      containsCurrent: children.some(session => session.id === selected), sessions: children,
    })
  }
  if (groupBy === 'flat') {
    const sessions = groups.flatMap(group => group.sessions)
    if (sessions.length === 0) return []
    if (order === 'updated') sessions.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
    return [{
      key: 'flat', workspaceId: undefined, cwd: undefined, createdAt: undefined, label: t('sessions'),
      sessionCount: sessions.length, expanded: true, containsCurrent: sessions.some(session => session.id === selected),
      sessions,
    }]
  }
  return groups
}

type NativeSearchState = {
  query: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  items: readonly SessionSearchRow<NativeSessionId>[]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Match native RPC refusals by code: a source run can load a second NativeSessionRpcError class, so instanceof is unreliable. */
function rpcRefusal(error: unknown, code: string): Partial<NativeSessionRpcError> | undefined {
  const refusal = error as Partial<NativeSessionRpcError> | null | undefined
  return refusal?.code === code ? refusal : undefined
}

const SEARCH_DEBOUNCE_MS = 250
// The first Workspace baseline normally arrives at once; past this, admission reports instead of waiting forever.
const WORKSPACE_BASELINE_TIMEOUT_MS = 15_000

function NativeSessionBrowser({
  wide, useConversation, useWorkspaceRegistry, displayTitle, admitSession, selectSession, deselectSession,
  beginNavigation, isCurrentNavigation,
  renameTitle, refreshTitle,
  searchSessions, archiveSession, selectWorkspace, useHomeDirectory, listDirectory, createDirectory, createWorkspace,
  renameWorkspace, deleteWorkspace, reorderWorkspace, reorderSession, collapseNarrow, toggleSidebar, t,
}: {
  wide: boolean
  useConversation: SnapshotSelectorHook<NativeConversationSnapshot>
  useWorkspaceRegistry: SnapshotSelectorHook<NativeWorkspaceSnapshot>
  displayTitle: NativeSessionPresentation['displayTitle']
  admitSession: (id: NativeSessionId, trust?: boolean) => Promise<void>
  selectSession: NativeConversationService['select']
  deselectSession: NativeConversationService['deselect']
  beginNavigation: NativeConversationService['beginNavigation']
  isCurrentNavigation: NativeConversationService['isCurrentNavigation']
  renameTitle: (id: NativeSessionId, title: string) => Promise<boolean>
  refreshTitle: NativeConversationService['refreshTitle']
  searchSessions: NativeSessionClient['search']
  archiveSession: NativeSessionClient['archive']
  selectWorkspace: (id: NativeWorkspaceId, trust?: boolean) => Promise<void>
  useHomeDirectory: SnapshotSelectorHook<string | undefined>
  listDirectory: (path?: string, signal?: AbortSignal) => Promise<DirectoryBrowserListing>
  createDirectory: NativeDirectoryPickerClient['createDirectory']
  createWorkspace: (path: string, trust?: boolean) => Promise<void>
  renameWorkspace: NativeWorkspaceClient['rename']
  reorderWorkspace: NativeWorkspaceClient['reorder']
  reorderSession: NativeWorkspaceClient['reorderSession']
  deleteWorkspace: NativeWorkspaceClient['delete']
  collapseNarrow: () => void
  toggleSidebar: () => void
  t: NativeSidebarTranslate
}) {
  const snapshot = useConversation(value => value)
  const registry = useWorkspaceRegistry(value => value)
  const homeDirectory = useHomeDirectory(value => value)
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [editingId, setEditingId] = useState<NativeSessionId>()
  const [pendingSessionId, setPendingSessionId] = useState<NativeSessionId>()
  const [titleDraft, setTitleDraft] = useState('')
  const [editingWorkspaceId, setEditingWorkspaceId] = useState<NativeWorkspaceId>()
  const [workspaceTitleDraft, setWorkspaceTitleDraft] = useState('')
  const [workspaceDeleteTarget, setWorkspaceDeleteTarget] = useState<{ id: NativeWorkspaceId; title: string }>()
  const [workspaceDeletePending, setWorkspaceDeletePending] = useState(false)
  const [workspaceDeleteError, setWorkspaceDeleteError] = useState<string>()
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [query, setQuery] = useState('')
  const ordering = useRef(false)
  const [orderingPending, setOrderingPending] = useState(false)
  const [order, setOrder] = useState<'updated' | 'manual'>('updated')
  const [groupBy, setGroupBy] = useState<'workspace' | 'flat'>('workspace')
  const [drag, setDrag] = useState<NativeOrderDrag>()
  const [viewOptionsOpen, setViewOptionsOpen] = useState(false)
  const [directoryPickerOpen, setDirectoryPickerOpen] = useState(false)
  const [directoryPickerBusy, setDirectoryPickerBusy] = useState(false)
  const [directoryPickerError, setDirectoryPickerError] = useState<string>()
  const [workspaceTrustPrompt, setWorkspaceTrustPrompt] = useState<{ path: string; retry: () => Promise<void> }>()
  const [workspaceTrustPending, setWorkspaceTrustPending] = useState(false)
  const [actionError, setActionError] = useState<string>()
  const [searchState, setSearchState] = useState<NativeSearchState>({ query: '', status: 'idle', items: [] })
  const treeRef = useRef<HTMLElement | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const groups = useMemo(() => groupNativeSessions(
    snapshot.sessions, registry, snapshot.selected, displayTitle, collapsedGroups, order, groupBy, t,
  ), [snapshot.sessions, registry, snapshot.selected, displayTitle, collapsedGroups, order, groupBy, t])
  const visibleIds = useMemo(() => groups.flatMap(group => group.expanded ? group.sessions.map(session => session.id) : []), [groups])
  const sessionItems = useMemo(() => new Map(snapshot.sessions.map(item => [item.header.id, item])), [snapshot.sessions])
  const workspaceItems = useMemo(() => new Map(registry.workspaces.map(item => [item.workspaceId, item])), [registry.workspaces])
  const archived = useMemo(() => new Set(registry.archivedSessionIds), [registry.archivedSessionIds])
  const openRequest = useRef<{ id: NativeSessionId; settled: boolean; navigation: number }>()
  // Admission completes asynchronously, so it reads the conversation as of now rather than as of the click.
  const live = useRef(snapshot)
  live.current = snapshot
  const selectionOrder = useRef<{ id: NativeSessionId; ids: readonly NativeSessionId[] }>()
  const searchQuery = query.trim()
  useEffect(() => {
    if (snapshot.state === 'loading' || snapshot.state === 'closed') return
    const pending = pendingSessionId
    if (pending !== undefined) setPendingSessionId(undefined)
    if (snapshot.selected === undefined || !archived.has(snapshot.selected)) {
      if (pending !== undefined && pending !== snapshot.selected) admitAndSelect(pending)
      return
    }
    // A generating or approval-waiting Session is detached, not awaited: its Host turn keeps running.
    // A queued click or an open still in admission wins over the neighbouring row.
    const lastOrder = selectionOrder.current
    const request = openRequest.current
    let nextId = pending ?? (request?.settled === false && isCurrentNavigation(request.navigation) ? request.id : undefined)
    if (nextId === undefined && lastOrder?.id === snapshot.selected) {
      const index = lastOrder.ids.indexOf(snapshot.selected)
      nextId = lastOrder.ids.slice(index + 1).find(id => visibleIds.includes(id))
        ?? lastOrder.ids.slice(0, index).reverse().find(id => visibleIds.includes(id))
    }
    void deselectSession().then(() => {
      if (nextId !== undefined) admitAndSelect(nextId)
    }, (error: unknown) => { setActionError(errorMessage(error)) })
  }, [snapshot.state, snapshot.selected, pendingSessionId, selectSession, deselectSession,
    archived, visibleIds, isCurrentNavigation])
  useEffect(() => {
    if (snapshot.selected !== undefined && visibleIds.includes(snapshot.selected)) {
      selectionOrder.current = { id: snapshot.selected, ids: visibleIds }
    }
  }, [snapshot.selected, visibleIds])
  useEffect(() => {
    if (wide && searchExpanded) searchInput.current?.focus({ preventScroll: true })
  }, [wide, searchExpanded])
  useEffect(() => {
    if (!searchExpanded || searchQuery === '') {
      setSearchState({ query: searchQuery, status: 'idle', items: [] })
      return
    }
    const request = new AbortController()
    setSearchState({ query: searchQuery, status: 'loading', items: [] })
    const timer = window.setTimeout(() => {
      void searchSessions(searchQuery, undefined, request.signal).then((page) => {
        if (request.signal.aborted) return
        const items = page.items.filter(item => !archived.has(item.sessionId)).map((item) => {
          const session = sessionItems.get(item.sessionId)
          const workspace = item.workspaceId === undefined ? undefined : workspaceItems.get(item.workspaceId)
          return {
            id: item.sessionId,
            title: item.title,
            workspace: workspace?.title ?? (item.cwd === undefined ? t('group.ungrouped') : workspaceLabel(item.cwd)),
            ...(item.snippet === undefined ? {} : { snippet: item.snippet }),
            ...(session?.pendingInteraction === undefined ? {} : { pendingInteraction: session.pendingInteraction.kind }),
            running: session?.running ?? false,
            runningSubagentCount: session?.runningSubagentCount ?? 0,
            completed: session?.completed ?? false,
            hasActiveSchedule: session?.hasActiveSchedule ?? false,
          }
        })
        setSearchState({ query: searchQuery, status: 'ready', items })
      }).catch(() => {
        if (!request.signal.aborted) setSearchState({ query: searchQuery, status: 'error', items: [] })
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => { window.clearTimeout(timer); request.abort() }
  }, [searchExpanded, searchQuery, searchSessions, archived, sessionItems, workspaceItems, t])
  const runAction = (action: () => Promise<unknown>): void => {
    void action().catch((error: unknown) => { setActionError(errorMessage(error)) })
  }
  const workspaceError = (error: unknown): string =>
    error instanceof DOMException && error.name === 'TimeoutError' ? t('workspaceListTimeout')
      : rpcRefusal(error, 'native/workspace-forbidden') === undefined ? errorMessage(error) : t('workspaceForbidden')
  const admitAndSelect = (id: NativeSessionId): void => {
    const navigation = beginNavigation()
    const request = { id, settled: false, navigation }
    openRequest.current = request
    const from = live.current.selected
    // A later open or any other navigation during admission makes this request stale.
    const current = (): boolean => openRequest.current === request && live.current.selected === from
      && isCurrentNavigation(navigation)
    const open = async (trust?: boolean): Promise<void> => {
      await admitSession(id, trust)
      if (!current()) {
        if (openRequest.current === request) openRequest.current = undefined
        return
      }
      request.settled = true
      if (live.current.state === 'loading') setPendingSessionId(id)
      else await selectSession(id)
    }
    setActionError(undefined)
    void open().catch((error: unknown) => {
      if (!current()) {
        if (openRequest.current === request) openRequest.current = undefined
        return
      }
      // A trust prompt or a final failure ends this open: an archive must fall back to the neighbouring row.
      request.settled = true
      if (!requestWorkspaceTrust(error, async () => { if (current()) await open(true) })) setActionError(workspaceError(error))
    })
  }
  const openSession = (id: NativeSessionId): void => {
    openRequest.current = undefined
    collapseNarrow()
    if (snapshot.state === 'loading') {
      setPendingSessionId(id)
      return
    }
    if (id === snapshot.selected) return
    admitAndSelect(id)
  }
  const requestWorkspaceTrust = (error: unknown, retry: (path: string) => Promise<void>): boolean => {
    const details = rpcRefusal(error, 'native/workspace-untrusted')?.details
    const path = details !== undefined && 'path' in details ? details.path : undefined
    if (typeof path !== 'string') return false
    setDirectoryPickerOpen(false)
    setWorkspaceTrustPrompt({ path, retry: () => retry(path) })
    return true
  }
  const runWorkspaceAction = (action: (trust?: boolean) => Promise<void>): void => {
    setActionError(undefined)
    void action().catch((error: unknown) => {
      if (!requestWorkspaceTrust(error, () => action(true))) setActionError(workspaceError(error))
    })
  }
  const confirmWorkspaceTrust = (): void => {
    if (workspaceTrustPrompt === undefined || workspaceTrustPending) return
    setWorkspaceTrustPending(true)
    void workspaceTrustPrompt.retry().then(() => {
      setWorkspaceTrustPrompt(undefined)
    }).catch((error: unknown) => {
      setWorkspaceTrustPrompt(undefined)
      setActionError(workspaceError(error))
    }).finally(() => { setWorkspaceTrustPending(false) })
  }
  const addWorkspaceAction = <Tooltip label={t('addWorkspace')} delayMs={500} disabled={wide}>
    <button type="button" className={css.workspaceHeaderButton} aria-label={t('addWorkspace')}
      title={t('addWorkspace')} disabled={snapshot.state !== 'ready' || !registry.ready}
      onClick={() => { setDirectoryPickerError(undefined); setDirectoryPickerOpen(true) }}>
      <IconProjectAddOutline16 size={wide ? 16 : 18} />
    </button>
  </Tooltip>
  const runOrdering = (action: () => Promise<unknown>): void => {
    if (ordering.current || !registry.ready) return
    ordering.current = true
    setOrderingPending(true)
    setActionError(undefined)
    void action().catch((error: unknown) => { setActionError(errorMessage(error)) }).finally(() => {
      ordering.current = false
      setOrderingPending(false)
    })
  }
  const toggleGroup = (key: string): void => {
    setCollapsedGroups((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const orderControls = (kind: 'workspace' | 'session', name: string, index: number, count: number, move: (up: boolean) => void) => (
    <div className={css.orderControls}>
      <button type="button" aria-label={t(kind === 'workspace' ? 'moveWorkspaceUp' : 'moveSessionUp', { name })} title={t(kind === 'workspace' ? 'moveWorkspaceUp' : 'moveSessionUp', { name })}
        disabled={orderingPending || !registry.ready || index === 0} onClick={() => { move(true) }}>↑</button>
      <button type="button" aria-label={t(kind === 'workspace' ? 'moveWorkspaceDown' : 'moveSessionDown', { name })} title={t(kind === 'workspace' ? 'moveWorkspaceDown' : 'moveSessionDown', { name })}
        disabled={orderingPending || !registry.ready || index === count - 1} onClick={() => { move(false) }}>↓</button>
    </div>
  )
  const renderSession = (session: NativeSessionGroup['sessions'][number], flat = false,
    group?: NativeSessionGroup, index = 0) => {
    const item = sessionItems.get(session.id)
    const workspaceId = group?.workspaceId
    const dragProps = order !== 'manual' || group === undefined || workspaceId === undefined ? undefined : {
      active: drag?.kind === 'session' && drag.workspaceId === workspaceId,
      marker: drag?.kind === 'session' && drag.over?.id === session.id ? drag.over.half : null,
      start: () => { setDrag({ kind: 'session', workspaceId, id: session.id }) },
      hover: (half: 'before' | 'after') => {
        setDrag(current => current?.kind === 'session' ? { ...current, over: { id: session.id, half } } : current)
      },
      drop: (half: 'before' | 'after') => {
        if (drag?.kind !== 'session' || drag.id === session.id) { setDrag(undefined); return }
        const remaining = group.sessions.filter(row => row.id !== drag.id)
        const position = remaining.findIndex(row => row.id === session.id) + (half === 'after' ? 1 : 0)
        if (position !== group.sessions.findIndex(row => row.id === drag.id)) {
          runOrdering(() => reorderSession(drag.workspaceId, drag.id, remaining[position]?.id))
        }
        setDrag(undefined)
      },
      end: () => { setDrag(undefined) },
    }
    return <div key={session.id}>
      <div className={css.orderedRow}>
        <SessionNodeItem
          node={session}
          currentId={snapshot.selected}
          now={Date.now()}
          tabIndex={-1}
          onOpen={openSession}
          onRename={item?.titleActions?.rename === true
            ? (_id, currentTitle) => { setTitleDraft(currentTitle); setEditingId(session.id) }
            : undefined}
          onRefresh={item?.titleActions?.refresh === true
            ? (id) => { if (snapshot.state === 'ready') runAction(() => refreshTitle(id)) }
            : undefined}
          onArchive={id => archiveSession(id).catch((error: unknown) => { setActionError(errorMessage(error)) })}
          drag={dragProps}
          flat={flat}
          refreshTitleLabel={t('refreshTitle')}
          t={t}
        />
        {order !== 'manual' || group?.workspaceId === undefined ? null
          : orderControls('session', session.title, index, group.sessions.length, (up) => {
            const workspaceId = group.workspaceId
            if (workspaceId === undefined) return
            const anchor = group.sessions[up ? index - 1 : index + 2]?.id
            runOrdering(() => reorderSession(workspaceId, session.id, anchor))
          })}
      </div>
      {editingId === session.id && <form className={css.sessionRename} onSubmit={(event) => {
        event.preventDefault()
        void renameTitle(session.id, titleDraft).then((success) => { if (success) setEditingId(undefined) })
      }}>
        <label>{t('titleInput')}
          <input autoFocus aria-label={t('titleInput')} value={titleDraft}
            onFocus={(event) => { event.currentTarget.select() }}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setEditingId(undefined) } }}
            onChange={(event) => { setTitleDraft(event.target.value) }} />
        </label>
        <Button type="submit" variant="primary" size="sm" disabled={snapshot.state !== 'ready'}>{t('saveTitle')}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={snapshot.state !== 'ready'} onClick={() => { setEditingId(undefined) }}>
          {t('cancelTitle')}
        </Button>
      </form>}
    </div>
  }
  const adoptWorkspaceDirectory = (path: string): void => {
    setDirectoryPickerError(undefined)
    setDirectoryPickerBusy(true)
    void createWorkspace(path).then(() => {
      setDirectoryPickerOpen(false)
    }).catch((error: unknown) => {
      // A failed trusted retry reopens the browser with its reason, which both sidebar layouts render.
      if (!requestWorkspaceTrust(error, trustedPath => createWorkspace(trustedPath, true).catch((retryError: unknown) => {
        setDirectoryPickerError(workspaceError(retryError))
        setDirectoryPickerOpen(true)
      }))) setDirectoryPickerError(workspaceError(error))
    }).finally(() => { setDirectoryPickerBusy(false) })
  }
  const confirmWorkspaceDelete = (): void => {
    if (workspaceDeleteTarget === undefined || workspaceDeletePending) return
    setWorkspaceDeletePending(true)
    setWorkspaceDeleteError(undefined)
    void deleteWorkspace(workspaceDeleteTarget.id).then(() => {
      setWorkspaceDeleteTarget(undefined)
    }).catch((error: unknown) => {
      setWorkspaceDeleteError(errorMessage(error))
    }).finally(() => { setWorkspaceDeletePending(false) })
  }
  const currentSearch = searchState.query === searchQuery
    ? searchState
    : { query: searchQuery, status: 'loading' as const, items: [] }
  // Roving tab stop: Tab reaches the tree once, arrows move between rows.
  useLayoutEffect(() => {
    // The collapsed sidebar renders no tree.
    const tree = treeRef.current
    if (tree === null) return
    tree.tabIndex = tree.querySelector('[role="treeitem"]') !== null
      && tree.querySelector('[role="treeitem"][tabindex="0"]') === null ? 0 : -1
  })
  const focusTreeRow = (tree: HTMLElement, rows: readonly HTMLElement[], next: HTMLElement): void => {
    tree.tabIndex = -1
    for (const row of rows) row.tabIndex = row === next ? 0 : -1
    next.focus()
  }
  const handleTreeFocus = (event: ReactFocusEvent<HTMLElement>): void => {
    const tree = event.currentTarget
    const rows = Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]'))
    // Entering the tree lands on the selected row; a row focused by pointer becomes the tab stop.
    const row = event.target === tree ? rows.find(item => item.getAttribute('aria-selected') === 'true') ?? rows[0]
      : rows.find(item => item === event.target)
    if (row !== undefined) focusTreeRow(tree, rows, row)
  }
  const handleTreeKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'))
    const row = event.target as HTMLElement
    const index = rows.indexOf(row)
    const targets: Record<string, HTMLElement | undefined> = {
      ArrowDown: rows[index + 1], ArrowUp: rows[index - 1], Home: rows[0], End: rows.at(-1),
    }
    const next = targets[event.key]
    if (index !== -1 && next !== undefined) {
      event.preventDefault()
      focusTreeRow(event.currentTarget, rows, next)
      return
    }
    if (row.getAttribute('aria-expanded') === null) return
    const expanded = row.getAttribute('aria-expanded') === 'true'
    if ((event.key === 'ArrowRight' && expanded) || (event.key === 'ArrowLeft' && !expanded)
      || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return
    const groupRows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"][aria-expanded]'))
    const group = groups[groupRows.indexOf(row)]
    if (group === undefined) return
    event.preventDefault()
    toggleGroup(group.key)
  }
  const workspaceTrustDialog = workspaceTrustPrompt === undefined ? null : <Modal
    open
    title={t('workspaceTrustTitle')}
    description={t('workspaceTrustBody')}
    closeLabel={t('close')}
    onClose={() => { if (!workspaceTrustPending) setWorkspaceTrustPrompt(undefined) }}
    footer={<>
      <Button variant="outline" disabled={workspaceTrustPending} onClick={() => { setWorkspaceTrustPrompt(undefined) }}>
        {t('cancel')}
      </Button>
      <Button variant="primary" disabled={workspaceTrustPending} onClick={confirmWorkspaceTrust}>
        {t('workspaceTrust')}
      </Button>
    </>}
  >
    <code>{workspaceTrustPrompt.path}</code>
  </Modal>
  const directoryBrowser = <DirectoryBrowser
    open={directoryPickerOpen}
    listDirectory={listDirectory}
    createDirectory={createDirectory}
    onOpen={adoptWorkspaceDirectory}
    onClose={() => { setDirectoryPickerOpen(false) }}
    busy={directoryPickerBusy}
    ownerError={directoryPickerError}
    t={t}
  />
  if (!wide) return <>
    <WorkspaceSectionHeader
      wide={false}
      label={t(groupBy === 'workspace' ? 'workspace' : 'sessions')}
      searchExpanded={searchExpanded}
      query={query}
      maxLength={500}
      searchLabel={t('search')}
      searchAriaLabel={t('searchAria')}
      placeholder={t('searchPlaceholder')}
      clearLabel={t('search')}
      actions={addWorkspaceAction}
      onRailSearch={() => { toggleSidebar(); setSearchExpanded(true) }}
    />
    {directoryBrowser}
    {workspaceTrustDialog}
  </>
  return <div className={css.workspaceBrowser}>
    <WorkspaceSectionHeader
      wide={wide}
      label={t(groupBy === 'workspace' ? 'workspace' : 'sessions')}
      searchExpanded={searchExpanded}
      query={query}
      maxLength={500}
      searchLabel={t('search')}
      searchAriaLabel={t('searchAria')}
      placeholder={t('searchPlaceholder')}
      clearLabel={t('search')}
      inputRef={searchInput}
      onSearchActivate={() => { searchInput.current?.focus() }}
      onSearchExpand={() => { setSearchExpanded(true) }}
      onQueryChange={setQuery}
      onSearchClear={() => { setSearchExpanded(false); setQuery('') }}
      actions={<>
        <Menu
          open={viewOptionsOpen}
          onClose={() => { setViewOptionsOpen(false) }}
          items={[
            { type: 'label', id: 'group-by', text: t('groupBy') },
            { id: 'workspace', label: t('groupWorkspace') },
            { id: 'flat', label: t('groupFlat') },
            { type: 'separator', id: 'order-separator' },
            { type: 'label', id: 'order-by', text: t('orderBy') },
            { id: 'updated', label: t('sortUpdated') },
            { id: 'manual', label: t('sortManual') },
          ] satisfies readonly MenuEntry[]}
          selectedIds={[groupBy, order]}
          onSelect={(id) => {
            if (id === 'workspace' || id === 'flat') setGroupBy(id)
            else if (id === 'updated' || id === 'manual') setOrder(id)
            setViewOptionsOpen(false)
          }}
          portal
          closeOnPointerLeave
          anchor={(
            <Tooltip label={t('viewOptions')} side="bottom" delayMs={500}>
              <button type="button" className={css.workspaceHeaderButton} aria-label={t('viewOptions')}
                title={t('viewOptions')} onClick={() => { setViewOptionsOpen(value => !value) }}>
                <IconPersonalizationOutline16 />
              </button>
            </Tooltip>
          )}
        />
        {addWorkspaceAction}
      </>}
    />
    {actionError !== undefined && <div role="alert">{actionError}</div>}
    <nav ref={treeRef} className={css.workspaceList} aria-label={t('workspace')} role="tree"
      onFocus={handleTreeFocus} onKeyDown={handleTreeKeyDown}>
      {searchExpanded && searchQuery !== '' ? <>
        {currentSearch.status === 'loading' && <WorkspaceSectionEmpty label={t('search.pending')} />}
        {currentSearch.status === 'error' && <WorkspaceSectionEmpty label={t('search.unavailable')} />}
        {currentSearch.status === 'ready' && currentSearch.items.length === 0 && <WorkspaceSectionEmpty label={t('search.noMatches')} />}
        {currentSearch.items.map(result => <SearchResultItem
          key={result.id} result={result} currentId={snapshot.selected}
          tabIndex={-1}
          onOpen={(id) => {
            setSearchExpanded(false)
            setQuery('')
            openSession(id)
          }} t={t}
        />)}
      </> : <>
        {groups.length === 0 && <WorkspaceSectionEmpty label={snapshot.state === 'loading' || !registry.ready ? t('loading') : t('empty')} />}
        {groupBy === 'flat'
          ? groups.flatMap(group => group.sessions.map(session => renderSession(session, true)))
          : groups.map((group) => {
            const workspaceId = group.workspaceId
            const workspaceActions = workspaceId === undefined ? undefined : {
              rename: () => {
                const workspace = workspaceItems.get(workspaceId)
                if (workspace !== undefined) { setWorkspaceTitleDraft(workspace.title); setEditingWorkspaceId(workspaceId) }
              },
              delete: () => {
                setWorkspaceDeleteError(undefined)
                setWorkspaceDeleteTarget({ id: workspaceId, title: group.label })
              },
            }
            const dropMarker = drag?.kind === 'workspace' && drag.over !== undefined && drag.over.id === workspaceId
              ? drag.over.half === 'before' ? css.workspaceDropBefore : css.workspaceDropAfter : ''
            return <div className={`${css.workspaceGroup} ${dropMarker}`} key={group.key}
              onDragOver={order !== 'manual' || workspaceId === undefined ? undefined : (event) => {
                if (drag?.kind !== 'workspace') return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                const rect = event.currentTarget.getBoundingClientRect()
                setDrag({ ...drag, over: { id: workspaceId, half: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after' } })
              }}
              onDrop={order !== 'manual' || workspaceId === undefined ? undefined : (event) => {
                if (drag?.kind !== 'workspace') return
                event.preventDefault()
                if (drag.id !== workspaceId) {
                  const remaining = registry.workspaces.filter(row => row.workspaceId !== drag.id)
                  const rect = event.currentTarget.getBoundingClientRect()
                  const half = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                  const position = remaining.findIndex(row => row.workspaceId === workspaceId) + (half === 'after' ? 1 : 0)
                  if (position !== registry.workspaces.findIndex(row => row.workspaceId === drag.id)) {
                    runOrdering(() => reorderWorkspace(drag.id, remaining[position]?.workspaceId))
                  }
                }
                setDrag(undefined)
              }}>
              <div className={css.orderedRow}>
                <ProjectRowItem group={group} label={group.label} home={homeDirectory}
                  onToggle={() => { toggleGroup(group.key) }} onCreate={workspaceId === undefined ? undefined : () => {
                    setCollapsedGroups((current) => {
                      const next = new Set(current)
                      next.delete(group.key)
                      return next
                    })
                    if (snapshot.state === 'ready') runWorkspaceAction(trust => selectWorkspace(workspaceId, trust))
                  }} actions={workspaceActions} showCreate={workspaceId !== undefined} tabIndex={-1}
                  drag={order !== 'manual' || workspaceId === undefined ? undefined : {
                    start: () => { setDrag({ kind: 'workspace', id: workspaceId }) },
                    end: () => { setDrag(undefined) },
                  }} t={t} />
                {order !== 'manual' || workspaceId === undefined ? null
                  : orderControls('workspace', group.label, registry.workspaces.findIndex(row => row.workspaceId === workspaceId),
                    registry.workspaces.length, (up) => {
                      const index = registry.workspaces.findIndex(row => row.workspaceId === workspaceId)
                      const anchor = registry.workspaces[up ? index - 1 : index + 2]?.workspaceId
                      runOrdering(() => reorderWorkspace(workspaceId, anchor))
                    })}
              </div>
              {editingWorkspaceId === workspaceId && workspaceId !== undefined && <form className={css.sessionRename} onSubmit={(event) => {
                event.preventDefault()
                runAction(async () => { await renameWorkspace(workspaceId, workspaceTitleDraft.trim()); setEditingWorkspaceId(undefined) })
              }}>
                <label>{t('workspaceTitle')}
                  <input autoFocus aria-label={t('workspaceTitle')} required value={workspaceTitleDraft}
                    onFocus={(event) => { event.currentTarget.select() }}
                    onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setEditingWorkspaceId(undefined) } }}
                    onChange={(event) => { setWorkspaceTitleDraft(event.target.value) }} />
                </label>
                <Button type="submit" variant="primary" size="sm">{t('saveTitle')}</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => { setEditingWorkspaceId(undefined) }}>{t('cancelTitle')}</Button>
              </form>}
              {group.expanded && group.sessions.map((session, index) => renderSession(session, false, group, index))}
            </div>
          })}
      </>}
    </nav>
    <Modal
      open={workspaceDeleteTarget !== undefined}
      title={t('delete.workspace')}
      closeLabel={t('close')}
      {...workspaceDeleteTarget === undefined
        ? {}
        : { description: t('delete.desc', { name: workspaceDeleteTarget.title }) }}
      onClose={() => {
        if (workspaceDeletePending) return
        setWorkspaceDeleteTarget(undefined)
        setWorkspaceDeleteError(undefined)
      }}
      footer={<>
        <Button variant="outline" disabled={workspaceDeletePending} onClick={() => { setWorkspaceDeleteTarget(undefined) }}>{t('cancel')}</Button>
        <Button variant="outline" disabled={workspaceDeletePending} onClick={confirmWorkspaceDelete}>{t('delete.workspace')}</Button>
      </>}
    >
      {workspaceDeletePending && <div role="status">{t('delete.pending')}</div>}
      {workspaceDeleteError !== undefined && <div role="alert">{workspaceDeleteError}</div>}
    </Modal>
    {directoryBrowser}
    {workspaceTrustDialog}
  </div>
}

function assertNever(value: never): never {
  throw new Error(`native sidebar: unknown Workspace frame ${String(value)}`)
}

function nextWorkspaceSnapshot(snapshot: NativeWorkspaceSnapshot, frame: NativeWorkspaceFrame): NativeWorkspaceSnapshot {
  switch (frame.type) {
    case 'baseline': return { ...frame.value, ready: true }
    case 'upsert': {
      const workspaces = [...snapshot.workspaces]
      const index = workspaces.findIndex(workspace => workspace.workspaceId === frame.workspace.workspaceId)
      if (index === -1) workspaces.push(frame.workspace)
      else workspaces[index] = frame.workspace
      return { ...snapshot, workspaces }
    }
    case 'remove':
      return { ...snapshot, workspaces: snapshot.workspaces.filter(workspace => workspace.workspaceId !== frame.workspaceId) }
    case 'order': {
      const byId = new Map(snapshot.workspaces.map(workspace => [workspace.workspaceId, workspace]))
      return {
        ...snapshot,
        workspaces: frame.workspaceIds.map((id) => {
          const workspace = byId.get(id)
          if (workspace === undefined) throw new Error(`native sidebar: Workspace order references missing ${id}`)
          return workspace
        }),
      }
    }
    case 'archived': return { ...snapshot, archivedSessionIds: frame.archivedSessionIds }
    default: return assertNever(frame)
  }
}

function ScheduledTasksAction({ wide, open, t }: { wide: boolean; open: () => void; t: NativeSidebarTranslate }) {
  return <Tooltip label={t('scheduleAction')} delayMs={500} disabled={wide}>
    <button type="button" className={css.scheduleAction} aria-label={t('scheduleAction')}
      title={t('scheduleAction')} onClick={() => { open() }}>
      <IconClockOutline16 size={wide ? 16 : 18} />
      {wide && <span>{t('scheduleAction')}</span>}
    </button>
  </Tooltip>
}

function scheduleTime(timestamp: number, timeZone: string, locale: NativeLocaleSnapshot['locale']): string {
  const offsetMinutes = timeZone === 'UTC' ? 0
    : (timeZone[3] === '+' ? 1 : -1) * (Number(timeZone.slice(4, 6)) * 60 + Number(timeZone.slice(7, 9)))
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
    .format(timestamp + offsetMinutes * 60000)
}

function scheduleInterval(seconds: number, t: NativeSidebarTranslate): string {
  if (seconds % 3600 === 0) return t('schedule.hours', { n: seconds / 3600 })
  if (seconds % 60 === 0) return t('schedule.minutes', { n: seconds / 60 })
  return t('schedule.seconds', { n: seconds })
}

function applyScheduleFrame(jobs: readonly NativeScheduledJob[], frame: NativeScheduleFrame): readonly NativeScheduledJob[] {
  switch (frame.type) {
    case 'baseline': return frame.jobs
    case 'upsert': {
      const index = jobs.findIndex(job => job.id === frame.job.id)
      return index === -1 ? [...jobs, frame.job] : jobs.map((job, row) => row === index ? frame.job : job)
    }
    case 'remove': return jobs.filter(job => job.id !== frame.id)
    default: return assertNever(frame)
  }
}

/** Render the read-only Native Schedule list while following Host changes.
 * Closing the panel aborts its live feed.
 * @param props - Schedule client, locale hook, return action and localized copy.
 * @returns The live scheduled-task list panel.
 */
export function NativeScheduledTasksPanel({ client, close, useLocale, t }: {
  client: NativeScheduleClient
  close: () => void
  useLocale: SnapshotSelectorHook<NativeLocaleSnapshot>
  t: NativeSidebarTranslate
}): ReactNode {
  const locale = useLocale(snapshot => snapshot.locale)
  const [jobs, setJobs] = useState<readonly NativeScheduledJob[]>([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(false)
  /** Per-plan failure text, so one refusal does not blank the whole list. */
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({})
  /** The plan whose delete is awaiting a second click, if any. */
  const [confirming, setConfirming] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const frame of client.follow(controller.signal)) {
          if (frame.type === 'baseline') setReady(true)
          setJobs(current => applyScheduleFrame(current, frame))
        }
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
    })()
    return () => { controller.abort() }
  }, [client])
  /**
   * Apply one control and keep its failure next to its own card.
   *
   * A refusal is real information — the Host rejects a resume that would pass
   * the plan's end time, and a Goal resume outside a human turn — so it is
   * shown rather than swallowed. The list is replaced by the Host's answer, and
   * the live follow feed will keep it current afterwards.
   */
  const apply = (id: string, action: ScheduleAction): void => {
    setConfirming(null)
    setFailures((current) => { const { [id]: _dropped, ...rest } = current; return rest })
    const run = action === 'pause' ? client.pause(id)
      : action === 'resume' ? client.resume(id)
        : client.delete(id)
    void run.then((next) => { setJobs(next) }).catch((reason: unknown) => {
      const message = reason instanceof Error ? reason.message : String(reason)
      setFailures(current => ({ ...current, [id]: message }))
    })
  }
  const onControl = (id: string, action: ScheduleAction): void => {
    // Delete is destructive and irreversible from this screen, so it takes two
    // clicks; the first one only arms the confirm state on that row.
    if (action === 'delete' && confirming !== id) { setConfirming(id); return }
    apply(id, action)
  }
  return <section className={css.schedulePanel} aria-labelledby="native-scheduled-tasks-title">
    <header className={css.schedulePanelHeader}>
      <h1 id="native-scheduled-tasks-title">{t('scheduleAction')}</h1>
      <button type="button" className={css.scheduleClose} onClick={close}>{t('schedule.close')}</button>
    </header>
    {error && <p className={css.scheduleError} role="alert">{t('schedule.error')}</p>}
    {!ready ? <p className={css.scheduleEmpty} role="status">{t('schedule.loading')}</p>
      : jobs.length === 0 ? <div className={css.scheduleEmpty}>
        <p>{t('schedule.empty')}</p>
        <p>{t('schedule.emptyHint')}</p>
      </div>
        : jobs.map((job) => {
          const separator = '; every '
          const separatorIndex = job.schedule.indexOf(separator)
          const start = separatorIndex === -1 ? job.schedule : job.schedule.slice(0, separatorIndex)
          const repeat = separatorIndex === -1 ? undefined : job.schedule.slice(separatorIndex + separator.length)
          const scheduledAt = scheduleTime(Date.parse(start), job.timeZone, locale)
          const everySeconds = repeat === undefined ? undefined : Number.parseInt(repeat, 10)
          return <article className={css.scheduleCard} key={job.id}>
            <div className={css.scheduleCardHeader}>
              <strong>{job.title}</strong>
              <span className={css.scheduleBadge} data-state={job.state}>{t(`schedule.state.${job.state}`)}</span>
            </div>
            <p className={css.scheduleTiming}>{everySeconds === undefined
              ? t('schedule.once', { time: scheduledAt, zone: job.timeZone })
              : t('schedule.every', { interval: scheduleInterval(everySeconds, t), time: scheduledAt, zone: job.timeZone })}</p>
            <div className={css.scheduleNextRun}>
              <span>{t('schedule.nextRun')}</span>
              <strong>{job.nextRunAt === undefined ? t('schedule.noNextRun')
                : scheduleTime(job.nextRunAt, job.timeZone, locale)}</strong>
            </div>
            {scheduleActions(job).length === 0 ? null : <div className={css.scheduleControls}>
              {scheduleActions(job).map(action => <button type="button" key={action}
                className={css.scheduleControl} data-action={action}
                onClick={() => { onControl(job.id, action) }}>
                {t(action === 'delete' && confirming === job.id ? 'schedule.confirmDelete' : `schedule.${action}`)}
              </button>)}
            </div>}
            {failures[job.id] === undefined ? null
              : <p className={css.scheduleError} role="alert">
                {t('schedule.actionFailed', { reason: failures[job.id] })}
              </p>}
          </article>
        })}
  </section>
}

/** Native SidebarRoot and its optional Session browser are installed independently from AppFrame. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-client-ui-sidebar',
  targets: ['client'],
  requires: [
    'clientSlots', 'clientNativeLayout', 'clientNativeConversation', 'clientNativeSessionPresentation',
    'clientNativeSession', 'clientNativeSchedule', 'clientNativeWorkspace', 'clientNativeDirectoryPicker', 'clientLocale',
  ],
  provides: [],
  resolve: () => (context) => {
    const slots = context.require('clientSlots')
    const layout = context.require('clientNativeLayout')
    const controller = context.require('clientNativeConversation')
    const presentation = context.require('clientNativeSessionPresentation')
    const nativeSession = context.require('clientNativeSession')
    const scheduleClient = context.require('clientNativeSchedule')
    const workspaceClient = context.require('clientNativeWorkspace')
    const directoryPicker = context.require('clientNativeDirectoryPicker')
    const locale = context.require('clientLocale')
    const workspaceRegistry = createSnapshotStore<NativeWorkspaceSnapshot>({
      workspaces: [], archivedSessionIds: [], ready: false,
    })
    const homeDirectory = createSnapshotStore<string | undefined>(undefined)
    const homeLookup = directoryPicker.list(undefined, context.signal).then(({ home }) => {
      homeDirectory.set(home)
    }).catch((error: unknown) => {
      if (!context.signal.aborted) console.error('native sidebar home directory lookup failed:', error)
    })
    context.own(async () => { await homeLookup })
    const listDirectory = async (path?: string, signal?: AbortSignal): Promise<DirectoryBrowserListing> => {
      const listing = await directoryPicker.list(path, signal ?? context.signal)
      return {
        path: listing.path,
        home: listing.home,
        crumbs: listing.crumbs.map(crumb => ({ ...crumb, hidden: false })),
        entries: listing.entries.filter(entry => entry.kind === 'directory')
          .map(entry => ({ name: entry.name, path: entry.path, hidden: entry.name.startsWith('.') })),
        truncated: false,
      }
    }
    // Settles once: resolved by the first baseline, rejected if the follow ends before one arrives.
    const workspaceBaseline = Promise.withResolvers<void>()
    workspaceBaseline.promise.catch(() => {})
    const workspaceFollow = (async () => {
      try {
        for await (const frame of workspaceClient.follow(context.signal)) {
          const next = nextWorkspaceSnapshot(workspaceRegistry.getSnapshot(), frame)
          if (frame.type === 'baseline' || frame.type === 'archived') {
            for (const id of next.archivedSessionIds) controller.discardDraft(id)
          }
          workspaceRegistry.set(next)
          if (workspaceRegistry.getSnapshot().ready) workspaceBaseline.resolve()
        }
        workspaceBaseline.reject(new Error('Workspace list unavailable'))
      } catch (error: unknown) {
        workspaceBaseline.reject(error)
        if (!context.signal.aborted) console.error('native sidebar Workspace follow failed:', error)
      }
    })()
    context.own(async () => { await workspaceFollow })
    context.own(locale.register('sidebar', { en: sidebarEn, zh: sidebarZh }))
    context.own(locale.register('nativeSidebar', { en: nativeSidebarEn, zh: nativeSidebarZh }))

    const scheduledTasksPanelId = 'scheduled-tasks' as MainPanelId
    context.effect(slots.inject('main', () => slots.register({
      name: 'main', key: scheduledTasksPanelId, locale: 'nativeSidebar',
      inject: () => ({
        client: scheduleClient,
        close: () => { layout.selectPanel(null) },
        hooks: { locale: context.require('clientLocale') },
      }),
    }, NativeScheduledTasksPanel)))

    const panels = createSnapshotStore<readonly SidebarPanelMetadata[]>([])
    const syncPanels = (): void => {
      const next = slots.entriesOfSlot('sidebar.panellist').map(({ options }) => ({
        id: String(options.id) as MainPanelId,
        order: options.order ?? 0,
        label: resolveSlotLabel(options.label) ?? String(options.id),
      })).sort((left, right) => left.order - right.order)
      const current = panels.getSnapshot()
      if (current.length === next.length && current.every((panel, index) => {
        const candidate = next[index]
        return candidate !== undefined && panel.id === candidate.id
          && panel.order === candidate.order && panel.label === candidate.label
      })) return
      panels.set(next)
    }
    context.own(slots.subscribe('sidebar.panellist', syncPanels))
    context.own(locale.subscribe(syncPanels))
    context.effect(slots.inject('sidebar', () => slots.register({
      name: 'sidebar', locale: 'sidebar',
      children: {
        'sidebar.brand.mark': { kind: 'single', scope: 'root' },
        'sidebar.brand.name': { kind: 'single', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
        'sidebar.workspaces': { kind: 'single', scope: 'root' },
        'sidebar.settings': { kind: 'single', scope: 'root' },
        'sidebar.footer.action': { kind: 'list', scope: 'root' },
        'sidebar.header.action': { kind: 'list', scope: 'root' },
      },
      inject: (): SidebarRootInjected => ({
        startSession: () => {
          const current = controller.getSnapshot()
          if (current.state !== 'ready') return
          const navigation = controller.beginNavigation(true)
          const selectedWorkspace = current.sessions.find(session => session.header.id === current.selected)?.workspaceId
          const recentSession = current.sessions.reduce<NativeSessionListItem | undefined>((recent, session) =>
            session.workspaceId !== undefined && (recent === undefined || session.updatedAt > recent.updatedAt)
              ? session : recent, undefined)
          const target = selectedWorkspace ?? recentSession?.workspaceId
          if (target === undefined) {
            if (controller.isCurrentNavigation(navigation)) controller.clear()
            return
          }
          void workspaceClient.connectWorkspace(target, context.signal)
            .then(async ({ sessionId }) => {
              await controller.idle()
              if (controller.isCurrentNavigation(navigation)) return controller.select(sessionId)
            })
            .catch(async (error: unknown) => {
              if (rpcRefusal(error, 'native/workspace-untrusted') !== undefined) {
                await controller.idle()
                if (controller.isCurrentNavigation(navigation) && controller.getSnapshot().state === 'ready') controller.clear()
                else controller.releaseNavigation(navigation)
              } else controller.failNavigation(navigation, error)
            })
        },
        toggleSidebar: () => { layout.toggleSidebar() },
        selectPanel: (id) => { layout.selectPanel(id) },
        hooks: { panels, panelInfo: layout.panelInfo },
      }),
    }, SidebarRoot)))
    context.effect(slots.inject('sidebar.workspaces', () => slots.register({
      name: 'sidebar.workspaces', locale: 'nativeSidebar',
      inject: (): NativeWorkspacesInjected => ({
        hooks: { conversation: controller, workspaceRegistry, homeDirectory },
        displayTitle: item => presentation.displayTitle(item),
        // Admit the Session's Workspace before select(), which reports a cold untrusted route only as a generic Session error.
        admitSession: async (id, trust) => {
          const workspaceId = controller.getSnapshot().sessions.find(item => item.header.id === id)?.workspaceId
          // Sessions can load before the Workspace baseline; an unknown Workspace is only "unregistered" once it arrives.
          // A follow that stalls without closing must not hang the open; a later open waits again.
          if (workspaceId !== undefined) {
            let timer: ReturnType<typeof setTimeout> | undefined
            await Promise.race([workspaceBaseline.promise, new Promise<never>((_, reject) => {
              timer = setTimeout(() => { reject(new DOMException('Workspace list timed out', 'TimeoutError')) }, WORKSPACE_BASELINE_TIMEOUT_MS)
            })]).finally(() => { clearTimeout(timer) })
          }
          const workspace = workspaceRegistry.getSnapshot().workspaces.find(item => item.workspaceId === workspaceId)
          if (workspace !== undefined) {
            await workspaceClient.create({ path: workspace.path, ...trust === undefined ? {} : { trust } }, context.signal)
          }
        },
        selectSession: async (id) => { layout.collapseNarrow(); await controller.select(id) },
        deselectSession: controller.deselect.bind(controller),
        beginNavigation: controller.beginNavigation.bind(controller),
        isCurrentNavigation: controller.isCurrentNavigation.bind(controller),
        renameTitle: async (id: Parameters<NativeConversationService['renameTitle']>[0], title: string) => {
          await controller.renameTitle(id, title)
          return controller.getSnapshot().error === undefined
        },
        refreshTitle: controller.refreshTitle.bind(controller),
        searchSessions: nativeSession.search.bind(nativeSession),
        archiveSession: async (id) => {
          await nativeSession.archive(id, context.signal)
          controller.discardDraft(id)
        },
        selectWorkspace: async (id, trust) => {
          const navigation = controller.beginNavigation()
          const { sessionId } = trust === undefined
            ? await workspaceClient.connectWorkspace(id, context.signal)
            : await workspaceClient.connectWorkspace(id, context.signal, trust)
          if (controller.isCurrentNavigation(navigation)) await controller.select(sessionId)
        },
        listDirectory,
        createDirectory: (path, name) => directoryPicker.createDirectory(path, name, context.signal),
        createWorkspace: async (path, trust) => {
          const navigation = controller.beginNavigation()
          const { workspace } = await workspaceClient.create({ path, ...trust === undefined ? {} : { trust } }, context.signal)
          const { sessionId } = trust === undefined
            ? await workspaceClient.connectWorkspace(workspace.workspaceId, context.signal)
            : await workspaceClient.connectWorkspace(workspace.workspaceId, context.signal, trust)
          if (controller.isCurrentNavigation(navigation)) await controller.select(sessionId)
        },
        renameWorkspace: (id, title) => workspaceClient.rename(id, title, context.signal),
        deleteWorkspace: id => workspaceClient.delete(id, context.signal),
        reorderWorkspace: (id, before) => workspaceClient.reorder(id, before, context.signal),
        reorderSession: (id, session, before) => workspaceClient.reorderSession(id, session, before, context.signal),
        toggleSidebar: layout.toggleSidebar.bind(layout),
        collapseNarrow: layout.collapseNarrow.bind(layout),
      }),
    }, ({ wide, useConversation, useWorkspaceRegistry, useHomeDirectory, displayTitle,
      admitSession, selectSession, deselectSession, renameTitle, refreshTitle,
      beginNavigation, isCurrentNavigation,
      searchSessions, archiveSession, selectWorkspace, listDirectory, createDirectory, createWorkspace,
      renameWorkspace, deleteWorkspace, reorderWorkspace, reorderSession, collapseNarrow, toggleSidebar,
      t }: NativeWorkspacesProps) => (
      <NativeSessionBrowser wide={wide} useConversation={useConversation} useWorkspaceRegistry={useWorkspaceRegistry}
        useHomeDirectory={useHomeDirectory}
        displayTitle={displayTitle} admitSession={admitSession} selectSession={selectSession} deselectSession={deselectSession}
        beginNavigation={beginNavigation} isCurrentNavigation={isCurrentNavigation}
        renameTitle={renameTitle} refreshTitle={refreshTitle}
        searchSessions={searchSessions} archiveSession={archiveSession} selectWorkspace={selectWorkspace}
        listDirectory={listDirectory} createDirectory={createDirectory} createWorkspace={createWorkspace}
        renameWorkspace={renameWorkspace} deleteWorkspace={deleteWorkspace}
        reorderWorkspace={reorderWorkspace} reorderSession={reorderSession}
        collapseNarrow={collapseNarrow} toggleSidebar={toggleSidebar} t={t} />))))
    context.effect(slots.inject('sidebar.header.action', () => slots.register({
      name: 'sidebar.header.action', id: 'scheduled-tasks', order: 10, locale: 'nativeSidebar',
      inject: () => ({ open: () => { layout.selectPanel(scheduledTasksPanelId) } }),
    }, ({ wide, open, t }: { wide: boolean; open: () => void; t: NativeSidebarTranslate }) => (
      <ScheduledTasksAction wide={wide} open={open} t={t} />))))
    syncPanels()
  },
}
