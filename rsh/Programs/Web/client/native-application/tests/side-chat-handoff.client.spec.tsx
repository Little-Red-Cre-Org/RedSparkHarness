// @vitest-environment jsdom
/** Side-chat handoff, drafts, and seeds run through the Application controller. */
import type { ReactNode } from 'react'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { SESSION_FORMAT_VERSION, SessionId, type SessionHeader } from '@redspark/rsh-session/types'
import type { NativeSessionClient, NativeSessionListItem } from '@redspark/rsh-client-native-session/native'
import type { NativeWorkspaceClient } from '@redspark/rsh-client-native-session/workspaces'
import type { NativeConversationController } from '../src/controller.ts'
import { plugin as application } from '../src/application.tsx'
import { plugin as locale } from '../../locale/src/native.ts'
import { plugin as renderer } from '../../ui-renderer/src/native.ts'
import { plugin as sessionPresentation } from '../../ui-session/src/native.ts'
import '@redspark/rsh-client-ui-sidebar-right/native'

const parent = SessionId('side-parent')
const created = SessionId('side-created')
const childA = SessionId('child-a')
const childB = SessionId('child-b')
const workspaceId = 'workspace-1'

function row(id: SessionId, title: string, extra: Partial<SessionHeader> = {}): NativeSessionListItem {
  return {
    header: { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false, cwd: '/work', ...extra },
    titleProjection: { status: 'resolved', title }, updatedAt: 1, blank: true, running: false, completed: true,
    runningSubagentCount: 0, hasActiveSchedule: false,
  }
}

function componentProps(node: Element): Record<string, unknown> | undefined {
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))
  let fiber = key === undefined ? undefined : (node as unknown as Record<string, {
    return?: unknown
    memoizedProps?: Record<string, unknown>
  }>)[key]
  while (fiber !== undefined) {
    if (fiber.memoizedProps?.actions !== undefined || fiber.memoizedProps?.loadImage !== undefined) return fiber.memoizedProps
    fiber = fiber.return as typeof fiber
  }
  return undefined
}

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
})

