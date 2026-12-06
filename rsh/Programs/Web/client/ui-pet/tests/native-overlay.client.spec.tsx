// @vitest-environment jsdom
/**
 * Native companion entry.
 *
 * The browser half reads a Session projection and a settings scope; the Native
 * half reads the one Conversation service and keeps its registry in the browser
 * process. This suite pins what the Native half owns: the registry contract,
 * the state derivation from the controller lifecycle, and the overlay
 * registration into the shell root.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { createSnapshotStore } from '@redspark/rsh-client-store'
import type { SnapshotSelectorHook, TranslateNS } from '@redspark/rsh-client-ui-slots'
import type { SessionId } from '@redspark/rsh-session/types'
import { bindSnapshotSelector, makeTranslate } from '@redspark/rsh-client-test-runtime'
import { createNativePetService, derivePetActivity, NativePetOverlay } from '../src/native.ts'
import { plugin } from '../src/native-ui.tsx'
import type { NativePetConversation, NativePetSnapshot } from '../src/native.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const SID = 'native-pet-session' as SessionId

/** A Conversation view with only the fields the overlay reads. */
function conversation(changes: Partial<NativePetConversation> = {}): NativePetConversation {
  return { selected: SID, state: 'ready', ...changes }
}

function overlayProps(pet: NativePetSnapshot, view: NativePetConversation, t: TranslateNS<'pet'> = makeTranslate(en), workspaceShown = false) {
  return {
    usePet: bindSnapshotSelector(createSnapshotStore(pet)),
    useConversation: bindSnapshotSelector(createSnapshotStore(view)),
    useWorkspaceShown: bindSnapshotSelector(createSnapshotStore(workspaceShown)),
    t,
  }
}

describe('native pet registry', () => {
  it('is disabled by default and remains explicitly opt-in', () => {
    const pet = createNativePetService()
    expect(pet.getSnapshot().enabled).toBe(false)
    pet.setEnabled(true)
    expect(pet.getSnapshot().enabled).toBe(true)
  })

  it('registers a character once and refuses a duplicate id', () => {
    const pet = createNativePetService()
    pet.register({ id: 'fox', name: 'Fox', variants: [{ id: 'normal', atlasUrl: '/fox.png' }] })
    expect(() => pet.register({ id: 'fox', name: 'Other', variants: [{ id: 'normal', atlasUrl: '/x.png' }] }))
      .toThrow('is already registered')
  })

  it('refuses a character with no variant', () => {
    const pet = createNativePetService()
    expect(() => pet.register({ id: 'empty', name: 'Empty', variants: [] })).toThrow('has no variants')
  })

  it('removes only its own registration', () => {
    const pet = createNativePetService()
    const disposeFox = pet.register({ id: 'fox', name: 'Fox', variants: [{ id: 'normal', atlasUrl: '/fox.png' }] })
    pet.register({ id: 'cat', name: 'Cat', variants: [{ id: 'normal', atlasUrl: '/cat.png' }] })
    disposeFox()
    expect(pet.getSnapshot().pets.map(entry => entry.id)).toEqual(['cat'])
  })

  it('keeps the selected variant when it exists and falls back to the first otherwise', () => {
    const pet = createNativePetService()
    pet.register({
      id: 'fox', name: 'Fox',
      variants: [{ id: 'normal', atlasUrl: '/fox.png' }, { id: 'chibi', atlasUrl: '/chibi.png' }],
    })
    pet.selectPet('fox')
    expect(pet.getSnapshot().variant).toBe('normal')
    pet.selectVariant('chibi')
    pet.selectPet('fox')
    expect(pet.getSnapshot().variant).toBe('chibi')
    pet.selectVariant('missing')
    pet.selectPet('fox')
    expect(pet.getSnapshot().variant).toBe('normal')
  })

  it('rejects selecting an unregistered character', () => {
    const pet = createNativePetService()
    expect(() => { pet.selectPet('ghost') }).toThrow('is not registered')
  })

  it('publishes a new snapshot only when a preference actually changes', () => {
    const pet = createNativePetService()
    const listener = vi.fn()
    pet.subscribe(listener)
    const before = pet.getSnapshot()
    pet.setEnabled(false)
    expect(pet.getSnapshot()).toBe(before)
    pet.setEnabled(true)
    expect(listener).toHaveBeenCalledOnce()
    expect(pet.getSnapshot()).not.toBe(before)
  })
})

describe('native pet activity', () => {
  it('maps the controller lifecycle onto the presented states', () => {
    expect(derivePetActivity(conversation())).toBe('idle')
    expect(derivePetActivity(conversation({ state: 'sending' }))).toBe('thinking')
    expect(derivePetActivity(conversation({ state: 'cancelling' }))).toBe('thinking')
    expect(derivePetActivity(conversation({ state: 'loading' }))).toBe('thinking')
    expect(derivePetActivity(conversation({ error: 'connection reset' }))).toBe('error')
  })
})

