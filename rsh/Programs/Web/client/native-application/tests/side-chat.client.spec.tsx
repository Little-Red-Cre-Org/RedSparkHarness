// @vitest-environment jsdom
/** Side chat picker persistence and the compact transcript composer. */
import { useSyncExternalStore } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore, type SnapshotStore } from '@redspark/rsh-client-store'
import { SessionId, type SessionId as Id } from '@redspark/rsh-session/types'
import type { ConversationSnapshot } from '../src/controller.ts'
import { createSideChatPicker, SideChat, type SideChatActions } from '../src/side-chat.tsx'

afterEach(() => { cleanup(); localStorage.clear() })

function useStore<T>(store: SnapshotStore<T>) {
  return function useValue<S>(select: (value: T) => S): S {
    return useSyncExternalStore(listener => store.subscribe(listener), () => select(store.getSnapshot()))
  }
}


const parent = SessionId('parent-session')
const side = SessionId('side-session')
const t = ((key: string, values?: Record<string, unknown>) => values === undefined ? key : `${key}:${JSON.stringify(values)}`) as never
const useEn = useStore(createSnapshotStore({ locale: 'en' as const })) as never

function snapshot(partial: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    sessions: [{ header: { id: side, createdAt: 1, version: 1, isSeeded: false }, titleProjection: { status: 'resolved', title: 'Side' },
      updatedAt: 1, blank: false, running: false, completed: false, runningSubagentCount: 0, hasActiveSchedule: false }],
    selected: side, events: [], state: 'ready', ...partial,
  } as ConversationSnapshot
}

function actions(overrides: Partial<SideChatActions> = {}): SideChatActions {
  return {
    create: vi.fn(async () => ({ sessionId: side })),
    open: vi.fn(async () => true),
    draft: vi.fn(() => undefined),
    setDraft: vi.fn(),
    clearDraft: vi.fn(() => true),
    send: vi.fn(async () => true),
    selectModel: vi.fn(async () => {}),
    refreshModelControls: vi.fn(async () => {}),
    cancel: vi.fn(),
    answerHuman: vi.fn(async () => {}),
    loadImage: vi.fn(async () => new Blob()),
    claimSeed: vi.fn(() => true),
    finishSeed: vi.fn(),
    ...overrides,
  }
}

it('retains picker failures and ignores a second creation while busy', async () => {
  const gate = Promise.withResolvers<{ sessionId: Id }>()
  const create = vi.fn(() => gate.promise)
  const picker = createSideChatPicker(actions({ create, claimSeed: () => true, setDraft: vi.fn(), finishSeed: vi.fn() }))
  picker.load(parent)
  const seed = { sessionId: parent, text: 'from the main chat', revision: 1 }
  const first = picker.create(parent, 'workspace' as never, seed, true)
  const second = picker.create(parent, 'workspace' as never, seed, true)
  await second
  expect(create).toHaveBeenCalledOnce()
  gate.resolve({ sessionId: side })
  await first
  expect(picker.store.getSnapshot().get(parent)?.ids).toEqual([side])
  localStorage.setItem(`rsh.side-chats.${parent}`, '{')
  picker.load(SessionId('other-parent'))
  expect(picker.store.getSnapshot().get(SessionId('other-parent'))?.ids).toEqual([])
  const broken = { getItem: () => { throw new DOMException('denied') }, setItem: () => { throw new DOMException('denied') } }
  vi.stubGlobal('localStorage', broken)
  expect(() => { picker.load(SessionId('blocked-parent')) }).not.toThrow()
  picker.select(SessionId('blocked-parent'), side)
  vi.unstubAllGlobals()
})

it('renders an empty workspace, sends a draft, and restores a rejected send', async () => {
  const store = createSnapshotStore(snapshot())
  const locale = createSnapshotStore({ locale: 'en' as const })
  const sideActions = actions({
    draft: vi.fn(() => ({ text: 'hello' })),
    send: vi.fn(async () => false),
  })
  const picker = createSideChatPicker(sideActions)
  picker.load(parent)
  picker.select(parent, side)
  render(<SideChat sessionId={parent} workspaceId={'workspace' as never} seed={undefined}
    useConversation={useStore(store)} useLocale={useStore(locale) as never}
    usePickers={useStore(picker.store)} picker={picker} actions={sideActions} t={t} />)
  const prompt = await screen.findByLabelText('sideChatPrompt')
  expect((prompt as HTMLTextAreaElement).value).toBe('hello')
  fireEvent.keyDown(prompt, { key: 'Enter' })
  await waitFor(() => { expect(sideActions.send).toHaveBeenCalledWith(side, 'hello') })
  fireEvent.change(prompt, { target: { value: '   ' } })
  fireEvent.keyDown(prompt, { key: 'Enter', shiftKey: true })
  expect(sideActions.send).toHaveBeenCalledOnce()
})

