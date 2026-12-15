/** Native Web conversation application; the renderer and Session transport are selected Providers. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { foldTodos } from '@redspark/rsh-tool-todo/client-native'
import {
  Button, ChatComposerButton, ChatComposerCard, ChatComposerToolbar,
  ChatMascotHero, ChatWelcome, FishLogo, IconFleetOutline16, IconChatOutline16, IconClockOutline16, IconContextInjectionOutline16,
} from '@redspark/rsh-client-ui-primitives'
import type { DirectoryBrowserListing, MarkdownLabels } from '@redspark/rsh-client-ui-primitives'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import { resolveSlotLabel } from '@redspark/rsh-client-ui-slots'
import type { SnapshotSelectorHook, TranslateNS } from '@redspark/rsh-client-ui-slots'
import type {} from '@redspark/rsh-client-ui-renderer/native'
import type {} from '@redspark/rsh-client-native-session/native'
import type { NativeLocaleSnapshot } from '@redspark/rsh-client-locale/native'
import type {} from '@redspark/rsh-client-ui-session/native'
import type { NativeComposerService } from '@redspark/rsh-client-ui-session/native'
import type { NativeMessageActionsOwnerProps } from '@redspark/rsh-client-ui-session/native'
import type {} from '@redspark/rsh-client-ui-sidebar/native'
import type { NativeSideChatOwnerProps } from '@redspark/rsh-client-ui-sidebar-right/native'
import { ChildTranscripts } from './child-transcripts.tsx'
import { childInspectionForWorkspace } from '@redspark/rsh-client-ui-session/native'
import { deriveEventMessage, isAppendSurfaceEvent } from '@redspark/rsh-session/surface'
import type { SessionId } from '@redspark/rsh-session/types'
import type {
  NativeAgentPresetList, NativeDirectoryPickerClient, NativeSessionImage, NativeWorkspace,
} from '@redspark/rsh-client-native-session/native'
import { NativeConversationController } from './controller.ts'
import type { ConversationSnapshot } from './controller.ts'
import { NativeComposerAttachments, NativeComposerFiles, NativeComposerImagePicker, NativeMessageImage } from './attachments.tsx'
import { classifyAttachments, settleUpload, type AttachmentRejection, type StagedFileDraft } from './composer-files.ts'
import { NativePendingSubmissions } from './submissions.tsx'
import { NativeSessionGoal } from './goal.tsx'
import { HumanInteraction } from './human.tsx'
import { NativeTranscript } from './native-transcript.tsx'
import {
  createSideChatModelActions, createSideChatPicker, SideChat,
  type SideChatActions, type SideChatPickerActions, type SideChatPickers,
} from './side-chat.tsx'
import { NativeOnboarding } from './onboarding.tsx'
import { NativeTrajectoryPanel } from './trajectory.tsx'
import { ConversationModeLabel, ModelControls, ModelPickerControl } from './model-controls.tsx'
import { NativeStatusLine } from './status-line.tsx'
import { AgentPresetSeat, WorkspaceChooser } from './workspace-chooser.tsx'
import { ConversationError } from './conversation-error.tsx'
import { en, zh, type ConversationLocaleKey } from './locales.ts'
import {
  announcePendingDefaultChanged, composerPendingDefault, readPendingDefault, subscribePendingDefault,
  type BusyEnterBehavior,
} from './pending-default.ts'
import { createNativeSettingsActions, NativeSidebarSettings } from './native-sidebar-settings.tsx'
import { CommandPaletteMenu, toChoices, useCommandPalette } from './command-palette.tsx'
import type { CommandCatalogFace } from './command-palette.tsx'
import type {} from '@redspark/rsh-client-ui-commands/native'
import { commandLineOfDraft } from './command-completion.ts'

/** Conversation actions, overlays, and tabs declared by the application's main slot. */
type NativeConversationRenderSlot = {
  (key: 'native.conversation.actions', owner: object): ReactNode
  (key: 'native.conversation.message.actions', owner: NativeMessageActionsOwnerProps): ReactNode
  (key: 'native.conversation.overlay', owner: { readonly sessionId: SessionId }): ReactNode
  (key: 'native.conversation.tab', owner: { readonly sessionId: SessionId }, options: { entryKey: string }): ReactNode
}
import type { NativeSettingsActions } from './settings-page.tsx'
import { requestNativeModelSettings } from './settings-request.ts'
import css from './conversation.module.css'

type Translate = TranslateNS<'nativeApplication'>
type ConversationTabEntry = { readonly key: string; readonly label: string }
type WorkspaceStart = (trust?: boolean) => Promise<SessionId | undefined>

const conversationTabIcons = new Map([
  ['conversation', IconChatOutline16],
  ['trajectory', IconClockOutline16],
  ['context', IconContextInjectionOutline16],
  ['fleet', IconFleetOutline16],
])

function ChildTranscriptAction({ sessions, runningCount, ready, inspectChildren, t }: {
  sessions: ConversationSnapshot['sessions']
  runningCount: number
  ready: boolean
  inspectChildren: () => void
  t: Translate
}) {
  const label = runningCount > 0 ? t('subagentsRunning', { count: runningCount })
    : t('subagentsCount', { count: sessions.length })
  if (sessions.length === 0) return runningCount === 0 ? null
    : <span className={css.subagentStatic} title={label}>{label}</span>
  return <button type="button" className={css.subagentTrigger} aria-label={label} disabled={!ready}
    title={label} onClick={inspectChildren}>
    <IconFleetOutline16 size={14} /><span className={css.chipLabel}>{label}</span>
  </button>
}

/** Owner share of one Plugins settings tab. The section supplies nothing. */
interface NativeSettingsPluginsTabOwnerProps {
  /** Marker field: tab owner props are intentionally empty. */
  children?: never
}

/** Owner share of one settings section page. */
interface NativeSettingsSectionOwnerProps {
  /** Close the settings panel. The section decides when a flow should leave Settings. */
  close: () => void
}

declare module '@redspark/rsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Native conversation vocabulary and settings copy. */
    nativeApplication: ConversationLocaleKey
  }
  interface SlotMap {
    /** Frame-owned central panel, keyed by a matching sidebar panel id. */
    main: { kind: 'keyed'; scope: 'root' }
    /** One optional Session view added to the conversation tab strip. */
    'native.conversation.tab': { kind: 'keyed'; scope: 'root'; owner: { readonly sessionId: SessionId } }
    /** One page inside the Plugins settings section. */
    'settings.plugins.tab': { kind: 'list'; scope: 'root'; owner: NativeSettingsPluginsTabOwnerProps }
    /** One settings page, filtered by the registrant's id. */
    'settings.section': { kind: 'list'; scope: 'root'; owner: NativeSettingsSectionOwnerProps }
  }
}

/**
 * Safari reports Escape during IME composition only through the deprecated
 * `keyCode`; read it structurally so the modern path stays free of it.
 * @param event - React's native keyboard event.
 * @returns the legacy key code, when the engine provides one.
 */