it('hands a side Session to the main conversation and keeps its draft', async () => {
  const rows = [
    row(parent, 'Parent'),
    row(childA, 'Child A', { origin: 'subagent', parentSession: parent }),
    row(childB, 'Child B', { origin: 'subagent', parentSession: parent }),
  ]
  let failCreate = false
  let acceptPrompt = true
  let holdHistory = false
  let historyWaiting: (() => void) | undefined
  let holdSubmissions = false
  const releaseSubmissions: (() => void)[] = []
  const client = {
    modelControls: vi.fn(async () => ({ catalog: null, canSelectModel: false, presets: [] })),
    modeControls: vi.fn(async () => ({ current: 'standard', options: [{ id: 'standard', name: 'Standard' }],
      revision: null, locked: false, canSelect: true, planMode: { available: false, active: false } })),
    permissionControls: vi.fn(async () => ({ available: false, currentValue: null, options: [] })),
    submissions: vi.fn(async () => {
      if (holdSubmissions) await new Promise<void>((resolve) => { releaseSubmissions.push(resolve) })
      return { throughSeq: -1, submissions: [] }
    }),
    history: vi.fn(async (id: SessionId) => {
      if (holdHistory) await new Promise<void>((resolve) => { historyWaiting = resolve })
      const item = rows.find(candidate => candidate.header.id === id)
      const fallback = rows[0]
      if (fallback === undefined) throw new Error('missing Session')
      return { header: item?.header ?? fallback.header, events: [], inheritedEventCount: 0 }
    }),
    subagentHistory: vi.fn(async () => {
      const child = rows[1]
      if (child === undefined) throw new Error('missing child')
      return { header: child.header, events: [], inheritedEventCount: 0 }
    }),
    image: vi.fn(async () => new Blob(['pixels'])),
    async *follow(signal: AbortSignal) {
      yield { type: 'baseline' as const, items: rows }
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    },
    attach: vi.fn(async () => undefined),
    prompt: vi.fn<NativeSessionClient['prompt']>(async (_id, _text, _resume, _signal, _observe, _images, _onFollowError, _lastSeq, _detach, onAccepted) => {
      if (acceptPrompt) onAccepted?.()
      return { exitCode: 0 }
    }),
    close: vi.fn(async () => undefined),
    settingsDescribe: vi.fn(async () => ({ hasDocument: false, namespaces: [], limits: {
      maxCredentialRefsPerRead: 1, maxSettingsOperations: 1 } })),
    settingsMutate: vi.fn(async () => undefined),
    settingsOpenDocument: vi.fn(async () => undefined),
    credentialsDescribe: vi.fn(async () => undefined),
    credentialsSet: vi.fn(async () => undefined),
    credentialsUnset: vi.fn(async () => undefined),
    modelsListProviders: vi.fn(async () => []),
    modelsListConfigurableProviders: vi.fn(async () => []),
    modelsDiscover: vi.fn(async () => []),
    settingsEvents: vi.fn(async function* () { /* Settings stays unmounted. */ }),
    modelCatalog: vi.fn(async () => null),
    agentPresetsList: vi.fn(async () => ({ default: null, presets: [] })),
    agentPresetRead: vi.fn(async () => undefined),
    agentPresetCopy: vi.fn(async () => undefined),
    agentPresetDelete: vi.fn(async () => undefined),
    agentPresetsCanOpenDirectory: vi.fn(async () => false),
    agentPresetOpenDirectory: vi.fn(async () => ({ opened: false, path: '/presets' })),
  }
  const workspace = {
    createWorkspaceSession: vi.fn(async () => {
      if (failCreate) throw new Error('create failed')
      if (!rows.some(item => item.header.id === created)) rows.push(row(created, 'Side'))
      return { sessionId: created }
    }),
    list: vi.fn(async () => []),
    follow: async function* () { yield { type: 'baseline' as const, workspaces: [], archivedSessionIds: [] } },
    close: vi.fn(async () => undefined),
  } as unknown as NativeWorkspaceClient
  const services: NativePlugin = {
    apiVersion: 1, name: 'side-chat-services', targets: ['client'], requires: [],
    provides: ['clientNativeSession', 'clientNativeWorkspace', 'clientNativeDirectoryPicker', 'clientNativeTheme'],
    resolve: () => (context) => {
      context.provide('clientNativeSession', client as unknown as NativeSessionClient)
      context.provide('clientNativeWorkspace', workspace)
      context.provide('clientNativeDirectoryPicker', {
        pick: async () => null,
        list: async () => ({ path: '/work', home: '/work', entries: [], crumbs: [], roots: [] }),
        createDirectory: async () => '/work/new',
      })
      context.provide('clientNativeTheme', {
        toggle: () => {}, setPreference: () => {}, setFontSize: () => {},
        getSnapshot: () => ({ preference: 'system', resolved: 'light', fontSize: 14 }),
        subscribe: () => () => {},
      } as unknown as Parameters<typeof context.provide<'clientNativeTheme'>>[1])
    },
  }
  let conversation: NativeConversationController | undefined
  const shell: NativePlugin = {
    apiVersion: 1, name: 'side-chat-shell', targets: ['client'],
    requires: ['clientSlots', 'clientRenderer', 'clientNativeConversation'], provides: [],
    resolve: () => (context) => {
      conversation = context.require('clientNativeConversation') as NativeConversationController
      const slots = context.require('clientSlots')
      type Render = (props: { renderSlot: (slot: string, owner?: object, options?: object) => ReactNode }) => ReactNode
      const register = slots.register.bind(slots) as (options: object, component: Render) => () => void
      const Root = ({ renderSlot }: { renderSlot: (slot: string, owner?: object, options?: object) => ReactNode }) => <>
        {renderSlot('native.rightbar.side-chat', {
          sessionId: parent, workspaceId, seed: { sessionId: parent, revision: 1, text: 'seeded question' },
        })}
        {renderSlot('native.rightbar.section', { sessionId: parent }, { entryKey: 'childSessions' })}
      </>
      context.own(register({
        name: 'root',
        children: {
          'native.rightbar.side-chat': { kind: 'single', scope: 'root' },
          'native.rightbar.section': { kind: 'keyed', scope: 'root' },
        },
      }, Root))
      const container = document.createElement('div')
      document.body.append(container)
      context.own(context.require('clientRenderer').mount(container, { render: () => slots.renderSlot('root', {}) }, context.signal))
    },
  }
  const scope = new NativeScope()
  const host = new NativeHost(resolveInstallation([
    { plugin: renderer, scope, config: undefined },
    { plugin: locale, scope, config: { locale: 'en' } },
    { plugin: services, scope, config: undefined },
    { plugin: application, scope, config: { locale: 'en', maxLiveTextChars: 1024, maxLiveEvents: 32 } },
    { plugin: sessionPresentation, scope, config: undefined },
    { plugin: shell, scope, config: undefined },
  ], 'client'))
  await host.start()
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message the side chat…' })
    expect(composer).toHaveProperty('value', 'seeded question')
    const side = screen.getByRole('region', { name: 'Side chat' })
    const props = componentProps(side)
    const actions = props?.actions as {
      open: (id: SessionId, signal: AbortSignal) => Promise<boolean>
      draft: (id: SessionId) => { text: string } | undefined
      setDraft: (id: SessionId, text: string) => void
      clearDraft: (id: SessionId, expected: { text: string }) => boolean
      send: (id: SessionId, text: string) => Promise<boolean>
      claimSeed: (seed: object) => boolean
      finishSeed: (seed: object, applied: boolean) => void
    }
    const picker = props?.picker as {
      create: (parentId: SessionId, workspace: string, seed?: object, requiresContext?: boolean) => Promise<void>
    }
    expect(actions.draft(created)?.text).toBe('seeded question')
    fireEvent.change(composer, { target: { value: '' } })
    fireEvent.change(composer, { target: { value: 'seeded question' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    await vi.waitFor(() => { expect(client.prompt).toHaveBeenCalled() })
    expect(actions.clearDraft(created, { text: 'other' })).toBe(false)
    actions.setDraft(created, 'kept')
    const kept = actions.draft(created)
    if (kept === undefined) throw new Error('missing draft')
    expect(actions.clearDraft(created, kept)).toBe(true)
    actions.setDraft(created, '')
    const seed = { sessionId: parent, revision: 4, text: 'again' }
    expect(actions.claimSeed(seed)).toBe(true)
    expect(actions.claimSeed(seed)).toBe(false)
    actions.finishSeed(seed, false)
    expect(actions.claimSeed(seed)).toBe(true)
    actions.finishSeed(seed, true)
    failCreate = true
    await expect(picker.create(parent, workspaceId, { sessionId: parent, revision: 5, text: 'boom' }, true)).rejects.toThrow('create failed')
    failCreate = false
    const aborted = new AbortController()
    aborted.abort()
    await expect(actions.open(created, aborted.signal)).rejects.toThrow(/aborted/u)
    expect(await actions.send(SessionId('missing'), 'text')).toBe(false)
    const other = SessionId('side-other')
    rows.push(row(other, 'Other'))
    holdHistory = true
    const opening = actions.open(other, new AbortController().signal)
    await vi.waitFor(() => { expect(historyWaiting).toBeTypeOf('function') })
    expect(await actions.send(created, 'later')).toBe(false)
    const releaseHistory = historyWaiting
    if (releaseHistory === undefined) throw new Error('history did not wait')
    releaseHistory()
    holdHistory = false
    await opening
    acceptPrompt = false
    const main = conversation
    if (main === undefined) throw new Error('missing conversation')
    await main.load()
    const next = SessionId('side-next')
    rows.push(row(next, 'Next'))
    holdSubmissions = true
    let firstResult: boolean | undefined
    const firstOpen = actions.open(created, new AbortController().signal).then((opened) => {
      firstResult = opened
      return opened
    })
    await vi.waitFor(() => { expect(releaseSubmissions.length).toBeGreaterThan(0) })
    let secondFailure: unknown
    const secondOpen = actions.open(next, new AbortController().signal).then(opened => opened, (error: unknown) => {
      secondFailure = error
      throw error
    })
    await new Promise((resolve) => { queueMicrotask(() => { resolve(undefined) }) })
    expect(secondFailure).toBeUndefined()
    expect(firstResult).toBeUndefined()
    expect(main.getSnapshot().error ?? '').not.toContain('already pending')
    const handed = main.select(created)
    holdSubmissions = false
    for (const release of releaseSubmissions.splice(0)) release()
    await expect(firstOpen).resolves.toBe(true)
    await expect(secondOpen).resolves.toBe(true)
    await handed
    expect(main.getSnapshot().error ?? '').not.toContain('already pending')
    await main.select(parent)
    const childSelect = await screen.findByRole('combobox', { name: 'Child conversations' })
    fireEvent.change(childSelect, { target: { value: childB } })
    main.beginNavigation()
    expect(main.inspectChildren(childA)).toBe(true)
    fireEvent.change(screen.getByRole('combobox', { name: 'Child conversations' }), { target: { value: childB } })
    main.beginNavigation()
    expect(main.inspectChildren()).toBe(true)
    const child = screen.getByRole('region', { name: 'Child conversations' })
    type LoadChildImage = (id: SessionId, image: { attachmentId: string }, signal: AbortSignal) => Promise<Blob>
    const loadImage = componentProps(child)?.loadImage as LoadChildImage | undefined
    if (loadImage === undefined) throw new Error('missing child image loader')
    await expect(loadImage(childA, { attachmentId: 'image-1' }, new AbortController().signal)).resolves.toBeInstanceOf(Blob)
    expect(await actions.open(created, new AbortController().signal)).toBe(true)
    const gate = Promise.withResolvers<boolean>()
    const deselect = vi.spyOn(main.constructor.prototype as NativeConversationController, 'deselect')
    deselect.mockImplementation(async function(this: NativeConversationController) {
      await gate.promise
      deselect.mockRestore()
      return this.deselect()
    })
    const handing = main.select(created)
    expect(await actions.open(created, new AbortController().signal)).toBe(false)
    gate.resolve(true)
    await handing
    expect(await actions.open(created, new AbortController().signal)).toBe(false)
    await main.select(parent)
    expect(await actions.open(created, new AbortController().signal)).toBe(true)
    expect(await actions.send(created, 'declined')).toBe(false)
    await main.select(parent)
    const failing = vi.spyOn(main.constructor.prototype as NativeConversationController, 'deselect')
    failing.mockImplementation(async () => { failing.mockRestore(); throw new Error('deselect failed') })
    await main.select(created)
    expect(main.getSnapshot().error).toMatch(/deselect failed/u)
  } finally {
    await host.stop()
  }
})
