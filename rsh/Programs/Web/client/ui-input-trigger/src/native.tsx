/**
 * Native entry for the trigger pipeline: `/` and `@` detection, the candidate
 * menu, and pick routing to registered sources.
 *
 * The pipeline itself is NOT reimplemented here. `core/detect.ts` and
 * `core/menu.ts` are already Cordis-free, and `client/controller.ts` holds the
 * hit/fetch/highlight state whose only Cordis contact is a single `bail`
 * dispatch. This module supplies a Native equivalent of that one contact and
 * lets the same controller run, so the browser and Native builds cannot drift.
 *
 * Three things Cordis provided for free had to be rebuilt:
 *
 * * **Session scoping.** Cordis resolves a per-session `Context` and disposes it
 *   with the session fiber. Native has none, so a controller per Session id
 *   lives in the service and is released when the Session leaves the Host's
 *   list.
 * * **Roster prewarm.** The Cordis service warms a source roster at scope
 *   birth. Native has no such moment, so a controller created later replays
 *   `sourceAdded` for sources that already exist.
 * * **The input-mutation events.** `slash/input-*` are Cordis `bail` events;
 *   see `client/native-dispatch.ts` for the Native equivalent.
 */

import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type { SessionId } from '@redspark/rsh-session/types'
import type { SnapshotStore } from '@redspark/rsh-client-store'
import type {} from '@redspark/rsh-client-ui-renderer/native'
import type {} from '@redspark/rsh-client-locale/native'
import type {} from '@redspark/rsh-client-ui-session/native'
import type { InputDispatch } from './client/native-dispatch.ts'
import { en, zh } from './client/locales.ts'
// The browser's menu surface is reused as-is: it reads only its injected face,
// and the Native service already answers that face.
import { MenuView } from './client/MenuView.tsx'
import type { MenuViewInjected } from './client/slots.ts'
import { InputTriggerController, type InputTriggerDispatch } from './client/controller.ts'
import type { MenuState, TriggerHit } from './core/contract.ts'
import type {
  InputTriggerCrumb, InputTriggerSource, PickAction, TriggerGuard,
} from './types.ts'

/**
 * The Session facts this package needs, declared structurally.
 *
 * This is a subset of `NativeConversationService`: the selected Session and the
 * stored Session list. Declaring it here instead of importing that interface
 * keeps the contract explicit about how little of the Session the pipeline
 * reads, and lets a test supply a two-line stand-in.
 */
export interface NativeSessionReadFace {
  /** Current controller snapshot. */
  getSnapshot(): {
    /** Selected durable Session, or undefined when none is open. */
    readonly selected?: SessionId | undefined
    /** Host-ordered durable Session index. */
    readonly sessions: readonly { readonly header: { readonly id: SessionId } }[]
  }
  /** Subscribe to controller-owned state changes. */
  subscribe(listener: () => void): () => void
}

/**
 * One Session's live trigger pipeline, in the shape a menu surface consumes.
 *
 * These are the same members the Cordis slot face injects into `MenuView`, so a
 * Native menu component can render the same props against either build.
 */
export interface NativeInputTriggerSession {
  /** Menu state store. */
  readonly menu: SnapshotStore<MenuState>
  /** Crumbs published per source for the open menu. */
  readonly headers: SnapshotStore<ReadonlyMap<string, readonly InputTriggerCrumb[]>>
  /** Programmatic launcher state: the open source name, or null. */
  readonly launcher: SnapshotStore<string | null>
  /** Hot reference lexicon grouped by trigger. */
  readonly lexicon: SnapshotStore<ReadonlyMap<string, readonly string[]>>
  /** Feed a draft/caret change through detection and drive the menu. */
  track(draft: string, caret: number, guard: TriggerGuard, draftRev: number): void
  /** Route a pointer or keyboard pick. */
  pick(source: string, index: number, action?: PickAction): void
  /** Route a pointer pick on one header crumb. */
  pickCrumb(source: string, index: number): void
  /** Route hover to the shared highlight. */
  hover(source: string, index: number): void
  /** Dismiss the open menu. */
  dismiss(): void
  /** Re-fetch the open menu without changing its hit or visible rows. */
  refreshOpenMenu(): void
  /** Keyboard arbitration while the menu is open. */
  arbitrate(key: Parameters<InputTriggerController['arbitrate']>[0], composing: boolean): ReturnType<InputTriggerController['arbitrate']>
  /** Adjudicate a space keystroke against the open menu; true when the menu consumed it. */
  onSpace(): boolean
  /** Open one source's menu programmatically (the launcher path). */
  toggleSource(source: string, hit: TriggerHit): void
  /** Release this Session's controller (closes the menu, aborts any fetch). */
  dispose(): void
}