function legacyKeyCode(event: { readonly keyCode?: number }): number | undefined {
  return event.keyCode
}

function Conversation({ snapshot, useLocale, extraTabs, settingsActions, bindComposer, listWorkspaces, chooseWorkspace, addWorkspace,
  listDirectory, createDirectory, loadImage, send, cancel, answerHuman, selectModel, selectPreset, selectSession, inspectChildren,
  selectPlanMode, selectPermissionPreset, submitPending, changePending, editPending, refreshPendingSubmissions,
  refreshModelControls, requestModelControlsRefresh, keepDraft, takeDraft, followCommandTurn, reportError, commands, t, renderSlot }: {
  snapshot: ConversationSnapshot
  extraTabs: readonly ConversationTabEntry[]
  useLocale: SnapshotSelectorHook<NativeLocaleSnapshot>
  settingsActions: NativeSettingsActions
  bindComposer: (surface: NativeComposerService | undefined) => void
  listWorkspaces: () => Promise<readonly NativeWorkspace[]>
  chooseWorkspace: (id: NativeWorkspace['workspaceId'], trust?: boolean) => Promise<SessionId | undefined>
  addWorkspace: (path: string, trust?: boolean) => Promise<SessionId | undefined>
  listDirectory: (path?: string, signal?: AbortSignal) => Promise<DirectoryBrowserListing>
  createDirectory: NativeDirectoryPickerClient['createDirectory']
  loadImage: (sessionId: SessionId, image: NativeSessionImage, signal: AbortSignal) => Promise<Blob>
  send: (text: string, files: readonly File[], attachments?: readonly File[]) => Promise<boolean>
  cancel: () => void
  answerHuman: (prompt: NonNullable<ConversationSnapshot['human']>, answer: Parameters<NativeConversationController['answerHuman']>[1]) => Promise<void>
  selectModel: NativeConversationController['selectModel']
  selectPreset: NativeConversationController['selectPreset']
  selectSession: NativeConversationController['select']
  inspectChildren: () => void
  selectPlanMode: NativeConversationController['selectPlanMode']
  submitPending: NativeConversationController['submitPending']
  changePending: NativeConversationController['changePending']
  editPending: NativeConversationController['editPending']
  refreshPendingSubmissions: NativeConversationController['refreshPendingSubmissions']
  selectPermissionPreset: NativeConversationController['selectPermissionPreset']
  refreshModelControls: NativeConversationController['refreshModelControls']
  requestModelControlsRefresh: NativeConversationController['requestModelControlsRefresh']
  keepDraft: NativeConversationController['keepDraft']
  takeDraft: NativeConversationController['takeDraft']
  /** Re-reads durable history after a slash command settles outside any turn. */
  followCommandTurn: NativeConversationController['followCommandTurn']
  /** Surfaces a refused command catalog read; the draft stays in the composer. */
  reportError: NativeConversationController['reportError']
  /** Host command face for the composer's `/` palette. */
  commands: CommandCatalogFace
  t: Translate
  renderSlot: NativeConversationRenderSlot
}) {
  const activeLocale = useLocale(value => value.locale)
  const markdownLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('markdownCopy'), copiedLabel: t('markdownCopied') },
    footnotes: t('markdownFootnotes'),
  }), [activeLocale, t])
  const todos = useMemo(() => foldTodos(snapshot.events), [snapshot.events])
  const openTranscriptSession = useCallback((id: SessionId) => { void selectSession(id) }, [selectSession])
  const selected = snapshot.selected
  const selectedRow = snapshot.sessions.find(session => session.header.id === selected)
  const childSessions = selected === undefined ? []
    : snapshot.sessions.filter(session => session.header.parentSession === selected && session.header.origin === 'subagent')
  const [tabSelection, setActiveTab] = useState('conversation')
  const tabs = [{ key: 'conversation', label: t('chatMode') }, { key: 'trajectory', label: t('trajectoryTab') }, ...extraTabs]
  const activeTab = tabs.some(tab => tab.key === tabSelection) ? tabSelection : 'conversation'
  const openRevision = snapshot.conversationOpenRevision
  const [visited, setVisited] = useState({ session: selected, openRevision })
  if (visited.session !== selected || visited.openRevision !== openRevision) {
    setVisited({ session: selected, openRevision })
    setActiveTab('conversation')
  }
  const readOnly = snapshot.readOnly === true
  const [draft, setDraft] = useState('')
  const draftRef = useRef(draft)
  const draftVersion = useRef(0)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const caretRef = useRef(0)
  const composerListeners = useRef(new Set<() => void>())
  // Publish the draft surface the trigger menu reads and rewrites. The menu
  // spans installations, so it cannot hold React state from here.
  useEffect(() => {
    bindComposer({
      // One ref owns the draft: draftRef is what the textarea and the draft
      // cache already use, so publishing from it cannot disagree with them.
      getSnapshot: () => ({ text: draftRef.current, caret: caretRef.current, revision: draftVersion.current }),
      subscribe: (listener: () => void) => {
        composerListeners.current.add(listener)
        return () => { composerListeners.current.delete(listener) }
      },
      replaceToken: (span, replacement) => {
        const current = draftRef.current
        const next = `${current.slice(0, span.start)}${replacement}${current.slice(span.end)}`
        draftVersion.current++
        draftRef.current = next
        caretRef.current = span.start + replacement.length
        setDraft(next)
        for (const listener of composerListeners.current) listener()
      },
    })
    // A composer that mounts with a restored draft publishes no keystroke, so
    // the pipeline would not learn the draft until the user typed.
    for (const listener of composerListeners.current) listener()
    return () => {
      bindComposer(undefined)
      composerListeners.current.clear()
    }
  }, [bindComposer])
  // The `/` palette reads the draft it is filtering and completes it with the
  // picked line. `selected` is the Session whose catalog it fetched.
  const completeCommand = (line: string): void => {
    const next = `${line} `
    draftVersion.current++
    draftRef.current = next
    caretRef.current = next.length
    setDraft(next)
    editorRef.current?.focus()
    editorRef.current?.setSelectionRange(next.length, next.length)
    for (const listener of composerListeners.current) listener()
  }
  const palette = useCommandPalette(commands, readOnly ? undefined : selected, completeCommand)
  const [files, setFiles] = useState<readonly File[]>([])
  const filesRef = useRef(files)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [stagedFiles, setStagedFiles] = useState<readonly StagedFileDraft[]>([])
  const stagedFilesRef = useRef(stagedFiles)
  stagedFilesRef.current = stagedFiles
  const [fileNotices, setFileNotices] = useState<readonly AttachmentRejection[]>([])
  // The rail callbacks read the current model controls without re-binding on
  // every snapshot publish.
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  /**
   * Hold general files on the file rail.
   *
   * The image rail calls this for the files its raster rules refuse, and the
   * file rail calls it for its own picks, so both kinds of delivery end here.
   * @param incoming - candidate files; already-held and empty ones are dropped.
   */
  const addStagedFiles = useCallback((incoming: readonly File[]): void => {
    if (incoming.length === 0) return
    const batch = classifyAttachments(incoming,
      { images: filesRef.current, files: stagedFilesRef.current.map(draft => draft.file) },
      snapshotRef.current.modelControls?.images)
    setFileNotices(batch.rejected)
    if (batch.files.length === 0) return
    const next: readonly StagedFileDraft[] = [
      ...stagedFilesRef.current, ...batch.files.map(file => ({ file })),
    ]
    stagedFilesRef.current = next
    setStagedFiles(next)
  }, [])
  const removeStagedFile = useCallback((file: File): void => {
    const next = stagedFilesRef.current.filter(draft => draft.file !== file)
    stagedFilesRef.current = next
    setStagedFiles(next)
    setFileNotices([])
  }, [])
  /** Drop one recorded failure so the next send uploads that file again. */
  const retryStagedFile = useCallback((file: File): void => {
    const next = stagedFilesRef.current.map(draft =>
      draft.file === file ? { file: draft.file } : draft)
    stagedFilesRef.current = next
    setStagedFiles(next)
  }, [])
  const [pendingDefault, setPendingDefault] = useState<BusyEnterBehavior>(readPendingDefault)
  const [pendingDefaultError, setPendingDefaultError] = useState(false)
  const [presetSeat, setPresetSeat] = useState<NativeAgentPresetList>()
  const [stagedPreset, setStagedPreset] = useState<string>()
  const [pendingPreset, setPendingPreset] = useState<{ readonly sessionId: SessionId; readonly preset: string }>()
  const scrollRef = useRef<HTMLDivElement>(null)
  const followsTranscript = useRef(true)
  const followedSession = useRef(snapshot.selected)
  const ready = snapshot.state === 'ready' && snapshot.navigationPending !== true
  const selectedSessionReady = snapshot.state !== 'loading' && snapshot.state !== 'closed'
    && snapshot.selected !== undefined && snapshot.navigationPending !== true
  const acceptsPending = snapshot.state === 'sending' && snapshot.navigationPending !== true
  const inputReady = !readOnly && (ready || acceptsPending)
  const sending = snapshot.state === 'sending' || snapshot.state === 'cancelling'
  const hasConversation = snapshot.events.some(event => event.type === 'tool-workflow/run-start'
    || (isAppendSurfaceEvent(event) && deriveEventMessage(event)?.role !== 'system'))
  const workspace = snapshot.header?.cwd?.split(/[\\/]/).at(-1) ?? t('workspaceUnavailable')
  const selectedTitle = snapshot.sessions.find(session => session.header.id === selected)?.titleProjection
  const conversationTitle = selectedTitle?.status === 'resolved' ? selectedTitle.title
    : selectedTitle?.status === 'absent' ? t('untitledSession') : t('titleUnavailable')
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const current = tabs.findIndex(tab => tab.key === activeTab)
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = (current + 1) % tabs.length; break
      case 'ArrowLeft': next = (current + tabs.length - 1) % tabs.length; break
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      default: return
    }
    const tab = tabs[next]
    if (tab === undefined) return
    event.preventDefault()
    setActiveTab(tab.key)
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }
  useEffect(() => {
    if (pendingPreset === undefined) return
    if (selected !== pendingPreset.sessionId) {
      setPendingPreset(undefined)
      return
    }
    const mode = snapshot.modeControls
    if (snapshot.state !== 'ready' || mode === undefined) return
    setPendingPreset(undefined)
    const preset = pendingPreset.preset
    if (!mode.locked && mode.canSelect && mode.current !== preset
      && mode.options.some(option => option.id === preset)) {
      void selectPreset(preset)
    }
  }, [selected, snapshot.state, snapshot.modeControls, pendingPreset, selectPreset])
  const stagePreset = (id: string): void => {
    setStagedPreset(id)
  }
  const startWorkspaceWithPreset = (start: WorkspaceStart): WorkspaceStart => {
    const preset = stagedPreset
    setStagedPreset(undefined)
    return async (trust) => {
      const sessionId = await start(trust)
      if (sessionId !== undefined && preset !== undefined) setPendingPreset({ sessionId, preset })
      return sessionId
    }
  }
  useEffect(() => {
    const lifetime = new AbortController()
    const unsubscribe = subscribePendingDefault(setPendingDefault)
    const refreshPreference = async (): Promise<void> => {
      const description = await settingsActions.settingsDescribe(lifetime.signal)
      if (lifetime.signal.aborted) return
      const namespace = description.namespaces.find(row => row.namespace === 'ui-conversation')
      const value = namespace === undefined ? readPendingDefault() : namespace.value.busyEnter as BusyEnterBehavior
      setPendingDefault(value)
      announcePendingDefaultChanged(value)
      setPendingDefaultError(false)
    }
    const refreshPresetSeat = async (): Promise<void> => {
      try {
        const roster = await settingsActions.agentPresetsList(lifetime.signal)
        if (lifetime.signal.aborted) return
        setPresetSeat(roster)
      } catch {
        if (!lifetime.signal.aborted) setPresetSeat(undefined)
      }
    }
    void (async () => {
      try {
        void refreshPresetSeat()
        await refreshPreference()
        for await (const event of settingsActions.settingsEvents(lifetime.signal)) {
          if (event.type === 'settings/document-updated' && event.namespace === 'ui-conversation') {
            await refreshPreference()
          }
          if (event.type === 'agent-presets/updated') {
            await refreshPresetSeat()
          }
          if (event.type === 'llm/adapters-updated' || event.type === 'accounts/changed'
            || event.type === 'settings/document-updated' && event.namespace === 'agent-default-model') {
            requestModelControlsRefresh()
          }
        }
      } catch {
        if (!lifetime.signal.aborted) setPendingDefaultError(true)
      }
    })()
    return () => { lifetime.abort(); unsubscribe() }
  }, [settingsActions, requestModelControlsRefresh])
  useLayoutEffect(() => {
    if (followedSession.current !== snapshot.selected) {
      if (followedSession.current !== undefined) {
        keepDraft(followedSession.current, { text: draftRef.current, files: filesRef.current })
      }
      const saved = snapshot.selected === undefined ? undefined : takeDraft(snapshot.selected)
      followedSession.current = snapshot.selected
      draftVersion.current++
      draftRef.current = saved?.text ?? ''
      filesRef.current = saved?.files ?? []
      setDraft(draftRef.current)
      setFiles(filesRef.current)
      followsTranscript.current = true
    }
    const scroll = scrollRef.current
    if (scroll !== null && hasConversation && followsTranscript.current) scroll.scrollTop = scroll.scrollHeight
  }, [snapshot.selected, snapshot.events, snapshot.liveText, hasConversation, keepDraft, takeDraft])
  useLayoutEffect(() => {
    if (activeTab !== 'conversation' || !followsTranscript.current) return
    const scroll = scrollRef.current
    if (scroll !== null) scroll.scrollTop = scroll.scrollHeight
  }, [activeTab])
  /**
   * Resolve a submitted draft to the command line the Host should execute.
   *
   * The palette caches the catalog for the Session, but a pasted complete line
   * may be submitted before that fetch settles; reading it here keeps the
   * decision identical for typed and pasted lines.
   * @param sessionId - Session whose owner owns the command scope.
   * @param text - submitted composer text.
   * @returns the command line, or undefined when the draft is ordinary text.
   */
  const commandLineFor = async (sessionId: SessionId, text: string): Promise<string | undefined> => {
    if (!text.trimStart().startsWith('/')) return undefined
    const catalog = palette.catalog.length > 0
      ? palette.catalog
      : toChoices(await commands.commands(sessionId))
    return commandLineOfDraft(text, catalog)
  }
  const submit = (placement?: 'queued' | 'steering'): void => {
    if (!inputReady || snapshot.selected === undefined || snapshot.submissionBusy) return
    if (acceptsPending && (draft.trim() === '' || files.length > 0 || stagedFiles.length > 0)) return
    if (!acceptsPending && draft.trim() === '' && files.length === 0 && stagedFiles.length === 0) return
    const version = ++draftVersion.current
    if (acceptsPending) {
      void submitPending(draft, placement ?? composerPendingDefault(pendingDefault)).then((success) => {
        if (success && draftVersion.current === version) {
          draftRef.current = ''
          filesRef.current = []
          setDraft('')
          setFiles([])
        }
      })
      return
    }
    const sessionId = snapshot.selected
    const text = draft
    const attachments = files
    // General files stay on the rail until the send settles: a refused upload
    // must keep its chip so the retry does not need the file picked again.
    const staged = stagedFilesRef.current
    const toUpload = staged.map(draft => draft.file)
    const clear = (): void => {
      draftRef.current = ''
      filesRef.current = []
      setDraft('')
      setFiles([])
    }
    /** Put the submitted text back when the send or command did not take it. */
    const restore = (): void => {
      if (followedSession.current !== sessionId) {
        keepDraft(sessionId, { text, files: attachments })
      } else if (draftRef.current === '' && filesRef.current.length === 0) {
        draftRef.current = text
        filesRef.current = attachments
        setDraft(text)
        setFiles(attachments)
      }
    }
    const prompt = (): void => {
      clear()
      void send(text, attachments, toUpload).then((success) => {
        if (!success) restore()
      }, (error: unknown) => {
        // A refused upload is a local failure: record it on every draft that was
        // in flight so each chip offers its own retry.
        const message = error instanceof Error ? error.message : String(error)
        const failed = toUpload.reduce<readonly StagedFileDraft[]>(
          (current, file) => settleUpload(current, file, { error: message }), stagedFilesRef.current)
        stagedFilesRef.current = failed
        setStagedFiles(failed)
      })
    }
    // Attachments belong to a model turn; a slash command takes text only.
    if (attachments.length > 0 || toUpload.length > 0) {
      prompt()
      return
    }
    void commandLineFor(sessionId, text).then((line) => {
      if (line === undefined) {
        prompt()
        return
      }
      clear()
      void commands.executeCommand(sessionId, line).then(() => followCommandTurn(sessionId), (error: unknown) => {
        restore()
        console.error('[native-application] command execution failed:', error)
      })
    }, (error: unknown) => {
      // A refused catalog read must not send a command line to the model as ordinary text.
      reportError(error)
    })
  }
  const composer = <form className={css.composerForm} onSubmit={(event) => {
    event.preventDefault()
    submit()
  }}>
    <NativePendingSubmissions snapshot={snapshot} changePending={changePending} editPending={editPending}
      refresh={refreshPendingSubmissions} t={t} />
    <ChatComposerCard>
      <NativeComposerFiles drafts={stagedFiles}
        onChange={(next) => { addStagedFiles(next) }}
        onRemove={(file) => { removeStagedFile(file) }}
        onRetry={(file) => { retryStagedFile(file) }}
        disabled={!ready || snapshot.selected === undefined}
        inputRef={fileInputRef} t={t} />
      {snapshot.modelControls?.images === undefined ? null : <NativeComposerAttachments
        files={files} onChange={(nextFiles) => { filesRef.current = nextFiles; setFiles(nextFiles) }}
        onReject={(rejected) => { addStagedFiles(rejected) }}
        limits={snapshot.modelControls.images} disabled={!ready || snapshot.selected === undefined}
        inputRef={imageInputRef} t={t}
      />}
      {fileNotices.length === 0 ? null : <ul className={css.notices} role="status" aria-live="polite">
        {fileNotices.map(notice => <li key={notice}>{t(notice)}</li>)}
      </ul>}
      <label className={css.editorLabel}>
        <span className={css.visuallyHidden}>{t('prompt')}</span>
        <textarea ref={editorRef} className={css.editor} aria-label={t('prompt')}
          placeholder={t(snapshot.selected === undefined ? 'composerChooseWorkspace' : 'composerPlaceholder')}
          value={draft} disabled={!inputReady || snapshot.selected === undefined || snapshot.submissionBusy}
          onSelect={(event) => { caretRef.current = event.currentTarget.selectionStart }}
          onChange={(event) => {
            draftVersion.current++
            draftRef.current = event.target.value
            setDraft(event.target.value)
            // The palette filters on the caret, not just the text: typing `/`
            // in the middle of a paragraph must not open it.
            caretRef.current = event.target.selectionStart
            for (const listener of composerListeners.current) listener()
            palette.observe(event.target.value, event.target.selectionStart)
          }} rows={1}
          onKeyDown={(event) => {
            // The palette claims ArrowUp/Down/Enter/Escape/Tab only while it is
            // open WITH a row, so Escape still stops a turn and Enter still
            // sends a message that merely begins with a slash.
            if (palette.keydown(event)) return
            if (event.key === 'Escape' && sending && snapshot.state !== 'cancelling'
              && !event.nativeEvent.isComposing
              && legacyKeyCode(event.nativeEvent) !== 229) {
              event.preventDefault()
              cancel()
              return
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (acceptsPending && (event.metaKey || event.ctrlKey)) {
                const alternate = composerPendingDefault(pendingDefault) === 'steering' ? 'queued' : 'steering'
                submit(alternate)
              } else {
                submit()
              }
            }
          }} />
        {snapshot.selected === undefined ? null : renderSlot('native.conversation.overlay', { sessionId: snapshot.selected })}
        {palette.open
          ? <CommandPaletteMenu rows={palette.rows} selected={palette.selected} editor={editorRef.current}
            onSelect={(name) => {
              // A pointer pick goes through the same path as a keyboard pick, so
              // both submit exactly what `commandLine` builds.
              const choice = palette.rows.find(row => row.name === name)
              if (choice !== undefined) palette.pick(choice)
            }}
            onClose={() => { palette.close() }} />
          : null}
      </label>
      <ChatComposerToolbar>
        <div className={css.toolbarOptions}>
          {snapshot.modelControls?.images === undefined ? null : <NativeComposerImagePicker inputRef={imageInputRef}
            disabled={!ready || snapshot.selected === undefined} t={t} />}
          <ModelControls snapshot={snapshot}
            selectPlanMode={selectPlanMode} selectPermissionPreset={selectPermissionPreset} t={t} />
        </div>
        <div className={css.toolbarActions}>
          <ModelPickerControl snapshot={snapshot} selectModel={selectModel} refreshModelControls={refreshModelControls} t={t} />
          {acceptsPending ? <>
            <Button type="button" size="sm" disabled={snapshot.submissionBusy || draft.trim() === '' || files.length > 0}
              onClick={() => { submit('queued') }}>{t('queueMessage')}</Button>
            <Button type="button" size="sm" disabled={snapshot.submissionBusy || draft.trim() === '' || files.length > 0}
              onClick={() => { submit('steering') }}>{t('steerMessage')}</Button>
          </> : null}
          {sending
            ? <ChatComposerButton kind="stop" label={t('cancel')} disabled={snapshot.state === 'cancelling'} onClick={cancel} />
            : <ChatComposerButton kind="send" label={t('send')} type="submit"
              disabled={!ready || snapshot.selected === undefined
                || (draft.trim().length === 0 && files.length === 0)} />}
        </div>
      </ChatComposerToolbar>
    </ChatComposerCard>
    {selected === undefined ? null : <NativeStatusLine events={snapshot.events} locale={activeLocale} t={t} />}
    {acceptsPending && (files.length > 0 || pendingDefaultError)
      ? <p className={css.inputHint}>{t(files.length > 0 ? 'pendingTextOnly' : 'busySendPreferenceUnavailable')}</p>
      : null}
  </form>
  const errorCard = snapshot.error === undefined ? null : <ConversationError className={css.error} error={snapshot.error} t={t}
    onOpenModelSettings={requestNativeModelSettings} />
  const trajectory = selected === undefined ? null : <NativeTrajectoryPanel key={selected} events={snapshot.events}
    active={activeTab === 'trajectory'}
    locale={activeLocale} renderImages={activeTab === 'trajectory' ? ({ images }) => images.map((image, index) =>
      'attachment' in image
        ? <NativeMessageImage key={`${image.attachment.attachmentId}:${index}`}
          image={image.attachment} sessionId={selected} loadImage={loadImage} t={t} />
        : null) : undefined} />
  return <>
    <main className={css.page}>
      <h1 className={css.visuallyHidden}>{t('title')}</h1>
      <header className={css.header}>
        <div className={css.headerTop}>
          <div className={css.heading}>
            {selected === undefined ? null : <>
              <strong className={css.sessionTitle} title={conversationTitle}>{conversationTitle}</strong>
              <ConversationModeLabel snapshot={snapshot} selectPreset={selectPreset} t={t} />
              {selectedRow === undefined ? null : <ChildTranscriptAction sessions={childSessions}
                runningCount={selectedRow.runningSubagentCount} ready={selectedSessionReady}
                inspectChildren={inspectChildren} t={t} />}
            </>}
          </div>
          <nav aria-label={t('conversationActions')} className={css.actions}>
            {selected === undefined ? null : renderSlot('native.conversation.actions', {})}
          </nav>
        </div>
        {selected === undefined ? null : <div role="tablist" aria-label={t('conversationTabs')} className={css.tabs}>
          {tabs.map((tab) => {
            const Icon = conversationTabIcons.get(tab.key)
            return <button key={tab.key} id={`native-${tab.key}-tab`} type="button" role="tab"
              aria-controls={`native-${tab.key}-panel`} aria-selected={activeTab === tab.key}
              tabIndex={activeTab === tab.key ? 0 : -1} onKeyDown={onTabKeyDown}
              data-active={activeTab === tab.key || undefined}
              onClick={() => { setActiveTab(tab.key) }}>
              {Icon === undefined ? null : <span className={css.tabIcon} aria-hidden="true"><Icon size={14} /></span>}
              <span className={css.tabLabel}>{tab.label}</span>
            </button>
          })}
        </div>}
        {activeTab === 'conversation' ? null : errorCard}
      </header>
      {selected === undefined || !readOnly && !hasConversation && activeTab === 'conversation'
        ? <section className={css.empty} role={selected === undefined ? undefined : 'tabpanel'}
          id={selected === undefined ? undefined : 'native-conversation-panel'}
          aria-labelledby={selected === undefined ? undefined : 'native-conversation-tab'}>
          <ChatMascotHero atlasUrl="/brand/kitsune-sprites.png" placement="hero" state="idle"
            characterLabel={t('petCharacter')} speech={t('petSpeech')}
            pauseLabel={t('petPause')} enableMotionLabel={t('petEnableMotion')} resumeLabel={t('petResume')} />
          <div className={css.welcome}>
            <ChatWelcome eyebrow={t('heroEyebrow')} title={t('heroHeadline')} badge={t('heroPreview')}
              tagline={t('heroTagline')} mark={<FishLogo size={34} />} />
          </div>
          <div className={css.contextRow}>
            <WorkspaceChooser label={selected === undefined ? t('chooseWorkspace') : workspace}
              currentWorkspaceId={snapshot.sessions.find(session => session.header.id === selected)?.workspaceId}
              selected={selected !== undefined} ready={ready} listWorkspaces={listWorkspaces}
              chooseWorkspace={id => startWorkspaceWithPreset(trust => chooseWorkspace(id, trust))}
              addWorkspace={path => startWorkspaceWithPreset(trust => addWorkspace(path, trust))}
              listDirectory={listDirectory} createDirectory={createDirectory}
              t={t} />
            {selected === undefined ? <AgentPresetSeat roster={presetSeat}
              stagedPreset={stagedPreset} stagePreset={stagePreset} t={t} /> : null}
          </div>
          {errorCard}
          {selected === undefined ? null : <div role="tabpanel" id="native-trajectory-panel"
            aria-labelledby="native-trajectory-tab" hidden>{trajectory}</div>}
          {composer}
        </section>
        : <>
          <div role="tabpanel" id="native-conversation-panel" aria-labelledby="native-conversation-tab"
            className={css.scroll} data-native-transcript-scroll hidden={activeTab !== 'conversation'} ref={scrollRef} onScroll={(event) => {
              const element = event.currentTarget
              followsTranscript.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
            }}>
            {todos === null ? null : <aside className={css.todos} aria-label={t('todos')}>
              <h2>{t('todos')}</h2>
              <ul>{todos.map(todo => <li key={todo.content} data-todo-status={todo.status}>
                <span>{t(todo.status)}</span>: {todo.content}
              </li>)}</ul>
            </aside>}
            <section aria-label={t('facts')}>
              <NativeTranscript snapshot={snapshot} sessionId={selected} locale={activeLocale} loadImage={loadImage}
                markdownLabels={markdownLabels} imageGroupClassName={css.images} truncatedClassName={css.extra}
                activity={sending && snapshot.liveText === undefined ? t(snapshot.state) : undefined} t={t} renderSlot={renderSlot}
                openSession={openTranscriptSession} />
              {activeTab === 'conversation' ? errorCard : null}
            </section>
          </div>
          <div role="tabpanel" id="native-trajectory-panel" aria-labelledby="native-trajectory-tab"
            className={css.trajectoryTabPanel}
            hidden={activeTab !== 'trajectory'}>
            {trajectory}
          </div>
          {extraTabs.map(tab =>
            <div key={tab.key} role="tabpanel" id={`native-${tab.key}-panel`} aria-labelledby={`native-${tab.key}-tab`}
              className={css.extensionTabPanel} hidden={activeTab !== tab.key}>
              {activeTab === tab.key ? renderSlot('native.conversation.tab', { sessionId: selected }, { entryKey: tab.key }) : null}
            </div>)}
          {readOnly ? null : <div className={css.composerArea} hidden={activeTab !== 'conversation' && activeTab !== 'trajectory'}>
            {snapshot.human === undefined ? null : <div className={css.human}><HumanInteraction key={snapshot.human.id}
              answerHuman={answerHuman} prompt={snapshot.human}
              disabled={snapshot.answeringHuman === true || snapshot.state !== 'sending'} locale={activeLocale} /></div>}
            <NativeSessionGoal events={snapshot.events} locale={activeLocale} />{composer}
          </div>}
        </>}
    </main>
  </>
}

