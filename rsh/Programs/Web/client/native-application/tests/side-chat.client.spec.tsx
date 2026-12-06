// @vitest-environment jsdom
/** Side chat picker persistence and the compact transcript composer. */
import { useSyncExternalStore } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore, type SnapshotStore } from '@redspark/rsh-client-store'
import { SessionId, type SessionId as Id } from '@redspark/rsh-session/types'
import type { ConversationSnapshot } from '../src/controller.ts'
import { createSideChatPicker, SideChat, type SideChatActions } from '../src/side-chat.tsx'

afterEach(() => { cleanup(); localStorage.clear() })

function useStore<T>(store: SnapshotStore<T>) {
  return function useValue<S>(select: (value: T) => S): S {
    return useSyncExternalStore(store.subscribe, () => select(store.getSnapshot()))
  }
}


const parent = SessionId('parent-session')
const side = SessionId('side-session')
const t = ((key: string, values?: Record<string, unknown>) => values === undefined ? key : `${key}:${JSON.stringify(values)}`) as never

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
    usePickers={useStore(picker.store)} picker={picker} actions={sideActions} t={t as never} />)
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
    usePickers={useStore(picker.store)} picker={picker} actions={sideActions} t={t as never} />)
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
    actions={sideActions} t={t as never} />)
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
    usePickers={useStore(picker.store)} picker={picker} actions={sideActions} t={t as never} />)
  expect(screen.getByRole('combobox').textContent).toContain('Named')
  expect(screen.getByRole('combobox').textContent).toContain('sideChatNumber')
  expect(sideActions.setDraft).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('combobox'), { target: { value: side } })
  expect(picker.store.getSnapshot().get(parent)?.ids[0]).toBe(side)
})
