// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@redspark/rsh-session/types'
import { createSnapshotStore } from '@redspark/rsh-client-store'
import { plugin as locale } from '@redspark/rsh-client-locale/native'
import { plugin as renderer } from '@redspark/rsh-client-ui-renderer/native'
import { plugin as commands, type NativeCommandService } from '@redspark/rsh-client-ui-commands/native'
import type { NativeSessionClient, NativeWorkspaceFilesClient } from '@redspark/rsh-client-native-session/native'
import type { NativeSessionListItem } from '@redspark/rsh-client-native-session/list-types'
import { plugin as sessionPresentation, type NativeConversationService, type NativeConversationSnapshot } from '@redspark/rsh-client-ui-session/native'
import type { MainPanelId, NativeLayoutService } from '@redspark/rsh-client-ui-layout/native'
import type { PropsRenderSlots } from '@redspark/rsh-client-ui-slots'
import { plugin } from '../src/native.tsx'

const parent = SessionId('fixture-parent')
const child = SessionId('fixture-child')
const overview = 'context-insights' as MainPanelId
const composition = { system: 2, tools: 3, user: 9, injected: 0, skills: 0, reasoning: 0, answers: 0, toolCalls: 0, toolResults: 0 }
const summary = { composition, days: [], missingUsage: 0, pressure: 14, capacity: 100 }

function row(id: SessionId, subagent: boolean): NativeSessionListItem {
  return {
    header: { id, createdAt: Date.now(), version: SESSION_FORMAT_VERSION, isSeeded: false, cwd: '/workspace',
      ...subagent ? { origin: 'subagent', parentSession: parent } : {},
    },
    titleProjection: { status: 'resolved', title: id }, updatedAt: Date.now(), blank: false, running: false, completed: true,
    runningSubagentCount: 0, hasActiveSchedule: false,
  }
}

type Slots = 'main' | 'settings.section' | 'native.conversation.tab' | 'native.rightbar.section' | 'sidebar.panellist' | 'shell.overlay'

function Shell({ renderSlot }: PropsRenderSlots<Slots>) {
  return <>
    <nav aria-label="Fixture sidebar">{renderSlot('sidebar.panellist', { size: 16, active: false })}</nav>
    <section aria-label="Fixture overview">{renderSlot('main', {}, { entryKey: overview })}</section>
    <section aria-label="Fixture tab">{renderSlot('native.conversation.tab', { sessionId: parent }, { entryKey: 'context' })}</section>
    <section aria-label="Fixture Fleet">{renderSlot('native.conversation.tab', { sessionId: child }, { entryKey: 'fleet' })}</section>
    <aside aria-label="Fixture details">{renderSlot('native.rightbar.section', { sessionId: child }, { entryKey: 'context' })}</aside>
    <aside aria-label="Fixture Fleet details">{renderSlot('native.rightbar.section', { sessionId: parent }, { entryKey: 'fleet' })}</aside>
    {renderSlot('shell.overlay', {})}
    {renderSlot('settings.section', { close: () => {} }, { only: 'context-insight' })}
    {renderSlot('settings.section', { close: () => {} }, { only: 'agent-fleet' })}
  </>
}