/** Minimal native application selected by the explicit native-web profile. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-client-native-application', targets: ['client'],
  requires: ['clientNativeSession', 'clientNativeWorkspace', 'clientNativeDirectoryPicker', 'clientSlots', 'clientLocale', 'clientNativeTheme'], optional: ['clientNativeCommands'],
  provides: ['clientApplication', 'clientNativeConversation', 'clientNativeComposer'],
  resolve(input) {
    if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['locale', 'maxLiveTextChars', 'maxLiveEvents'].includes(key)))) throw new TypeError('native conversation: invalid configuration')
    const locale = input !== undefined && 'locale' in input ? input.locale : undefined
    if (locale !== undefined && locale !== 'en' && locale !== 'zh') throw new TypeError('native conversation: locale must be en or zh')
    const maxLiveTextChars = input !== undefined && 'maxLiveTextChars' in input ? input.maxLiveTextChars : undefined
    const maxLiveEvents = input !== undefined && 'maxLiveEvents' in input ? input.maxLiveEvents : undefined
    if (typeof maxLiveTextChars !== 'number' || !Number.isSafeInteger(maxLiveTextChars) || maxLiveTextChars < 1
      || typeof maxLiveEvents !== 'number' || !Number.isSafeInteger(maxLiveEvents) || maxLiveEvents < 1) throw new TypeError('native conversation: invalid live presentation limits')
    return (context) => {
      const client = context.require('clientNativeSession')
      const commands = context.optional('clientNativeCommands') ?? client
      const workspaceClient = context.require('clientNativeWorkspace')
      const directoryPicker = context.require('clientNativeDirectoryPicker')
      const slots = context.require('clientSlots')
      const clientLocale = context.require('clientLocale')
      const clientTheme = context.require('clientNativeTheme')
      context.own(clientLocale.register('nativeApplication', { en, zh }))
      if (locale !== undefined) clientLocale.setLocale(locale)
      const side = new NativeConversationController(client, { maxLiveTextChars, maxLiveEvents })
      const sideDrafts = new Map<SessionId, { readonly text: string }>()
      const sideSeeds = new WeakMap<object, 'pending' | 'applied'>()
      let sideLoaded: Promise<void> | undefined
      let sideNavigation: Promise<unknown> = Promise.resolve()
      let mainHandoff: { readonly id: SessionId } | undefined
      const waitUntilSideReady = (): Promise<void> => {
        context.signal.throwIfAborted()
        if (side.getSnapshot().state !== 'loading') return Promise.resolve()
        return new Promise((resolve, reject) => {
          const unsubscribe = side.subscribe(() => {
            if (side.getSnapshot().state === 'loading') return
            context.signal.removeEventListener('abort', abort)
            unsubscribe()
            resolve()
          })
          const abort = (): void => {
            unsubscribe()
            reject(new Error('Native side conversation disposed', { cause: context.signal.reason }))
          }
          context.signal.addEventListener('abort', abort, { once: true })
        })
      }
      const controller = new NativeConversationController(client, { maxLiveTextChars, maxLiveEvents }, async (id) => {
        mainHandoff = { id }
        const release = (): void => { mainHandoff = undefined }
        try {
          await sideNavigation
          context.signal.throwIfAborted()
          if (side.getSnapshot().selected === id) {
            await waitUntilSideReady()
            await side.deselect()
          }
          return release
        } catch (error) {
          release()
          throw error
        }
      })
      const sideActions: SideChatActions = {
        ...createSideChatModelActions(side),
        create: workspaceId => workspaceClient.createWorkspaceSession(workspaceId, context.signal),
        open: (id, signal) => {
          const selection = sideNavigation.then(async () => {
            context.signal.throwIfAborted()
            signal.throwIfAborted()
            await (sideLoaded ??= side.load())
            await waitUntilSideReady()
            context.signal.throwIfAborted()
            signal.throwIfAborted()
            if (mainHandoff?.id === id || controller.getSnapshot().selected === id) return false
            const opened = await side.open(id)
            await waitUntilSideReady()
            signal.throwIfAborted()
            return opened
          })
          sideNavigation = selection.catch(() => {})
          return selection
        },
        draft: id => sideDrafts.get(id),
        setDraft: (id, text) => { if (text === '') sideDrafts.delete(id); else sideDrafts.set(id, { text }) },
        clearDraft: (id, expected) => sideDrafts.get(id) === expected && sideDrafts.delete(id),
        send: async (id, text) => {
          const snapshot = side.getSnapshot()
          return snapshot.selected === id && snapshot.state === 'ready' && await side.send(text)
        },
        cancel: side.cancel.bind(side),
        answerHuman: side.answerHuman.bind(side), loadImage: side.image.bind(side),
        claimSeed: (seed) => {
          if (sideSeeds.has(seed)) return false
          sideSeeds.set(seed, 'pending')
          return true
        },
        finishSeed: (seed, applied) => { if (applied) sideSeeds.set(seed, 'applied'); else sideSeeds.delete(seed) },
      }
      context.own(() => side.close())
      const sidePicker = createSideChatPicker(sideActions)
      const childSelections = new Map<SessionId, { id: SessionId; revision: number | undefined }>()
      const childLabel = clientLocale.bind('nativeApplication')
      context.effect(slots.inject('native.rightbar.section', () => slots.register({
        name: 'native.rightbar.section', key: 'childSessions', label: () => childLabel('childTranscripts'), locale: 'nativeApplication',
        inject: () => ({ hooks: { conversation: controller, locale: clientLocale } }),
      }, ({ sessionId, useConversation, useLocale, t }) => {
        const rows = useConversation(value => value.sessions)
        const inspection = useConversation(value => value.childInspection)
        const locale = useLocale(value => value.locale)
        const requested = childInspectionForWorkspace(sessionId, rows, inspection)
        const remembered = childSelections.get(sessionId)
        const preferred = requested?.revision === remembered?.revision ? remembered?.id : requested?.childSessionId ?? remembered?.id
        return <ChildTranscripts key={`${sessionId}:${requested?.revision ?? 0}`} parentSessionId={requested?.parentSessionId ?? sessionId} rows={rows} client={client}
          preferredChildId={preferred} rememberChild={(id) => { childSelections.set(sessionId, { id, revision: requested?.revision }) }}
          locale={locale} loadImage={(id, image, signal) => controller.image(id, image, signal)} t={t} />
      })))
      context.effect(slots.inject('native.rightbar.side-chat', () => slots.register({
        name: 'native.rightbar.side-chat', locale: 'nativeApplication',
        inject: () => ({
          hooks: { conversation: side, locale: clientLocale, pickers: sidePicker.store }, actions: sideActions, picker: sidePicker,
        }),
      }, (props: NativeSideChatOwnerProps & {
        useConversation: SnapshotSelectorHook<ConversationSnapshot>
        useLocale: SnapshotSelectorHook<NativeLocaleSnapshot>
        usePickers: SnapshotSelectorHook<SideChatPickers>
        picker: SideChatPickerActions
        actions: SideChatActions
        t: Translate
      }) => <SideChat key={props.sessionId} {...props} />)))
      const sendCancel = { requested: false }
      /** Read cancellation after the admitted send settles; `cancel` can flip it during the await. */
      const cancelRequested = (): boolean => sendCancel.requested
      const refreshModelControls = controller.refreshModelControls.bind(controller)
      const requestModelControlsRefresh = controller.requestModelControlsRefresh.bind(controller)
      const settingsActions = createNativeSettingsActions(client)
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
      context.provide('clientNativeConversation', controller)
      context.own(() => controller.close())
      // The composer's draft lives in the mounted surface, so the service reads
      // whatever that surface has published. The menu that consumes this is a
      // separate installation; before it mounts, the surface is absent and the
      // getter answers an empty draft rather than throwing at a caller that
      // only exists while the composer is on screen.
      let composerSurface: NativeComposerService | undefined
      const writableComposer = (): NativeComposerService | undefined =>
        controller.getSnapshot().readOnly === true ? undefined : composerSurface
      context.provide('clientNativeComposer', {
        getSnapshot: () => writableComposer()?.getSnapshot() ?? { text: '', caret: 0, revision: 0 },
        subscribe: (listener: () => void) => composerSurface?.subscribe(listener) ?? (() => {}),
        replaceToken: (span, replacement) => { writableComposer()?.replaceToken(span, replacement) },
      } satisfies NativeComposerService)
      context.own(() => { composerSurface = undefined })
      context.effect(slots.inject('sidebar.settings', () => slots.register({
        name: 'sidebar.settings', locale: 'nativeApplication',
        children: {
          'settings.plugins.tab': { kind: 'list', scope: 'root' },
          'settings.section': { kind: 'list', scope: 'root' },
        },
        inject: () => ({
          hooks: { locale: clientLocale, theme: clientTheme },
          // The settings pages and tabs are ledger facts: the shell projects the
          // registered entries instead of assuming which features are installed.
          ledger: {
            sections: () => slots.entries('settings.section').flatMap(entry => entry.options.id === undefined
              ? [] : [{ id: entry.options.id, order: entry.options.order ?? 0, label: resolveSlotLabel(entry.options.label) }]),
            tabs: () => slots.entries('settings.plugins.tab').flatMap(entry => entry.options.id === undefined
              ? [] : [{ id: entry.options.id, order: entry.options.order ?? 0, label: resolveSlotLabel(entry.options.label) }]),
            // Registrations come and go with their packages, so the shell has to
            // re-read the projection; without this the navigation keeps rows whose
            // page no longer renders.
            subscribe: (onChange: () => void) => {
              const offs = [slots.subscribe('settings.section', onChange), slots.subscribe('settings.plugins.tab', onChange)]
              return () => { for (const off of offs) off() }
            },
            version: () => slots.getVersion('settings.section') + slots.getVersion('settings.plugins.tab'),
          },
          settingsActions,
          refreshModelControls,
          requestModelControlsRefresh,
          setLocale: clientLocale.setLocale.bind(clientLocale),
          toggleTheme: clientTheme.toggle.bind(clientTheme),
          setThemePreference: clientTheme.setPreference.bind(clientTheme),
          setFontSize: clientTheme.setFontSize.bind(clientTheme),
        }),
      }, NativeSidebarSettings)))
      let extraTabs: readonly ConversationTabEntry[] = []
      const extraTabListeners = new Set<() => void>()
      const syncExtraTabs = (): void => {
        const entries = slots.entries('native.conversation.tab').flatMap(({ options }) => {
          const label = resolveSlotLabel(options.label)
          return options.key === undefined || label === undefined ? []
            : [{ key: options.key, label }]
        })
        if (entries.length === extraTabs.length && entries.every((entry, index) =>
          entry.key === extraTabs.at(index)?.key && entry.label === extraTabs.at(index)?.label)) return
        extraTabs = entries
        for (const listener of extraTabListeners) listener()
      }
      context.own(slots.subscribe('native.conversation.tab', syncExtraTabs))
      context.own(clientLocale.subscribe(syncExtraTabs))
      context.effect(slots.inject('main', () => slots.register({
        name: 'main', key: 'conversation', locale: 'nativeApplication',
        children: {
          'native.conversation.actions': { kind: 'list', scope: 'root' },
          'native.conversation.message.actions': { kind: 'list', scope: 'session' },
          'native.conversation.overlay': { kind: 'list', scope: 'root' },
          'native.conversation.tab': { kind: 'keyed', scope: 'root' },
        },
        inject: () => ({
          hooks: { conversation: controller, locale: clientLocale, extraTabs: {
            getSnapshot: () => extraTabs,
            subscribe: (listener: () => void) => {
              extraTabListeners.add(listener)
              return () => { extraTabListeners.delete(listener) }
            },
          } },
          settingsActions,
          bindComposer: (surface: NativeComposerService | undefined) => { composerSurface = surface },
          listWorkspaces: async () => (await workspaceClient.list(context.signal)).workspaces,
          chooseWorkspace: async (id: NativeWorkspace['workspaceId'], trust?: boolean) => {
            const navigation = controller.beginNavigation(true)
            try {
              const { sessionId } = trust === undefined
                ? await workspaceClient.connectWorkspace(id, context.signal)
                : await workspaceClient.connectWorkspace(id, context.signal, trust)
              await controller.idle()
              if (!controller.isCurrentNavigation(navigation)) return undefined
              await controller.select(sessionId)
              return controller.getSnapshot().selected === sessionId ? sessionId : undefined
            } catch (error: unknown) {
              if (!controller.isCurrentNavigation(navigation)) return undefined
              controller.releaseNavigation(navigation)
              throw error
            }
          },
          addWorkspace: async (path: string, trust?: boolean) => {
            const navigation = controller.beginNavigation(true)
            try {
              const { workspace } = await workspaceClient.create({ path, ...trust === undefined ? {} : { trust } }, context.signal)
              if (!controller.isCurrentNavigation(navigation)) return undefined
              const { sessionId } = trust === undefined
                ? await workspaceClient.connectWorkspace(workspace.workspaceId, context.signal)
                : await workspaceClient.connectWorkspace(workspace.workspaceId, context.signal, trust)
              await controller.idle()
              if (!controller.isCurrentNavigation(navigation)) return undefined
              await controller.select(sessionId)
              return controller.getSnapshot().selected === sessionId ? sessionId : undefined
            } catch (error: unknown) {
              if (!controller.isCurrentNavigation(navigation)) return undefined
              controller.releaseNavigation(navigation)
              throw error
            }
          },
          listDirectory,
          createDirectory: (path: string, name: string) => directoryPicker.createDirectory(path, name, context.signal),
          loadImage: controller.image.bind(controller),
          send: async (text: string, files: readonly File[], attachments: readonly File[] = []) => {
            sendCancel.requested = false
            const admitted = await controller.send(text, files, attachments)
            return admitted && !cancelRequested() && controller.getSnapshot().error === undefined
          },
          submitPending: controller.submitPending.bind(controller),
          changePending: controller.changePending.bind(controller),
          editPending: controller.editPending.bind(controller),
          refreshPendingSubmissions: controller.refreshPendingSubmissions.bind(controller),
          keepDraft: controller.keepDraft.bind(controller),
          takeDraft: controller.takeDraft.bind(controller),
          cancel: () => {
            controller.cancel()
            sendCancel.requested = controller.getSnapshot().state === 'cancelling'
          },
          answerHuman: controller.answerHuman.bind(controller),
          selectModel: controller.selectModel.bind(controller),
          selectPreset: controller.selectPreset.bind(controller),
          selectSession: async (id: SessionId) => { await controller.open(id) },
          inspectChildren: () => { controller.inspectChildren() },
          selectPlanMode: controller.selectPlanMode.bind(controller),
          selectPermissionPreset: controller.selectPermissionPreset.bind(controller),
          refreshModelControls,
          requestModelControlsRefresh,
          followCommandTurn: controller.followCommandTurn.bind(controller),
          reportError: controller.reportError.bind(controller),
        }),
      }, ({ useConversation, useLocale, useExtraTabs, settingsActions, bindComposer, listWorkspaces, chooseWorkspace, addWorkspace,
        listDirectory, createDirectory, loadImage, send, cancel, answerHuman, selectModel, selectPreset, selectSession, inspectChildren,
        selectPlanMode, selectPermissionPreset, submitPending, changePending, editPending, refreshPendingSubmissions,
        refreshModelControls, requestModelControlsRefresh, keepDraft, takeDraft, followCommandTurn, reportError, t, renderSlot }: {
        useConversation: SnapshotSelectorHook<ConversationSnapshot>
        useLocale: SnapshotSelectorHook<NativeLocaleSnapshot>
        useExtraTabs: SnapshotSelectorHook<readonly ConversationTabEntry[]>
        settingsActions: NativeSettingsActions
        bindComposer: (surface: NativeComposerService | undefined) => void
        listWorkspaces: () => Promise<readonly NativeWorkspace[]>
        chooseWorkspace: (id: NativeWorkspace['workspaceId'], trust?: boolean) => Promise<SessionId | undefined>
        addWorkspace: (path: string, trust?: boolean) => Promise<SessionId | undefined>
        listDirectory: (path?: string, signal?: AbortSignal) => Promise<DirectoryBrowserListing>
        createDirectory: NativeDirectoryPickerClient['createDirectory']
        loadImage: (sessionId: SessionId, image: NativeSessionImage, signal: AbortSignal) => Promise<Blob>
        send: (text: string, files: readonly File[], attachments?: readonly File[]) => Promise<boolean>
        cancel: () => void
        answerHuman: (prompt: NonNullable<ConversationSnapshot['human']>, answer: Parameters<NativeConversationController['answerHuman']>[1]) => Promise<void>
        selectModel: NativeConversationController['selectModel']
        selectPreset: NativeConversationController['selectPreset']
        selectSession: NativeConversationController['select']
        inspectChildren: () => void
        selectPlanMode: NativeConversationController['selectPlanMode']
        submitPending: NativeConversationController['submitPending']
        changePending: NativeConversationController['changePending']
        editPending: NativeConversationController['editPending']
        refreshPendingSubmissions: NativeConversationController['refreshPendingSubmissions']
        keepDraft: NativeConversationController['keepDraft']
        takeDraft: NativeConversationController['takeDraft']
        selectPermissionPreset: NativeConversationController['selectPermissionPreset']
        refreshModelControls: NativeConversationController['refreshModelControls']
        requestModelControlsRefresh: NativeConversationController['requestModelControlsRefresh']
        followCommandTurn: NativeConversationController['followCommandTurn']
        /** Surfaces a refused command catalog read; the draft stays in the composer. */
        reportError: NativeConversationController['reportError']
        t: Translate
        renderSlot: NativeConversationRenderSlot
      }) => <Conversation snapshot={useConversation(value => value)} useLocale={useLocale} extraTabs={useExtraTabs(value => value)}
        settingsActions={settingsActions} bindComposer={bindComposer} listWorkspaces={listWorkspaces} chooseWorkspace={chooseWorkspace}
        addWorkspace={addWorkspace} listDirectory={listDirectory} createDirectory={createDirectory}
        loadImage={loadImage} send={send}
        cancel={cancel} answerHuman={answerHuman} selectModel={selectModel} selectPreset={selectPreset}
        selectSession={selectSession}
        inspectChildren={inspectChildren}
        selectPlanMode={selectPlanMode} selectPermissionPreset={selectPermissionPreset}
        submitPending={submitPending} changePending={changePending} editPending={editPending}
        refreshPendingSubmissions={refreshPendingSubmissions}
        refreshModelControls={refreshModelControls} requestModelControlsRefresh={requestModelControlsRefresh}
        keepDraft={keepDraft} takeDraft={takeDraft}
        followCommandTurn={followCommandTurn}
        reportError={reportError}
        commands={commands}
        t={t} renderSlot={renderSlot} />)))
      context.provide('clientApplication', { render: () => <NativeOnboarding client={client} localeService={clientLocale}
        themeService={clientTheme}>{slots.renderSlot('root', {})}</NativeOnboarding> })
      void controller.load()
    }
  },
}