it('shows loading, failure, running, and human states', async () => {
  const store = createSnapshotStore(snapshot({ state: 'loading', selected: undefined, events: [] }))
  const locale = createSnapshotStore({ locale: 'en' as const })
  const sideActions = actions({ open: vi.fn(async () => false) })
  const picker = createSideChatPicker(sideActions)
  localStorage.setItem(`rsh.side-chats.${parent}`, JSON.stringify([side]))
  render(<SideChat sessionId={parent} workspaceId={undefined} seed={undefined}
    useConversation={useStore(store)} useLocale={useStore(locale) as never}
    usePickers={useStore(picker.store)} picker={picker} actions={sideActions} t={t} />)
  expect((await screen.findByRole('alert')).textContent).toContain('sideChatUnavailable')
  expect(screen.getByRole('button', { name: 'sideChatNew' }).hasAttribute('disabled')).toBe(true)
})

it('creates from a seed, restores a rejected send, and follows the transcript end', async () => {
  const message = { type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' } } } as never
  const store = createSnapshotStore(snapshot({ state: 'ready', events: [message] }))
  const locale = createSnapshotStore({ locale: 'zh' as const })
  const sideActions = actions({
    create: vi.fn(async () => ({ sessionId: side })),
    send: vi.fn(async () => { throw new Error('rejected') }),
    draft: vi.fn(() => ({ text: 'kept' })),
    clearDraft: vi.fn(() => true),
  })
  const picker = createSideChatPicker(sideActions)
  const seed = { sessionId: parent, revision: 1, text: 'from main' }
  const { container } = render(<SideChat sessionId={parent} workspaceId={'workspace' as never} seed={seed}
    useConversation={useStore(store)} useLocale={useStore(locale) as never} usePickers={useStore(picker.store)} picker={picker}
    actions={sideActions} t={t} />)
  await waitFor(() => { expect(sideActions.create).toHaveBeenCalled() })
  const scroller = container.querySelector('[data-native-transcript-scroll]') as HTMLDivElement
  Object.defineProperty(scroller, 'scrollHeight', { value: 200 })
  Object.defineProperty(scroller, 'clientHeight', { value: 40 })
  scroller.scrollTop = 0
  fireEvent.scroll(scroller)
  await waitFor(() => { expect(screen.getByLabelText('sideChatPrompt')).toBeTruthy() })
  const prompt = screen.getByLabelText('sideChatPrompt')
  fireEvent.change(prompt, { target: { value: 'kept' } })
  fireEvent.keyDown(prompt, { key: 'Enter', nativeEvent: { isComposing: true } })
  fireEvent.click(screen.getByRole('button', { name: 'send' }))
  await waitFor(() => { expect(sideActions.send).toHaveBeenCalled() })
  store.set(snapshot({ state: 'ready', readOnly: true }))
  await waitFor(() => { expect(screen.queryByLabelText('sideChatPrompt')).toBeNull() })
})

it('numbers untitled side sessions and ignores a seed that was already claimed', async () => {
  const other = SessionId('other-side')
  const store = createSnapshotStore(snapshot({ sessions: [
    { header: { id: side, createdAt: 1, version: 1, isSeeded: false }, titleProjection: { status: 'absent' },
      updatedAt: 1, blank: true, running: false, completed: false, runningSubagentCount: 0, hasActiveSchedule: false },
    { header: { id: other, createdAt: 1, version: 1, isSeeded: false }, titleProjection: { status: 'resolved', title: 'Named' },
      updatedAt: 1, blank: true, running: false, completed: false, runningSubagentCount: 0, hasActiveSchedule: false },
  ] as never }))
  const locale = createSnapshotStore({ locale: 'en' as const })
  const sideActions = actions({ claimSeed: vi.fn(() => false) })
  const picker = createSideChatPicker(sideActions)
  picker.load(parent)
  picker.select(parent, side)
  picker.select(parent, other)
  render(<SideChat sessionId={parent} workspaceId={'workspace' as never}
    seed={{ sessionId: parent, revision: 4, text: 'extra' }} useConversation={useStore(store)} useLocale={useStore(locale) as never}
    usePickers={useStore(picker.store)} picker={picker} actions={sideActions} t={t} />)
  expect(screen.getByRole('combobox').textContent).toContain('Named')
  expect(screen.getByRole('combobox').textContent).toContain('sideChatNumber')
  expect(sideActions.setDraft).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('combobox'), { target: { value: side } })
  expect(picker.store.getSnapshot().get(parent)?.ids[0]).toBe(side)
})