describe('native pet overlay', () => {
  it('renders nothing without a selected Session', () => {
    const pet = createNativePetService()
    pet.register({ id: 'redspark-kitsune', name: 'Kitsune', variants: [{ id: 'normal', atlasUrl: '/k.png' }] })
    pet.setEnabled(true)
    const view = render(<NativePetOverlay {...overlayProps(pet.getSnapshot(), conversation({ selected: undefined }))} />)
    expect(view.container.innerHTML).toBe('')
  })

  it('renders nothing while the companion is disabled', () => {
    const pet = createNativePetService()
    pet.register({ id: 'redspark-kitsune', name: 'Kitsune', variants: [{ id: 'normal', atlasUrl: '/k.png' }] })
    pet.setEnabled(false)
    const view = render(<NativePetOverlay {...overlayProps(pet.getSnapshot(), conversation())} />)
    expect(view.container.innerHTML).toBe('')
  })

  it('keeps the workspace panel clear of the floating companion while the main Session runs', () => {
    const pet = createNativePetService()
    pet.register({ id: 'redspark-kitsune', name: 'Kitsune', variants: [{ id: 'normal', atlasUrl: '/k.png' }] })
    pet.setEnabled(true)
    const running = conversation({ state: 'sending' })
    const view = render(<NativePetOverlay {...overlayProps(pet.getSnapshot(), running, makeTranslate(en), true)} />)
    expect(view.queryByRole('img')).toBeNull()
    view.rerender(<NativePetOverlay {...overlayProps(pet.getSnapshot(), running)} />)
    expect(view.getByRole('img')).toBeTruthy()
  })

  it('presents the selected atlas and localized status', () => {
    const pet = createNativePetService()
    pet.register({ id: 'redspark-kitsune', name: 'Kitsune', variants: [{ id: 'normal', atlasUrl: '/k.png' }] })
    pet.setEnabled(true)
    const view = render(<NativePetOverlay {...overlayProps(pet.getSnapshot(), conversation())} />)
    expect(view.getByRole('status').textContent).toBe(en['speech.idle'].replace('{name}', 'Kitsune'))
    expect(view.getByRole('img').getAttribute('style')).toContain('/k.png')
  })

  it('speaks the thinking line while a turn runs', () => {
    const pet = createNativePetService()
    pet.register({ id: 'redspark-kitsune', name: 'Kitsune', variants: [{ id: 'normal', atlasUrl: '/k.png' }] })
    pet.setEnabled(true)
    const view = render(<NativePetOverlay {...overlayProps(
      pet.getSnapshot(), conversation({ state: 'sending' }), makeTranslate(zh) as never,
    )} />)
    expect(view.getByRole('status').textContent).toBe(zh['speech.thinking'].replace('{name}', '赤绯'))
  })
})

describe('native pet dictionaries', () => {
  it('keeps the English dictionary key-identical to the Chinese source of truth', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})

/** Reference the imported hook type so an unused-import warning cannot hide a real break. */
void (null as unknown as SnapshotSelectorHook<NativePetSnapshot>)

it('publishes workspace visibility from the optional layout service', () => {
  const conversationStore = createSnapshotStore(conversation())
  const layoutInfo = createSnapshotStore({ rightbarShown: true })
  const listeners = new Set<() => void>()
  const captured: { hooks?: { workspaceShown: { getSnapshot: () => boolean; subscribe: (listener: () => void) => () => void } } } = {}
  const slots = {
    inject: (_slot: string, bind: () => () => void) => bind(),
    register: (options: { inject: () => { hooks: typeof captured.hooks } }) => {
      const hooks = options.inject().hooks
      if (hooks !== undefined) captured.hooks = hooks
      return () => {}
    },
  }
  const install = (layout: object | undefined) => {
    const context = {
      signal: new AbortController().signal,
      require: (name: string) => {
        if (name === 'clientSlots') return slots
        if (name === 'clientLocale') return { register: () => () => {} }
        if (name === 'clientNativeConversation') return conversationStore
        throw new Error(name)
      },
      optional: (name: string) => name === 'clientNativeLayout' ? layout : undefined,
      provide() {}, own() {}, effect(task: () => void) { task() },
    }
    void plugin.resolve(undefined)(context as never)
  }
  install(undefined)
  const hidden = captured.hooks?.workspaceShown
  if (hidden === undefined) throw new Error('missing workspace visibility')
  expect(hidden.getSnapshot()).toBe(false)
  const stopHidden = hidden.subscribe(() => {})
  stopHidden()
  install({ layoutInfo: { getSnapshot: () => layoutInfo.getSnapshot(), subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  } } })
  const shown = captured.hooks?.workspaceShown
  if (shown === undefined) throw new Error('missing workspace visibility')
  expect(shown.getSnapshot()).toBe(true)
  const stop = shown.subscribe(() => {})
  expect(listeners.size).toBe(1)
  stop()
  expect(listeners.size).toBe(0)
})