it.each([true, false])('installs real Native contributions with Workspace files available: %s', async (filesAvailable) => {
  const parentRow = row(parent, false)
  const childRow = row(child, true)
  const rows = [parentRow, childRow]
  const state = createSnapshotStore<NativeConversationSnapshot>({ sessions: rows, selected: parent, state: 'ready' })
  const open = vi.fn<NativeConversationService['open']>().mockResolvedValue(true)
  const selectPanel = vi.fn<NativeLayoutService['selectPanel']>()
  const closeRightbar = vi.fn<NativeLayoutService['closeRightbar']>()
  const panelInfo = createSnapshotStore<ReturnType<NativeLayoutService['panelInfo']['getSnapshot']>>({ activePanelId: overview })
  let navigation = new AbortController()
  const beginNavigation = (): AbortSignal => {
    navigation.abort()
    navigation = new AbortController()
    return navigation.signal
  }
  const mainContext = vi.fn<NativeSessionClient['contextInsights']>().mockResolvedValue({ summary, steps: [], pending: false,
    activity: [{ seq: 1, time: Date.now(), kind: 'file', label: 'read', state: 'ok', filePath: 'sample.md' }],
  })
  const childContext = vi.fn<NativeSessionClient['subagentContext']>().mockResolvedValue({ summary, steps: [], activity: [], pending: false })
  const mainDetail = vi.fn<NativeSessionClient['contextDetail']>().mockResolvedValue({ cut: 0, items: [] })
  const childDetail = vi.fn<NativeSessionClient['subagentContextDetail']>().mockResolvedValue({ cut: 0, items: [] })
  const account = vi.fn<NativeSessionClient['accountsBalance']>().mockResolvedValue({ status: 'signed-out' })
  const balance = vi.fn<NativeSessionClient['deepseekApiBalance']>().mockResolvedValue({
    status: 'ready', wallets: [{ currency: 'USD', balance: '1.50' }], bonusWallets: [],
  })
  const fileRead = vi.fn<NativeWorkspaceFilesClient['read']>().mockResolvedValue({
    absolutePath: '/workspace/sample.md', version: 'test', text: 'preview from the workspace', lines: 1, eof: true, offset: 1,
  })
  const pricesChanged = Promise.withResolvers<boolean>()
  const overviewRead = vi.fn(async (ids: readonly SessionId[]) => ids.map(sessionId => ({ sessionId, summary })))
  const rpc = {
    contextInsights: mainContext, contextDetail: mainDetail, subagentContext: childContext, subagentContextDetail: childDetail,
    contextOverview: overviewRead,
    commands: async () => [{ name: 'context', description: 'Inspect data' }],
    settingsEvents: async function* () {
      if (await pricesChanged.promise) yield { type: 'llm/adapters-updated' } as const
    },
    accountsBalance: account, deepseekApiBalance: balance,
    fleetSettings: async () => ({ defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 0 }),
    fleetSettingsUpdate: async () => ({ defaults: { maxLayers: 4, maxAgents: 4, allowManagement: true }, active: 0 }),
  } satisfies Partial<NativeSessionClient>
  const services: NativePlugin = {
    name: 'context-test-services', apiVersion: 1, targets: ['client'], requires: [],
    provides: ['clientNativeSession', 'clientNativeLayout', 'clientNativeConversation',
      ...(filesAvailable ? ['clientNativeWorkspaceFiles'] as const : [])],
    resolve: () => (context) => {
      context.provide('clientNativeSession', rpc as unknown as NativeSessionClient)
      context.provide('clientNativeLayout', { selectPanel, closeRightbar, panelInfo, beginNavigation } as unknown as NativeLayoutService)
      context.provide('clientNativeConversation', { ...state, open } as unknown as NativeConversationService)
      if (filesAvailable) context.provide('clientNativeWorkspaceFiles', { read: fileRead } as unknown as NativeWorkspaceFilesClient)
    },
  }
  let commandService: NativeCommandService | undefined
  const labels: string[] = []
  const container = document.createElement('div')
  document.body.append(container)
  const shell: NativePlugin = {
    name: 'context-test-shell', apiVersion: 1, targets: ['client'],
    requires: ['clientSlots', 'clientRenderer', 'clientNativeCommands'], provides: [],
    resolve: () => (context) => {
      const slots = context.require('clientSlots')
      commandService = context.require('clientNativeCommands')
      context.own(slots.register({ name: 'root', children: {
        main: { kind: 'keyed', scope: 'root' },
        'native.conversation.tab': { kind: 'keyed', scope: 'root' },
        'native.rightbar.section': { kind: 'keyed', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
        'shell.overlay': { kind: 'list', scope: 'root' },
        'settings.section': { kind: 'list', scope: 'root' },
      } }, Shell))
      for (const slot of ['native.conversation.tab', 'native.rightbar.section', 'sidebar.panellist', 'settings.section'] as const) {
        const remember = (): void => {
          for (const { options } of slots.entries(slot)) {
            if (typeof options.label === 'function') labels.push(options.label())
          }
        }
        context.own(slots.subscribe(slot, remember))
        remember()
      }
      context.own(context.require('clientRenderer').mount(container, { render: () => slots.renderSlot('root', {}) }, context.signal))
    },
  }
  const scope = new NativeScope()
  const host = new NativeHost(resolveInstallation([
    ...[renderer, services, commands, sessionPresentation, plugin, shell].map(row => ({ plugin: row, scope, config: undefined })),
    { plugin: locale, scope, config: { locale: 'en' } },
  ], 'client'))
  try {
    await act(async () => { await host.start() })
    expect(labels).toContain('Context Insights')
    expect(labels).toContain('Context')
    expect(labels).toContain('Fleet')
    expect(labels).toContain('Context settings')
    const parentTab = within(screen.getByRole('region', { name: 'Fixture tab' }))
    const childPanel = within(screen.getByRole('complementary', { name: 'Fixture details' }))
    fireEvent.click(await parentTab.findByRole('button', { name: 'Browse prompt' }))
    fireEvent.click(await childPanel.findByRole('button', { name: 'Browse prompt' }))
    expect(mainContext).toHaveBeenCalledWith(parent, expect.any(AbortSignal), undefined)
    expect(childContext).toHaveBeenCalledWith({ parentSessionId: parent, childSessionId: child }, expect.any(AbortSignal), undefined)
    expect(mainDetail).toHaveBeenCalled()
    expect(childDetail).toHaveBeenCalledWith({ parentSessionId: parent, childSessionId: child }, expect.anything(), expect.any(AbortSignal))
    const mountedReads = [mainContext, childContext, overviewRead] as const
    const previousReads = mountedReads.map(read => read.mock.calls.length)
    await act(async () => { pricesChanged.resolve(true) })
    await waitFor(() => {
      expect(mountedReads.every((read, index) => read.mock.calls.length > previousReads[index]!)).toBe(true)
    })
    if (filesAvailable) {
      const evidence = parentTab.getByText('read').closest('details')
      if (evidence === null) throw new Error('File evidence should be a disclosure')
      evidence.open = true
      fireEvent.click(within(evidence).getByRole('button', { name: 'Preview file' }))
      expect(await within(evidence).findByText('preview from the workspace')).toBeTruthy()
      expect(fileRead).toHaveBeenCalledWith(parent, 'sample.md', { limit: 200 }, expect.any(AbortSignal))
    }
    await act(async () => { await commandService?.pick(parent, 'context') })
    const dialog = await screen.findByRole('dialog', { name: 'Context' })
    expect(await within(dialog).findByText('14 / 100 tokens')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await act(async () => {
      state.set({ sessions: [parentRow], header: childRow.header, selected: child, state: 'ready',
        events: [{ type: 'turn/start', seq: SessionSeq(1), time: Date.now(), data: { turn: 1 } }],
      })
      await commandService?.pick(child, 'context')
    })
    expect(await within(screen.getByRole('dialog', { name: 'Context' })).findByText('14 / 100 tokens')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    if (!filesAvailable) {
      await act(async () => {
        state.set({ sessions: [childRow], header: childRow.header, selected: child, state: 'ready' })
        await commandService?.pick(parent, 'context')
      })
      const pendingOnOldSession = within(screen.getByRole('dialog', { name: 'Context' }))
      expect(await pendingOnOldSession.findByText('14 / 100 tokens')).toBeTruthy()
      fireEvent.click(pendingOnOldSession.getByRole('button', { name: 'Close' }))
      const { parentSession: _parent, ...orphan } = childRow.header
      await act(async () => {
        state.set({ sessions: [parentRow], header: orphan, selected: child, state: 'ready' })
        await commandService?.pick(child, 'context')
      })
      const refused = within(screen.getByRole('dialog', { name: 'Context' }))
      expect((await refused.findByRole('alert')).textContent).toContain('Context is unavailable.')
      fireEvent.click(refused.getByRole('button', { name: 'Close' }))
    }
    await act(async () => { state.set({ sessions: rows, selected: parent, state: 'ready' }) })

    const mainFleet = within(screen.getByRole('region', { name: 'Fixture Fleet' }))
    const railFleet = within(screen.getByRole('complementary', { name: 'Fixture Fleet details' }))
    panelInfo.set({ activePanelId: null })
    fireEvent.click(mainFleet.getByRole('button', { name: `Open session for ${parent}` }))
    await waitFor(() => { expect(open).toHaveBeenCalledWith(parent) })
    expect(selectPanel).not.toHaveBeenCalled()
    expect(closeRightbar).not.toHaveBeenCalled()
    const selectingChild = Promise.withResolvers<boolean>()
    open.mockReturnValueOnce(selectingChild.promise)
    const openChild = railFleet.getByRole('button', { name: `Open session for ${child}` })
    fireEvent.click(openChild)
    fireEvent.click(openChild)
    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenLastCalledWith(child)
    expect(closeRightbar).not.toHaveBeenCalled()
    await act(async () => { selectingChild.resolve(true) })
    expect(closeRightbar).not.toHaveBeenCalled()
    fireEvent.click(railFleet.getByRole('button', { name: 'Open session for fixture-parent' }))
    await waitFor(() => { expect(closeRightbar).toHaveBeenCalled() })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => { expect(screen.getByText('Saved.')).toBeTruthy() })

    fireEvent.change(screen.getByRole('combobox', { name: 'DeepSeek balance' }), { target: { value: 'api' } })
    expect(await screen.findByText('USD 1.50')).toBeTruthy()
    expect(account).toHaveBeenCalled()
    expect(balance).toHaveBeenCalled()
    const placement = screen.getByRole('combobox', { name: 'Context entry points' })
    fireEvent.change(placement, { target: { value: 'rightbarOnly' } })
    await waitFor(() => { expect(parentTab.queryByRole('heading')).toBeNull() })
    expect(childPanel.getByRole('heading', { name: 'Estimated composition' })).toBeTruthy()
    fireEvent.change(placement, { target: { value: 'tabOnly' } })
    await parentTab.findByRole('heading', { name: 'Estimated composition' })
    expect(childPanel.queryByRole('heading')).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: 'Default date range' }), { target: { value: 'week' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Timeline granularity' }), { target: { value: 'turns' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Timeline display' }), { target: { value: 'delta' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show the Fleet tab' }))
    await waitFor(() => {
      expect(within(screen.getByRole('region', { name: 'Fixture Fleet' })).queryByRole('heading')).toBeNull()
    })
    const view = within(screen.getByRole('region', { name: 'Fixture overview' }))
    panelInfo.set({ activePanelId: overview })
    fireEvent.click(view.getByRole('button', { name: 'Last 7 days' }))
    fireEvent.click(view.getByRole('button', { name: parent }))
    await waitFor(() => { expect(open).toHaveBeenLastCalledWith(parent) })
    await waitFor(() => { expect(selectPanel).toHaveBeenCalledWith(null) })
    const failure = new Error('Selection unavailable')
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      open.mockRejectedValueOnce(failure)
      fireEvent.click(view.getByRole('button', { name: parent }))
      await waitFor(() => { expect(diagnostic).toHaveBeenCalledWith('context insights: Session navigation failed', failure) })
      const late = Promise.withResolvers<boolean>()
      open.mockReturnValueOnce(late.promise)
      fireEvent.click(view.getByRole('button', { name: parent }))
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show Context Insights in the sidebar' }))
      await waitFor(() => { expect(view.queryByRole('heading')).toBeNull() })
      await act(async () => { await host.stop() })
      await act(async () => { late.reject(failure); await late.promise.catch(() => undefined) })
      expect(diagnostic).toHaveBeenCalledTimes(1)
    } finally {
      diagnostic.mockRestore()
    }
  } finally {
    pricesChanged.resolve(false)
    await act(async () => { await host.stop() })
    container.remove()
    localStorage.clear()
  }
})
