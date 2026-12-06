/** Session title and selected-scope projections for Native Client compositions. */
import type { ReactNode } from 'react'
import type {
  HostObservable,
  ScopedStandardSourceBinding,
  SlotScopeAdapter,
  StandardSourceBinding,
} from '@redspark/rsh-client-ui-slots'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { SessionEvent, SessionHeader, SessionId } from '@redspark/rsh-session/types'
import type { MessageId } from '@redspark/rsh-llm/brand'
import { workspaceTitleOf } from '@redspark/rsh-util-workspace-path'
import type { NativeSessionListItem } from '@redspark/rsh-client-native-session/native'
import type {} from '@redspark/rsh-client-ui-renderer/native'
import { renderSessionArea } from './client/session-provider.tsx'

/** Owner currency of the trigger menu's seat above the composer. */
export interface NativeOverlayOwnerProps {
  /** Session whose composer owns the menu; absent when none is selected. */
  readonly sessionId: SessionId
}

/** Owner currency of the per-message action strip inside the Native transcript. */
export interface NativeMessageActionsOwnerProps {
  /** Durable identity of the assistant message the actions address. */
  messageId: MessageId
}

declare module '@redspark/rsh-client-ui-slots' {
  interface SessionStandardProps {
    /** Session identity used for Session-scoped slot bindings. */
    sessionId: SessionId
  }
  interface SlotMap {
    /** Actions adjacent to the Native Session presentation header. */
    'native.conversation.actions': { kind: 'list'; scope: 'root' }
    /**
     * Ordered actions for one finalized Native assistant message.
     *
     * The scope is `session` (the entry is injected with the Session id the
     * transcript is rendering); the addressed message travels through the
     * owner props, exactly as the browser-side `conversation.chat.assistant-actions`
     * delivers it. A fresh `id` adds an action and reusing one replaces that
     * entry. With no entries the transcript's standard row (copy plus the
     * token/duration/time metadata) still renders.
     */
    'native.conversation.message.actions': {
      kind: 'list'
      scope: 'session'
      owner: NativeMessageActionsOwnerProps
    }
    /**
     * The trigger menu's seat above the composer, one occupant per Session.
     *
     * The composer declares it because it owns where the menu sits; the trigger
     * pipeline fills it, because the pipeline owns the rows.
     */
    'native.conversation.overlay': { kind: 'list'; scope: 'root'; owner: NativeOverlayOwnerProps }
  }
}

/** Native shell projection over the sole Native Conversation controller. */
export interface NativeSessionPresentation {
  /** Current title; undefined while no stored Session is selected. */
  readonly currentTitle: HostObservable<string | undefined>
  /** Apply the Native Session title and header projection to one listed Session. */
  displayTitle(session: NativeSessionListItem): string
}

/** Minimum Session facts needed by independently installed Native UI modules. */
export interface NativeConversationSnapshot {
  /** Currently selected durable Session header. */
  readonly header?: SessionHeader | undefined
  /** Host-ordered durable Session index. */
  readonly sessions: readonly NativeSessionListItem[]
  /** Selected identity, if any. */
  readonly selected?: SessionId | undefined
  /** The selected subagent is a read-only transcript. */
  readonly readOnly?: true | undefined
  /** Requested child transcript view, scoped to the selected parent. */
  readonly childInspection?: NativeChildInspection | undefined
  /** Durable events already read for the selected Session, in log order. */
  readonly events?: readonly SessionEvent[] | undefined
  /** Fork prefix excluded from the selected Session's own events; absent means zero. */
  readonly inheritedEventCount?: number | undefined
  /** Readiness of the sole Native Conversation controller. */
  readonly state: 'loading' | 'ready' | 'sending' | 'cancelling' | 'closed'
  /** Whether a new Session connection currently blocks composer submissions. */
  readonly navigationPending?: boolean | undefined
  /** Last rejected Native Session operation, when one is visible to the shell. */
  readonly error?: string | undefined
}

/** Keep a child transcript request independent of the main Session selection. */
export interface NativeChildInspection {
  readonly parentSessionId: SessionId
  readonly childSessionId?: SessionId | undefined
  readonly revision: number
}

/** Report whether `sessionId` is `workspaceId` or a descendant in the Session index.
 * @param workspaceId - Workspace whose selected root owns the viewer.
 * @param sessionId - candidate Session.
 * @param sessions - Host-ordered Session index.
 * @returns whether the candidate belongs to that Workspace.
 */