/** The Native trigger service: source roster plus one controller per Session. */
export interface NativeInputTriggerService {
  /** Register one trigger source; (trigger, name) must be unique. */
  registerSource(source: InputTriggerSource): () => void
  /** Every registered source, in registration order. */
  sources(): readonly InputTriggerSource[]
  /** The selected Session's pipeline, or undefined when no Session is open. */
  current(): NativeInputTriggerSession | undefined
  /** One named Session's pipeline, creating it on first use. */
  sessionOf(sessionId: SessionId): NativeInputTriggerSession
  /** Subscribe to roster changes (a source added or removed). */
  subscribe(listener: () => void): () => void
  /** Release every controller and the host subscription. */
  dispose(): void
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices {
    /** Trigger detection, candidate menu and pick routing for Native Clients. */
    clientNativeInputTrigger: NativeInputTriggerService
  }
}

/** Report every pick as unapplied: the honest answer when no input machine is mounted. */
const unclaimed: InputDispatch = () => false

/**
 * Give a controller the pick dispatch it needs without a Cordis context.
 *
 * `InputTriggerController.execute` reads `deps.actx.bail(...)`. Native has no
 * such context, so the controller is constructed with a stand-in `actx` whose
 * `bail` forwards to {@link InputDispatch}. This is the whole adapter: the
 * controller cannot tell the difference, and no part of the pipeline is copied.
 *
 * @param dispatch - the Native input machine's sender.
 * @returns the `actx` stand-in to pass as `deps.actx`.
 */
export function nativeActx(dispatch: InputDispatch): InputTriggerDispatch {
  return {
    bail: (_subject: unknown, event: string, payload: Record<string, unknown>): boolean => {
      const kind = event === 'slash/input-begin-command' ? 'begin-command'
        : event === 'slash/input-insert-text' ? 'insert-text'
          : event === 'slash/input-insert-reference' ? 'insert-reference'
            : undefined
      // `consume-token` is the fourth Cordis slash event. The pick pipeline
      // never emits it, so it is not part of InputDispatchEvent; a caller that
      // did would get "unapplied" rather than a silent success.
      if (kind === undefined) return false
      return dispatch({ kind, request: payload })
    },
  }
}

/** Wrap an existing controller in the read face a Native menu surface consumes. */
function asSession(controller: InputTriggerController): NativeInputTriggerSession {
  return {
    menu: controller.menu,
    headers: controller.headers,
    launcher: controller.launcher,
    lexicon: controller.lexicon,
    track: (draft, caret, guard, draftRev) => { controller.track(draft, caret, guard, draftRev) },
    pick: (source, index, action) => { controller.pick(source, index, action) },
    pickCrumb: (source, index) => { controller.pickCrumb(source, index) },
    hover: (source, index) => { controller.hover(source, index) },
    dismiss: () => { controller.dismiss() },
    refreshOpenMenu: () => { controller.refreshOpenMenu() },
    arbitrate: (key, composing) => controller.arbitrate(key, composing),
    onSpace: () => controller.onSpace(),
    toggleSource: (source, hit) => { controller.toggleSource(source, hit) },
    dispose: () => { controller.dispose() },
  }
}

/**
 * Build the service over one Session read face and one Native dispatcher.
 *
 * @param sessions - the Native Conversation read face.
 * @param dispatch - sender for a pick's input mutation; omitted means nothing claims a pick.
 * @returns the service.
 */