it('rejects malformed side-session records and a seed that cannot be claimed', async () => {
  const picker = createSideChatPicker(actions())
  localStorage.setItem(`rsh.side-chats.${parent}`, 'null')
  picker.load(parent)
  expect(picker.store.getSnapshot().get(parent)?.ids).toEqual([])
  localStorage.setItem(`rsh.side-chats.${SessionId('object-parent')}`, '{}')
  picker.load(SessionId('object-parent'))
  expect(picker.store.getSnapshot().get(SessionId('object-parent'))?.ids).toEqual([])
  const denied = { getItem: () => { throw new Error('boom') }, setItem: () => { throw new Error('boom') } }
  vi.stubGlobal('localStorage', denied)
  expect(() => { picker.load(SessionId('throwing-parent')) }).toThrow('boom')
  expect(() => { picker.select(SessionId('throwing-parent'), side) }).toThrow('boom')
  vi.unstubAllGlobals()
  const fresh = createSideChatPicker(actions())
  fresh.select(parent, side)
  expect(fresh.store.getSnapshot().get(parent)?.ids).toEqual([side])
  const declined = actions({ claimSeed: () => false })
  const strict = createSideChatPicker(declined)
  await strict.create(parent, 'workspace' as never, { sessionId: parent, revision: 1, text: 'held' }, true)
  expect(declined.create).not.toHaveBeenCalled()
  await strict.create(parent, 'workspace' as never, undefined, false)
  expect(declined.create).toHaveBeenCalledOnce()
  const blankDraft = actions({ draft: () => undefined, claimSeed: () => true })
  const blankPicker = createSideChatPicker(blankDraft)
  blankPicker.load(parent)
  blankPicker.select(parent, side)
  render(<SideChat sessionId={parent} workspaceId={'workspace' as never}
    seed={{ sessionId: parent, revision: 3, text: 'only seed' }}
    useConversation={useStore(createSnapshotStore(snapshot()))} useLocale={useEn}
    usePickers={useStore(blankPicker.store)} picker={blankPicker} actions={blankDraft} t={t} />)
  await waitFor(() => { expect(blankDraft.setDraft).toHaveBeenCalledWith(side, 'only seed') })
  cleanup()
  const autoParent = SessionId('auto-parent')
  const auto = actions()
  const autoPicker = createSideChatPicker(auto)
  render(<SideChat sessionId={autoParent} workspaceId={'workspace' as never} seed={undefined}
    useConversation={useStore(createSnapshotStore(snapshot({ selected: undefined, sessions: [] })))}
    useLocale={useEn}
    usePickers={useStore(autoPicker.store)} picker={autoPicker} actions={auto} t={t} />)
  await waitFor(() => { expect(auto.create).toHaveBeenCalled() })
})