export function sessionUnderWorkspace(workspaceId: SessionId, sessionId: SessionId,
  sessions: readonly { readonly header: { readonly id: SessionId; readonly parentSession?: SessionId | undefined } }[],
): boolean {
  const seen = new Set<SessionId>()
  let current: SessionId | undefined = sessionId
  while (current !== undefined && !seen.has(current)) {
    if (current === workspaceId) return true
    seen.add(current)
    current = sessions.find(row => row.header.id === current)?.header.parentSession
  }
  return false
}

/** Keep an addressed child request when its parent belongs to the selected Workspace.
 * @param workspaceId - selected root Session.
 * @param sessions - Host-ordered Session index.
 * @param inspection - pending child transcript request.
 * @returns the request when the selected Workspace should show it.
 */
export function childInspectionForWorkspace(workspaceId: SessionId,
  sessions: readonly { readonly header: { readonly id: SessionId; readonly parentSession?: SessionId | undefined } }[],
  inspection: NativeChildInspection | undefined,
): NativeChildInspection | undefined {
  if (inspection === undefined || !sessionUnderWorkspace(workspaceId, inspection.parentSessionId, sessions)) return undefined
  return inspection
}

/** Apply the legacy display-label order to the Host title projection and Session header facts. */
function nativeSessionDisplayTitle(session: NativeSessionListItem): string {
  if (session.titleProjection.status === 'resolved') return session.titleProjection.title
  const directoryTitle = workspaceTitleOf(session.header.cwd ?? '')
  return directoryTitle === '' ? session.header.id : directoryTitle
}

/** UI-facing operations over the one Native Session controller. */
export interface NativeConversationService {
  /** Read the current controller snapshot. */
  getSnapshot(): NativeConversationSnapshot
  /** Subscribe to controller-owned state changes. */
  subscribe(listener: () => void): () => void
  /** Create and select a Host-owned Session. */
  create(): Promise<void>
  /** Clear the selected Session and return to the empty conversation state. */
  clear(): void
  /** Reserve the next navigation token.
   * @param disableSending - whether to block submissions while navigation resolves.
   * @returns next navigation token.
   */
  beginNavigation(disableSending?: boolean): number
  /** Check whether a navigation token is still current. */
  isCurrentNavigation(token: number): boolean
  /** Drop a Session's saved draft after it is archived or removed.
   * @param id - owning Session.
   */
  discardDraft(id: SessionId): void
  /** Wait for controller operations already in flight to settle.
   * @returns completion after no tracked operations remain pending.
   */
  idle(): Promise<void>
  /** Release a current navigation's composer lock without exposing an error.
   * @param token - navigation token whose composer lock should be released.
   * @returns no value.
   */
  releaseNavigation(token: number): void
  /** Clear a current navigation's sending lock and expose its failure.
   * @param token - navigation token that failed.
   * @param error - failure returned by the navigation operation.
   * @returns no value.
   */
  failNavigation(token: number, error: unknown): void
  /** Select an identity from the Host-owned Session index. */
  select(id: SessionId): Promise<void>
  /** Show a stored Session or inspect its addressed child transcript through the selected parent.
   * @param id - Session to show.
   * @returns whether the requested view opened successfully.
   */
  open(id: SessionId): Promise<boolean>
  /** Clear the selected Session and its conversation projection, detaching a running turn without cancelling it.
   * @returns completion after any detached turn's view settles.
   * @throws If another operation such as loading is pending.
   */
  deselect(): Promise<void>
  /** Pin a durable title through the selected Host owner. */
  renameTitle(id: SessionId, title: string): Promise<void>
  /** Refresh a durable title through the selected Host provider or fallback. */
  refreshTitle(id: SessionId): Promise<void>
}

/**
 * The Native composer's draft and trigger surface.
 *
 * A trigger source answers candidates and resolves a pick; the composer owns
 * the text they are drawn over, the span they replace and the menu that renders
 * them. Publishing this as a service — rather than having the composer reach for
 * the trigger pipeline — is what keeps the dependency one-way: the pipeline
 * requires this conversation, so a conversation requiring it back would be a
 * cycle the installation planner refuses.
 */
export interface NativeComposerService {
  /** Draft and caret the trigger menu is anchored to. */
  /**
   * The draft, caret and revision the trigger detection stamps on a hit.
   *
   * A hit records the revision it was computed against so a pick can refuse to
   * rewrite a token the user has since typed over; the revision is the same one
   * the composer bumps on every accepted mutation.
   */
  getSnapshot(): { readonly text: string; readonly caret: number; readonly revision: number }
  /** Subscribe to draft and caret changes. */
  subscribe(listener: () => void): () => void
  /**
   * Replace the open trigger token with a picked reference.
   * @param span - the token span the menu recorded when it opened.
   * @param text - the mention text that replaces it.
   */
  replaceToken(span: { readonly start: number; readonly end: number }, text: string): void
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices {
    /** Sole Session and Agent UI authority supplied by Native Application. */
    clientNativeConversation: NativeConversationService
    /** Session-owned title source used by the Native shell frame. */
    clientNativeSessionPresentation: NativeSessionPresentation
    /** Draft, caret and token replacement owned by the Native composer. */
    clientNativeComposer: NativeComposerService
  }
}

