// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  NativeModeControls, NativeModelControls, NativePermissionControls, NativeSessionClient,
} from '@redspark/rsh-client-native-session/native'
import { SESSION_FORMAT_VERSION, type SessionId } from '@redspark/rsh-session/types'
import { NativeConversationController, type ConversationSnapshot } from '../src/controller.ts'
import type { ConversationLocaleKey } from '../src/locales.ts'
import { ConversationModeLabel, ModelControls, ModelPickerControl } from '../src/model-controls.tsx'
import { en } from '../src/locales.ts'

const controllers: NativeConversationController[] = []

afterEach(async () => {
  cleanup()
  await Promise.all(controllers.splice(0).map(controller => controller.close()))
})

async function renderControls() {
  let mode: NativeModeControls = {
    current: 'standard', options: [{ id: 'standard', name: 'Standard' }, { id: 'minimal', name: 'Minimal' }],
    revision: 7, locked: false, canSelect: true, planMode: { available: true, active: false },
  }
  let permission: NativePermissionControls = {
    available: true, currentValue: 'workspace-write', options: [
      { value: 'read-only', name: 'read-only' }, { value: 'workspace-write', name: 'workspace-write' },
    ],
  }
  const selectPreset = vi.fn(async ({ preset }: { preset: string }) => {
    mode = { ...mode, current: preset, revision: 8 }
  })
  const selectPlanMode = vi.fn(async (_id: SessionId, active: boolean) => ({
    active: false, pending: active, outcome: 'queued' as const,
  }))
  const selectPermissionPreset = vi.fn(async (_id: SessionId, preset: string) => {
    permission = { ...permission, currentValue: preset }
  })
  const client = {
    async modelControls() { return { catalog: null, canSelectModel: false, presets: [] } },
    async modeControls() { return mode },
    async permissionControls() { return permission },
    selectPreset,
    selectPlanMode,
    selectPermissionPreset,
    async *follow() { yield { type: 'baseline' as const, items: [] } },
    async attach() { return undefined },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async history(id: SessionId) {
      return { header: { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false },
        events: [], inheritedEventCount: 0 }
    },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  controllers.push(controller)
  await controller.load()
  await controller.select('session-alpha' as SessionId)
  const Live = () => <ModelControls snapshot={useSyncExternalStore(controller.subscribe, controller.getSnapshot)}
    selectPlanMode={controller.selectPlanMode.bind(controller)}
    selectPermissionPreset={controller.selectPermissionPreset.bind(controller)}
    t={key => en[key]} />
  render(<Live />)
  return { controller, selectPreset, selectPlanMode, selectPermissionPreset }
}

it.each(['plan', 'permission'] as const)('routes the %s composer control through the Host Client', async (control) => {
  const { controller, selectPreset, selectPlanMode, selectPermissionPreset } = await renderControls()

  if (control === 'plan') {
    fireEvent.click(screen.getByRole('button', { name: en.planModeOff }))
    await waitFor(() => {
      expect(selectPlanMode).toHaveBeenCalledWith('session-alpha', true, expect.any(AbortSignal))
    })
    expect(controller.getSnapshot().modeControls?.planMode).toEqual({ available: true, active: false, pending: true })
  } else {
    expect(screen.getByRole('button', { name: 'Auto review' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Auto review' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Read only' }))
    await waitFor(() => {
      expect(selectPermissionPreset).toHaveBeenCalledWith('session-alpha', 'read-only', expect.any(AbortSignal))
    })
    expect(controller.getSnapshot().permissionControls?.currentValue).toBe('read-only')
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Read only' })) })
  }
  expect(selectPreset).not.toHaveBeenCalled()
})

it('opens the title mode chip, applies the selected Host preset, and returns focus to the chip', async () => {
  const { controller, selectPreset } = await renderControls()
  const t = (key: ConversationLocaleKey, params?: Record<string, unknown>): string =>
    key === 'modeLabel' ? en.modeLabel.replace('{name}', String(params?.name)) : en[key]
  const Live = () => <ConversationModeLabel snapshot={useSyncExternalStore(controller.subscribe, controller.getSnapshot)}
    selectPreset={controller.selectPreset.bind(controller)} t={t} />
  render(<Live />)

  fireEvent.click(screen.getByRole('button', { name: 'Mode: Standard' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Minimal' }))
  await waitFor(() => {
    expect(selectPreset).toHaveBeenCalledWith({
      id: 'session-alpha', preset: 'minimal', expectedRevision: 7,
    }, expect.any(AbortSignal))
  })
  await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Mode: Minimal' })) })
})

it.each([{ catalogError: 'catalog offline' }])('keeps catalog failures retryable and locks loaded rows without a Session ($catalogError)', async ({ catalogError }) => {
  const snapshot: ConversationSnapshot = {
    sessions: [], events: [], state: 'ready', error: catalogError,
  }
  const refreshModelControls = vi.fn(async () => undefined)
  const selectModel = vi.fn(async () => undefined)
  const t = (key: ConversationLocaleKey, params?: Record<string, unknown>): string =>
    key === 'error.action' ? `Failed: ${String(params?.message)}` : key

  const view = render(<ModelPickerControl snapshot={snapshot} selectModel={selectModel}
    refreshModelControls={refreshModelControls} t={t} />)

  const trigger = screen.getByRole<HTMLButtonElement>('button', { name: 'trigger.selectAria' })
  expect(trigger.disabled).toBe(false)
  fireEvent.click(trigger)
  expect(await screen.findByText('Failed: catalog offline')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'retry' }))

  expect(refreshModelControls).toHaveBeenCalledTimes(2)
  view.rerender(<ModelPickerControl snapshot={{ ...snapshot, state: 'sending', error: undefined }}
    selectModel={selectModel} refreshModelControls={refreshModelControls} t={t} />)
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(screen.getByText('status.loading')).toBeTruthy()

  view.rerender(<ModelPickerControl snapshot={{ ...snapshot, error: undefined, modelControls: {
    canSelectModel: true, presets: [], catalog: {
      default: { provider: 'fixture', model: 'one' }, routableProviders: ['fixture'], failures: [], groups: [{ id: 'fixture', name: 'Fixture', models: [
        { id: 'one', name: 'One', reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: 'High' }] } },
        { id: 'two', name: 'Two' },
      ] }],
    },
  } }} selectModel={selectModel} refreshModelControls={refreshModelControls} t={t} />)
  const model = screen.getByRole<HTMLButtonElement>('menuitemradio', { name: 'Two' })
  expect.soft(model.disabled).toBe(true)
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  fireEvent.click(screen.getByRole('menuitem', { name: /menu\.effort/ }))
  expect(screen.getByRole<HTMLButtonElement>('menuitemradio', { name: 'High' }).disabled).toBe(true)
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }))
  expect(selectModel).not.toHaveBeenCalled()
})