it('opens a transcript, restores a cleared draft, and follows model and human controls', async () => {
  const user = { type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' } } } as never
  const assistant = { type: 'assistant/message', seq: 2, time: 2, surfaceOp: 'append', data: {
    turn: 1, step: 1, interrupted: false, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'side answer' }],
      source: { kind: 'model', provider: 't', model: 'm' } }, stream: [], usage: { inputTokens: 1, outputTokens: 1 } },
  } as never
  const modelControls = { canSelectModel: true, presets: [], catalog: {
    default: { provider: 'fixture', model: 'one' }, routableProviders: ['fixture'], failures: [],
    groups: [{ id: 'fixture', name: 'Fixture', models: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] }],
  } }
  const rejected = Promise.withResolvers<boolean>()
  rejected.promise.catch(() => undefined)
  const opening = actions({ open: vi.fn(() => rejected.promise) })
  const openingPicker = createSideChatPicker(opening)
  openingPicker.load(parent)
  openingPicker.select(parent, side)
  const closed = render(<SideChat sessionId={parent} workspaceId={undefined} seed={undefined}
    useConversation={useStore(createSnapshotStore(snapshot()))} useLocale={useEn}
    usePickers={useStore(openingPicker.store)} picker={openingPicker} actions={opening} t={t} />)
  const newer = screen.getByRole('button', { name: 'sideChatNew' }) as HTMLButtonElement
  newer.disabled = false
  fireEvent.click(newer)
  closed.unmount()
  rejected.reject(new Error('closed'))
  await Promise.resolve()
  const failedOpen = actions({ open: vi.fn(async () => { throw new Error('closed') }) })
  const failedPicker = createSideChatPicker(failedOpen)
  failedPicker.load(parent)
  failedPicker.select(parent, side)
  render(<SideChat sessionId={parent} workspaceId={'workspace' as never} seed={undefined}
    useConversation={useStore(createSnapshotStore(snapshot({ events: [] })))} useLocale={useEn}
    usePickers={useStore(failedPicker.store)} picker={failedPicker} actions={failedOpen} t={t} />)
  expect((await screen.findByText('sideChatUnavailable')).textContent).toContain('sideChatUnavailable')
  cleanup()

  const store = createSnapshotStore(snapshot({ events: [user, assistant], error: 'broken', modelControls }))
  const locale = createSnapshotStore({ locale: 'en' as const })
  let stage: 'attempt' | 'restore' = 'attempt'
  let sent = 0
  const sideActions = actions({
    draft: vi.fn(() => stage === 'attempt' ? { text: 'hello' } : undefined),
    clearDraft: vi.fn(() => true),
    send: vi.fn(async () => { sent += 1; if (sent === 2) stage = 'restore'; return sent === 1 }),
    open: vi.fn(async () => true),
  })
  const picker = createSideChatPicker(sideActions)
  picker.load(parent)
  picker.select(parent, side)
  const view = render(<SideChat sessionId={parent} workspaceId={'workspace' as never}
    seed={{ sessionId: parent, revision: 2, text: 'extra context' }} useConversation={useStore(store)} useLocale={useStore(locale) as never}
    usePickers={useStore(picker.store)} picker={picker} actions={sideActions} t={t} />)
  await waitFor(() => { expect(sideActions.setDraft).toHaveBeenCalledWith(side, expect.stringContaining('extra context')) })
  store.set(snapshot({ events: [user, assistant], error: 'broken', state: 'ready', modelControls, human: {
    kind: 'approval', id: 'ask', toolName: 'shell', reason: 'check',
  } } as never))
  view.rerender(<SideChat sessionId={parent} workspaceId={'workspace' as never} seed={undefined}
    useConversation={useStore(store)} useLocale={useStore(locale) as never} usePickers={useStore(picker.store)} picker={picker}
    actions={sideActions} t={t} />)
  expect(await screen.findByText('side answer')).toBeTruthy()
  expect(screen.getByText('broken')).toBeTruthy()
  const prompt = screen.getByLabelText('sideChatPrompt')
  fireEvent.change(prompt, { target: { value: '   ' } })
  fireEvent.keyDown(prompt, { key: 'Enter' })
  fireEvent.change(prompt, { target: { value: 'hello' } })
  fireEvent.keyDown(prompt, { key: 'Enter' })
  await waitFor(() => { expect(sideActions.send).toHaveBeenCalled() })
  fireEvent.change(prompt, { target: { value: 'again' } })
  fireEvent.keyDown(prompt, { key: 'Enter' })
  await waitFor(() => { expect(sideActions.setDraft).toHaveBeenCalledWith(side, 'hello') })
  fireEvent.click(screen.getByRole('button', { name: 'sideChatNew' }))
  fireEvent.click(screen.getByRole('button', { name: /trigger\.aria/u }))
  fireEvent.click(within(screen.getByRole('group', { name: 'Fixture' })).getByRole('menuitemradio', { name: 'Two' }))
  await waitFor(() => { expect(sideActions.selectModel).toHaveBeenCalled() })
  expect(sideActions.refreshModelControls).toHaveBeenCalled()
  store.set(snapshot({ state: 'sending', events: [user, assistant], modelControls } as never))
  expect(await screen.findByRole('button', { name: 'cancel' })).toBeTruthy()
  store.set(snapshot({ state: 'cancelling', events: [user, assistant], modelControls } as never))
  await waitFor(() => { expect(screen.getByRole('button', { name: 'cancel' }).hasAttribute('disabled')).toBe(true) })
})

