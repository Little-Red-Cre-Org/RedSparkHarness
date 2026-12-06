// @vitest-environment jsdom
/** Right-bar workspace sections render through the slot the shell occupies. */
import type { ReactNode } from 'react'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { createSnapshotStore } from '@redspark/rsh-client-store'
import { SessionId, type SessionHeader } from '@redspark/rsh-session/types'
import type { NativeSessionListItem } from '@redspark/rsh-client-native-session/native'
import type { NativeConversationSnapshot } from '@redspark/rsh-client-ui-session/native'
import type { LayoutInfo } from '@redspark/rsh-client-ui-layout/native'
import { plugin as renderer } from '../../ui-renderer/src/native.ts'
import { plugin as locale } from '../../locale/src/native.ts'
import { plugin as sessionPresentation } from '../../ui-session/src/native.ts'
import { plugin as rightbar } from '../src/native.ts'

const id = 'workspace-session' as SessionId
const header = { id, version: 1, createdAt: 1, isSeeded: false, cwd: '/workspace/app' } as unknown as SessionHeader
const row = { header, titleProjection: { status: 'resolved', title: 'Workspace' }, updatedAt: 1, blank: false,
  running: false, completed: true, runningSubagentCount: 0, hasActiveSchedule: false, workspaceId: 'ws' } as NativeSessionListItem

const started: NativeHost[] = []
afterEach(async () => {
  cleanup()
  document.body.replaceChildren()
  while (started.length > 0) await started.pop()?.stop()
})

it('shows files, changes, activity, and fullscreen workspace tools', async () => {
  const layoutInfo = createSnapshotStore<LayoutInfo>({
    sidebar: 240, viewportWidth: 1280, narrowExpanded: false, rightbar: 360,
    rightbarShown: true, rightbarTrack: true, rightbarFullscreen: false, rightbarInstant: false,
  })
  const conversation = createSnapshotStore<NativeConversationSnapshot>({
    sessions: [row], selected: id, header, state: 'ready', events: [],
  })
  const files = { list: vi.fn(async () => ({ path: '.', truncated: false, entries: [{ name: 'notes.txt', type: 'file' as const }] })),
    read: vi.fn(async () => ({ text: 'hello', lines: 1, eof: true, version: 'v1', offset: 1, absolutePath: '/workspace/app/notes.txt' })),
    stat: vi.fn(), readAll: vi.fn(async () => ({ data: btoa('hello'), version: 'v1', absolutePath: '/workspace/app/notes.txt' })),
    readRelated: vi.fn(), follow: async function* () { yield { kind: 'ready' } } }
  const change = { path: 'notes.txt', group: 'working' as const, status: 'M' }
  const source = {
    status: vi.fn(async () => ({ kind: 'git' as const, branch: 'main', truncated: false, changes: [change] })),
    diff: vi.fn(async () => ({ text: '@@ -1 +1 @@\n-old\n+new\n', truncated: false })),
  }
  const services: NativePlugin = {
    apiVersion: 1, name: 'test-rightbar-services', targets: ['client'], requires: [],
    provides: ['clientNativeLayout', 'clientNativeConversation', 'clientNativeSession',
      'clientNativeWorkspaceFiles', 'clientNativeSourceControl'],
    resolve: () => (context) => {
      context.provide('clientNativeLayout', {
        layoutInfo, isRightbarShown: () => layoutInfo.getSnapshot().rightbarShown, collapseNarrow: () => {},
        openRightbar: () => { layoutInfo.set({ ...layoutInfo.getSnapshot(), rightbarShown: true }) },
        closeRightbar: () => { layoutInfo.set({ ...layoutInfo.getSnapshot(), rightbarShown: false, rightbarFullscreen: false }) },
        selectPanel: () => {},
      } as never)
      context.provide('clientNativeConversation', conversation as never)
      context.provide('clientNativeSession', {
        history: async () => ({ header, events: [], inheritedEventCount: 0 }),
        close: async () => {},
      } as never)
      context.provide('clientNativeWorkspaceFiles', files as never)
      context.provide('clientNativeSourceControl', source as never)
    },
  }
  const shell: NativePlugin = {
    apiVersion: 1, name: 'test-rightbar-shell', targets: ['client'], requires: ['clientSlots', 'clientRenderer'], provides: [],
    resolve: () => (context) => {
      const slots = context.require('clientSlots')
      type Render = (props: { renderSlot: (slot: string, owner?: object) => ReactNode }) => ReactNode
      const register = slots.register.bind(slots) as (options: object, component: Render) => () => void
      context.own(register({
        name: 'root',
        children: { rightbar: { kind: 'single', scope: 'root' }, main: { kind: 'single', scope: 'root' } },
      },
      ({ renderSlot }) => <div data-center-col data-sidebar-col>
        {renderSlot('rightbar', { width: 360, viewportWidth: 1280, canShow: true })}
        {renderSlot('main', {})}
      </div>))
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
    { plugin: sessionPresentation, scope, config: undefined },
    { plugin: rightbar, scope, config: undefined },
    { plugin: shell, scope, config: undefined },
  ], 'client'))
  await host.start()
  started.push(host)
  expect(await screen.findByRole('heading', { name: 'Workspace' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Files' }))
  fireEvent.click(screen.getByRole('button', { name: 'Changes' }))
  fireEvent.click(screen.getByRole('button', { name: 'Session details' }))
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  fireEvent.click(screen.getByRole('button', { name: 'Files' }))
  fireEvent.click(await screen.findByRole('button', { name: 'notes.txt' }))
  fireEvent.click(screen.getByRole('button', { name: 'Close workspace panel' }))
  layoutInfo.set({ ...layoutInfo.getSnapshot(), rightbarShown: true, rightbarFullscreen: true })
  fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
})