it('keeps the picker open across its open-time reload and still selects a model', async () => {
  const modelControls: ConversationSnapshot['modelControls'] = {
    canSelectModel: true, presets: [], catalog: {
      default: { provider: 'fixture', model: 'one' }, routableProviders: ['fixture'], failures: [], groups: [{ id: 'fixture', name: 'Fixture', models: [
        { id: 'one', name: 'One' }, { id: 'two', name: 'Two' },
      ] }, { id: 'secondary', name: 'Secondary provider', models: [{ id: 'two-alt', name: 'Two' }] }],
    },
  }
  const snapshot: ConversationSnapshot = {
    sessions: [], events: [], state: 'ready', selected: 'session-alpha' as SessionId, modelControls,
  }
  const refreshModelControls = vi.fn(async () => undefined)
  const selectModel = vi.fn(async () => undefined)
  const view = render(<ModelPickerControl snapshot={snapshot} selectModel={selectModel}
    refreshModelControls={refreshModelControls} t={key => key} />)
  const trigger = screen.getByRole('button', { name: 'trigger.aria' })
  fireEvent.click(trigger)
  expect(refreshModelControls).toHaveBeenCalledTimes(1)
  // The reload locks the controls; the browser then drops focus from the trigger to nowhere.
  view.rerender(<ModelPickerControl snapshot={{ ...snapshot, state: 'loading' }} selectModel={selectModel}
    refreshModelControls={refreshModelControls} t={key => key} />)
  expect(trigger.hasAttribute('disabled')).toBe(false)
  fireEvent.blur(trigger, { relatedTarget: null })
  view.rerender(<ModelPickerControl snapshot={snapshot} selectModel={selectModel}
    refreshModelControls={refreshModelControls} t={key => key} />)
  expect(screen.getByRole('menu')).toBeTruthy()
  // Keyboard focus stays in the card across the reload and the pane drill.
  expect(screen.getByRole('menuitemradio', { name: 'One' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'One' }))
  expect(screen.getByRole('group', { name: 'Secondary provider' })).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.click(trigger)
  fireEvent.click(within(screen.getByRole('group', { name: 'Fixture' }))
    .getByRole('menuitemradio', { name: 'TwoFixture' }))
  await waitFor(() => { expect(selectModel).toHaveBeenCalledWith({ provider: 'fixture', model: 'two' }) })
})