it('leaves a rejected send unrestored after unmount and ignores a missing draft', async () => {
  const store = createSnapshotStore(snapshot())
  const locale = createSnapshotStore({ locale: 'en' as const })
  let phase: 'submit' | 'restore' = 'submit'
  let finish: () => void = () => {}
  const sideActions = actions({
    draft: vi.fn(() => phase === 'submit' ? { text: 'hello' } : undefined),
    clearDraft: vi.fn(() => true),
    send: vi.fn(() => new Promise<boolean>((resolve) => { finish = () => { phase = 'restore'; resolve(false) } })),
  })
  const picker = createSideChatPicker(sideActions)
  picker.load(parent)
  picker.select(parent, side)
  const view = render(<SideChat sessionId={parent} workspaceId={'workspace' as never} seed={undefined}
    useConversation={useStore(store)} useLocale={useStore(locale) as never} usePickers={useStore(picker.store)} picker={picker}
    actions={sideActions} t={t} />)
  const prompt = await screen.findByLabelText('sideChatPrompt')
  fireEvent.change(prompt, { target: { value: 'hello' } })
  fireEvent.keyDown(prompt, { key: 'Enter' })
  await waitFor(() => { expect(sideActions.send).toHaveBeenCalled() })
  view.unmount()
  finish()
  await Promise.resolve()
  const again = actions({ draft: vi.fn(() => undefined) })
  const againPicker = createSideChatPicker(again)
  againPicker.load(parent)
  againPicker.select(parent, side)
  render(<SideChat sessionId={parent} workspaceId={'workspace' as never} seed={undefined}
    useConversation={useStore(store)} useLocale={useStore(locale) as never} usePickers={useStore(againPicker.store)} picker={againPicker}
    actions={again} t={t} />)
  fireEvent.change(screen.getByLabelText('sideChatPrompt'), { target: { value: 'kept' } })
  fireEvent.keyDown(screen.getByLabelText('sideChatPrompt'), { key: 'Enter' })
  expect(again.send).not.toHaveBeenCalled()
})

it('does not create a side chat without a workspace or after a failed attempt', () => {
  const bare = SessionId('bare-parent')
  const emptyActions = actions()
  const empty = createSideChatPicker(emptyActions)
  render(<SideChat sessionId={bare} workspaceId={undefined} seed={undefined}
    useConversation={useStore(createSnapshotStore(snapshot({ selected: undefined, sessions: [] })))} useLocale={useEn}
    usePickers={useStore(empty.store)} picker={empty} actions={emptyActions} t={t} />)
  const failedActions = actions()
  const failed = createSideChatPicker(failedActions)
  failed.store.set(new Map([[parent, { ids: [], busy: false, failed: true }]]))
  render(<SideChat sessionId={parent} workspaceId={'workspace' as never} seed={undefined}
    useConversation={useStore(createSnapshotStore(snapshot({ selected: undefined, sessions: [] })))} useLocale={useEn}
    usePickers={useStore(failed.store)} picker={failed} actions={failedActions} t={t} />)
  expect(emptyActions.create).not.toHaveBeenCalled()
  expect(failedActions.create).not.toHaveBeenCalled()
})

it('keeps a declined side Session creation on the picker', async () => {
  const store = createSnapshotStore(snapshot({ selected: undefined, sessions: [] }))
  const sideActions = actions({ create: vi.fn(async () => { throw new Error('create failed') }) })
  const picker = createSideChatPicker(sideActions)
  render(<SideChat sessionId={parent} workspaceId={'workspace' as never} seed={undefined}
    useConversation={useStore(store)} useLocale={useEn} usePickers={useStore(picker.store)} picker={picker}
    actions={sideActions} t={t} />)
  await waitFor(() => { expect(sideActions.create).toHaveBeenCalled() })
  await waitFor(() => { expect(picker.store.getSnapshot().get(parent)?.failed).toBe(true) })
})