export type { SessionId } from '@redspark/rsh-session/types'

/** Native Session presentation adapter; it does not own list or Session state. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-client-ui-session',
  targets: ['client'],
  requires: ['clientNativeConversation', 'clientSlots'],
  provides: ['clientNativeSessionPresentation'],
  resolve: () => (context) => {
    const conversation = context.require('clientNativeConversation')
    const slots = context.require('clientSlots')
    const scope = createNativeSessionScope(conversation)
    const removeScope = slots.installScope('session', scope.adapter)
    context.own(() => {
      scope.dispose()
      removeScope()
    })
    context.provide('clientNativeSessionPresentation', {
      displayTitle: nativeSessionDisplayTitle,
      currentTitle: {
        getSnapshot: () => {
          const snapshot = conversation.getSnapshot()
          if (snapshot.selected === undefined) return undefined
          const selected = snapshot.sessions.find(session => session.header.id === snapshot.selected)
          return selected === undefined ? undefined : nativeSessionDisplayTitle(selected)
        },
        subscribe: listener => conversation.subscribe(listener),
      },
    })
  },
}

interface NativeSessionScope {
  readonly adapter: SlotScopeAdapter
  dispose(): void
}

/** Build a read-only scope adapter over Native Conversation state. */
function createNativeSessionScope(conversation: NativeConversationService): NativeSessionScope {
  const bindings = new Map<SessionId, ScopedStandardSourceBinding>()
  const cleanups = new Map<SessionId, Set<() => void>>()
  const disposed = new Set<SessionId>()
  let isDisposed = false

  const bindingFor = (sessionId: SessionId): ScopedStandardSourceBinding => {
    const cached = bindings.get(sessionId)
    if (cached !== undefined) return cached
    disposed.delete(sessionId)
    const lifetimeIdentity = {}
    const lifetimeCleanups = new Set<() => void>()
    cleanups.set(sessionId, lifetimeCleanups)
    const item: HostObservable<NativeSessionListItem | undefined> = {
      getSnapshot: () => conversation.getSnapshot().sessions.find(session => session.header.id === sessionId),
      subscribe: listener => conversation.subscribe(listener),
    }
    const value: ScopedStandardSourceBinding = {
      key: sessionId,
      lifetime: {
        identity: lifetimeIdentity,
        onDispose: (dispose) => {
          if (disposed.has(sessionId) || isDisposed) dispose()
          else lifetimeCleanups.add(dispose)
        },
      },
      hooks: { nativeSession: item },
      keyedHooks: {},
      props: { nativeSessionId: sessionId },
    }
    bindings.set(sessionId, value)
    return value
  }

  const emptyBinding: StandardSourceBinding = {
    key: undefined,
    hooks: { nativeSession: undefined },
    keyedHooks: {},
    props: { nativeSessionId: undefined },
  }

  const releaseMissing = (): void => {
    const present = new Set<SessionId>(conversation.getSnapshot().sessions.map(session => session.header.id))
    for (const sessionId of bindings.keys()) {
      if (present.has(sessionId)) continue
      bindings.delete(sessionId)
      disposed.add(sessionId)
      const callbacks = cleanups.get(sessionId)
      cleanups.delete(sessionId)
      for (const dispose of callbacks ?? []) dispose()
    }
  }

  const current: HostObservable<StandardSourceBinding> = {
    getSnapshot: () => {
      const selected = conversation.getSnapshot().selected
      return selected === undefined || !hasSession(selected) ? emptyBinding : bindingFor(selected)
    },
    subscribe: listener => conversation.subscribe(() => {
      releaseMissing()
      listener()
    }),
  }

  const hasSession = (sessionId: SessionId): boolean =>
    conversation.getSnapshot().sessions.some(session => session.header.id === sessionId)

  const adapter: SlotScopeAdapter = {
    current,
    resolve: (key) => {
      const sessionId = conversation.getSnapshot().sessions.find(session => session.header.id === key)?.header.id
      return sessionId === undefined ? undefined : bindingFor(sessionId)
    },
    renderArea: (binding, props): ReactNode => renderSessionArea(binding, props),
  }

  return {
    adapter,
    dispose: () => {
      isDisposed = true
      for (const [sessionId, callbacks] of cleanups) {
        disposed.add(sessionId)
        for (const dispose of callbacks) dispose()
      }
      cleanups.clear()
      bindings.clear()
    },
  }
}