it('keeps the model picker open and focused when a background catalog refresh lands', async () => {
  const catalog = (models: readonly { id: string; name: string }[]) => ({
    default: { provider: 'fixture', model: 'one' },
    routableProviders: ['fixture'],
    failures: [],
    groups: [{ id: 'fixture', name: 'Fixture', models }],
  })
  const initial = catalog([{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }])
  const refreshed = catalog([{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }, { id: 'three', name: 'Three' }])
  const background = Promise.withResolvers<NativeModelControls>()
  let reads = 0
  const client = {
    modelControls() {
      reads += 1
      return reads <= 2
        ? Promise.resolve({ catalog: initial, canSelectModel: true, presets: [] })
        : background.promise
    },
    async modeControls() {
      return { current: null, options: [], revision: null, locked: false, canSelect: false,
        planMode: { available: false, active: false } }
    },
    async permissionControls() { return { available: false, currentValue: null, options: [] } },
    async *follow() { yield { type: 'baseline' as const, items: [] } },
    async attach() { return undefined },
    async submissions() { return { throughSeq: -1, submissions: [] } },
    async history(id: SessionId) {
      return { header: { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false },
        events: [], inheritedEventCount: 0 }
    },
  } as unknown as NativeSessionClient
  const controller = new NativeConversationController(client, { maxLiveTextChars: 100, maxLiveEvents: 10 })
  controllers.push(controller)
  await controller.load()
  await controller.select('session-alpha' as SessionId)
  const Live = () => <ModelPickerControl snapshot={useSyncExternalStore(controller.subscribe, controller.getSnapshot)}
    selectModel={async () => {}} refreshModelControls={controller.refreshModelControls.bind(controller)} t={key => en[key]} />
  render(<Live />)

  fireEvent.click(screen.getByRole('button', { name: /^Select model, current/ }))
  const focused = await screen.findByRole('menuitemradio', { name: 'Two' })
  focused.focus()
  expect(document.activeElement).toBe(focused)
  expect(controller.getSnapshot().state).toBe('ready')

  controller.requestModelControlsRefresh()
  expect(reads).toBe(3)
  background.resolve({ catalog: refreshed, canSelectModel: true, presets: [] })
  expect(await screen.findByRole('menuitemradio', { name: 'Three' })).toBeTruthy()
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(controller.getSnapshot().state).toBe('ready')
  expect(document.activeElement).toBe(focused)
})