export function createNativeInputTrigger(
  sessions: NativeSessionReadFace,
  dispatch: InputDispatch = unclaimed,
): NativeInputTriggerService {
  /** Registration order is menu group order, as in the Cordis service. */
  const roster: InputTriggerSource[] = []
  const controllers = new Map<SessionId, InputTriggerController>()
  const listeners = new Set<() => void>()
  let disposed = false

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[ui-input-trigger] roster listener failed:', error)
      }
    }
  }

  /** Wrapper cache: `sessionOf` must hand back the same object for the same Session. */
  const surfaces = new Map<SessionId, NativeInputTriggerSession>()

  const controllerFor = (sessionId: SessionId): InputTriggerController => {
    const existing = controllers.get(sessionId)
    if (existing !== undefined) return existing
    // The controller's own constructor prewarms every roster source, which is
    // the same warm the Cordis session scope performs at birth. Replaying
    // `sourceAdded` here as well would warm each source twice.
    const controller = new InputTriggerController({
      actx: nativeActx(dispatch),
      sessionId,
      roster: {
        sources: trigger => roster.filter(source => source.trigger === trigger)
          .sort((left, right) => (left.order ?? 0) - (right.order ?? 0)),
        all: () => roster,
      },
    })
    controllers.set(sessionId, controller)
    surfaces.set(sessionId, asSession(controller))
    return controller
  }

  const surfaceFor = (sessionId: SessionId): NativeInputTriggerSession => {
    controllerFor(sessionId)
    // `controllerFor` populated the cache.
    return surfaces.get(sessionId) as NativeInputTriggerSession
  }

  const releaseMissing = (): void => {
    if (disposed) return
    const present = new Set(sessions.getSnapshot().sessions.map(entry => entry.header.id))
    for (const [sessionId, controller] of controllers) {
      if (present.has(sessionId)) continue
      controller.dispose()
      controllers.delete(sessionId)
      surfaces.delete(sessionId)
    }
  }

  // A Session leaving the Host list must take its controller (and the fetches
  // hanging off it) with it; the Cordis build gets that from the scope fiber.
  const offSessions = sessions.subscribe(releaseMissing)

  const service: NativeInputTriggerService = {
    registerSource(source) {
      if (disposed) throw new Error('native input-trigger: service is disposed')
      if (roster.some(entry => entry.trigger === source.trigger && entry.name === source.name)) {
        throw new Error(`slash source "${source.trigger}${source.name}" is already registered`)
      }
      roster.push(source)
      for (const controller of controllers.values()) {
        try {
          controller.sourceAdded(source)
        } catch (error) {
          // Same containment rule as the Cordis service: a faulty source must
          // not take the registration, or the other controllers, down with it.
          console.error(`[ui-input-trigger] source "${source.trigger}${source.name}" late-registration setup failed:`, error)
        }
      }
      notify()
      return () => {
        const at = roster.indexOf(source)
        if (at < 0) return
        roster.splice(at, 1)
        for (const controller of controllers.values()) controller.sourceRemoved(source)
        notify()
      }
    },
    sources: () => [...roster],
    current() {
      const selected = sessions.getSnapshot().selected
      return selected === undefined ? undefined : surfaceFor(selected)
    },
    sessionOf: sessionId => surfaceFor(sessionId),
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    dispose() {
      if (disposed) return
      disposed = true
      offSessions()
      for (const controller of controllers.values()) controller.dispose()
      controllers.clear()
      surfaces.clear()
      listeners.clear()
    },
  }

  return service
}

/** Native trigger pipeline Provider for independently installed Client modules. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-client-ui-input-trigger',
  targets: ['client'],
  requires: ['clientNativeConversation', 'clientNativeComposer', 'clientLocale'],
  optional: ['clientSlots'],
  provides: ['clientNativeInputTrigger'],
  resolve: (input) => {
    if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).length > 0)) {
      throw new TypeError('native input-trigger: this provider takes no configuration')
    }
    return (context) => {
      const conversation = context.require('clientNativeConversation')
      const locale = context.require('clientLocale')
      context.own(locale.register('slash.menu', { en, zh }))
      const composer = context.require('clientNativeComposer')
      // A pick settles into the composer's draft: the pipeline produces the
      // replacement text, the composer owns the span and the caret.
      const service = createNativeInputTrigger(conversation, (event) => {
        if (event.kind !== 'insert-reference') return false
        const request = event.request as {
          readonly reference: { readonly clipboardText: string; readonly label: string }
          readonly span: { readonly start: number; readonly end: number }
        }
        composer.replaceToken(request.span, request.reference.clipboardText)
        return true
      })
      context.provide('clientNativeInputTrigger', service)
      context.own(() => { service.dispose() })
      // Drive the selected Session's pipeline from the composer's own draft and
      // caret. The composer publishes both; this is the only thing that turns a
      // keystroke into a candidate request, so a Native client without it has a
      // source roster nothing ever asks.
      let tracked: { readonly sessionId: SessionId; readonly text: string; readonly caret: number } | undefined
      const sync = (): void => {
        const selected = conversation.getSnapshot().selected
        // The previous Session's menu belongs to a composer the user left, so
        // leaving it open would show rows over a draft they cannot see.
        if (tracked !== undefined && tracked.sessionId !== selected) {
          service.sessionOf(tracked.sessionId).dismiss()
        }
        if (selected === undefined) {
          tracked = undefined
          return
        }
        const { text: draft, caret, revision } = composer.getSnapshot()
        if (tracked?.sessionId === selected && tracked.text === draft && tracked.caret === caret) return
        tracked = { sessionId: selected, text: draft, caret }
        service.sessionOf(selected).track(draft, caret, { tier: 'plain' }, revision)
      }
      // Both sources can change the pair: a keystroke republishes the draft, and
      // a Session switch changes which draft matters. A draft-only subscription
      // would leave the new Session's menu closed until the user typed again.
      const off = composer.subscribe(sync)
      const offSelection = conversation.subscribe(sync)
      context.own(() => { off(); offSelection() })
      sync()
      // The composer seats the menu through the slot it declares; this entry
      // fills it with the same surface the browser renders.
      // A slot injection is computed once per registered entry, so the stores it
      // hands out must survive a Session switch: this wraps a per-Session store
      // and re-points it when the selection moves, keeping the subscribers the
      // surface already made.
      const followingStore = <T,>(
        selected: () => SessionId,
        pickStore: (session: NativeInputTriggerSession) => SnapshotStore<T>,
        empty: T,
      ): SnapshotStore<T> => {
        const listeners = new Set<() => void>()
        let bound: SessionId | undefined
        let off: (() => void) | undefined
        const rebind = (): void => {
          const id = selected()
          if (bound === id) return
          off?.()
          bound = id
          off = pickStore(service.sessionOf(id)).subscribe(() => { for (const listener of listeners) listener() })
        }
        return {
          getSnapshot: () => bound === undefined ? empty : pickStore(service.sessionOf(bound)).getSnapshot(),
          subscribe: (listener: () => void) => {
            listeners.add(listener)
            rebind()
            return () => {
              listeners.delete(listener)
              if (listeners.size > 0) return
              off?.()
              off = undefined
              bound = undefined
            }
          },
          update: () => { rebind() },
          set: (next: T) => { rebind(); pickStore(service.sessionOf(selected())).set(next) },
        }
      }
      const EMPTY_MENU: MenuState = { open: false, hit: null, generation: 0, groups: [], highlight: null }
      const EMPTY_HEADERS: ReadonlyMap<string, readonly InputTriggerCrumb[]> = new Map()
      const slots = context.optional('clientSlots')
      if (slots !== undefined) {
        context.effect(slots.inject('native.conversation.overlay', () => slots.register({
          name: 'native.conversation.overlay', id: 'slash-menu', order: 0, locale: 'slash.menu',
          // A root-scoped seat receives no Session id and its injection is
          // computed once per registered entry, so the reading has to be live:
          // every member resolves the Session at call time rather than capturing
          // the one that happened to be selected when the menu first mounted.
          inject: (): MenuViewInjected => {
            const selectedSession = (): SessionId => {
              const id = conversation.getSnapshot().selected
              if (id === undefined) throw new Error('native input-trigger: the menu has no selected Session')
              return id
            }
            return {
              menu: followingStore(selectedSession, session => session.menu, EMPTY_MENU),
              headers: followingStore(selectedSession, session => session.headers, EMPTY_HEADERS),
              onPick: (source, index, action) => { service.sessionOf(selectedSession()).pick(source, index, action) },
              onCrumb: (source, index) => { service.sessionOf(selectedSession()).pickCrumb(source, index) },
              onHover: (source, index) => { service.sessionOf(selectedSession()).hover(source, index) },
              onDismiss: () => { service.sessionOf(selectedSession()).dismiss() },
            }
          },
        }, MenuView)))
      }
    }
  },
}

export type { InputTriggerCandidate, InputTriggerCrumb, InputTriggerSource, PickAction, TriggerGuard } from './types.ts'
export type { MenuState, TriggerHit } from './core/contract.ts'
export type { InputDispatch, InputDispatchEvent } from './client/native-dispatch.ts'
export { SLASH_INPUT_EVENTS } from './client/native-dispatch.ts'
