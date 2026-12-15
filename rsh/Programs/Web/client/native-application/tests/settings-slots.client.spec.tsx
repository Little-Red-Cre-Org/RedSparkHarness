// @vitest-environment jsdom
/**
 * The Native settings host declares the slots feature packages register into,
 * and the page renders those registrations.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PropsRenderSlots } from '@redspark/rsh-client-ui-slots'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeHost, NativeScope, resolveInstallation } from '@redspark/rsh-native-runtime'
import type { NativeDirectoryPickerClient, NativeSessionClient } from '@redspark/rsh-client-native-session/native'
import type { NativeWorkspaceClient } from '@redspark/rsh-client-native-session/workspaces'
import { plugin as application } from '../src/native.ts'
import { plugin as locale } from '../../locale/src/native.ts'
import { plugin as renderer } from '../../ui-renderer/src/native.ts'
import { plugin as theme } from '../../ui-theme/src/native.ts'
import { plugin as sessionPresentation } from '../../ui-session/src/native.ts'
import { requestNativeModelSettings } from '../src/settings-request.ts'

function untilAbort(signal?: AbortSignal): Promise<void> {
  if (signal === undefined) return new Promise<void>(() => {})
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
}

const settingsDocument = {
  hasDocument: false,
  describes: 0,
  open: vi.fn(async () => {}),
}

function sessionClient(): NativeSessionClient {
  return {
    settingsDescribe: async () => {
      settingsDocument.describes += 1
      return {
        hasDocument: settingsDocument.hasDocument,
        namespaces: [],
        limits: { maxCredentialRefsPerRead: 64, maxSettingsOperations: 512 },
      }
    },
    settingsMutate: async () => { throw new Error('unused') },
    settingsOpenDocument: () => settingsDocument.open(),
    credentialsDescribe: async () => ({}),
    credentialsSet: async () => {},
    credentialsUnset: async () => {},
    modelsListProviders: async () => [],
    modelsListConfigurableProviders: async () => [],
    modelsDiscover: async () => [],
    settingsEvents: async function* (signal?: AbortSignal) { await untilAbort(signal) },
    modelCatalog: async () => null,
    pluginInventoryList: async () => ({ entries: [] }),
    agentPresetsList: async () => ({ presets: [], directory: '' }),
    agentPresetRead: async () => { throw new Error('unused') },
    agentPresetCopy: async () => { throw new Error('unused') },
    agentPresetDelete: async () => {},
    agentPresetsCanOpenDirectory: async () => false,
    agentPresetOpenDirectory: async () => {},
    modelControls: async () => ({ catalog: null, canSelectModel: false, presets: [] }),
    follow: async function* () { yield { type: 'baseline', items: [] } },
    close: () => {},
  } as unknown as NativeSessionClient
}

const services: NativePlugin = {
  apiVersion: 1,
  name: 'test-native-settings-slot-services',
  targets: ['client'],
  requires: [],
  provides: ['clientNativeSession', 'clientNativeWorkspace', 'clientNativeDirectoryPicker'],
  resolve: () => (context) => {
    const client = sessionClient()
    context.provide('clientNativeSession', client)
    context.provide('clientNativeWorkspace', { close: () => {} } as NativeWorkspaceClient)
    context.provide('clientNativeDirectoryPicker', { close: () => {} } as unknown as NativeDirectoryPickerClient)
    context.own(() => { void client.close() })
  },
}

/** Disposes the models registration, so a suite can retire a page while the panel is open. */
let disposeModels: (() => void) | undefined
/** Re-registers the models page while the panel remains open. */
let registerModels: (() => void) | undefined

/** Registrations that stand in for the feature packages. */
const probes: NativePlugin = {
  apiVersion: 1,
  name: 'test-native-settings-slot-probes',
  targets: ['client'],
  requires: ['clientSlots'],
  provides: [],
  resolve: () => (context) => {
    const slots = context.require('clientSlots')
    context.own(slots.inject('settings.plugins.tab', () => slots.register({
      name: 'settings.plugins.tab',
      id: 'probe',
      order: 0,
      label: () => 'Plugin list',
    }, () => <p>plugins-slot-probe</p>)))
    context.own(slots.inject('settings.section', () => {
      let dispose: (() => void) | undefined
      const register = (): void => {
        dispose?.()
        dispose = slots.register({
          name: 'settings.section',
          id: 'models',
          order: 0,
          label: () => 'Models',
        }, () => <p>models-slot-probe</p>)
        disposeModels = dispose
      }
      registerModels = register
      register()
      return () => {
        dispose?.()
        dispose = undefined
        disposeModels = undefined
        registerModels = undefined
      }
    }))
  },
}

function SettingsHost({ renderSlot }: PropsRenderSlots<'sidebar.settings'>) {
  return renderSlot('sidebar.settings', { wide: false })
}

/** Declare the sidebar seat the application fills, then mount that tree. */
const shell: NativePlugin = {
  apiVersion: 1,
  name: 'test-native-settings-slot-shell',
  targets: ['client'],
  requires: ['clientSlots', 'clientRenderer', 'clientApplication'],
  provides: [],
  resolve: () => (context) => {
    const slots = context.require('clientSlots')
    context.own(slots.register({
      name: 'root',
      children: { 'sidebar.settings': { kind: 'single', scope: 'root' } },
    }, SettingsHost))
    const container = document.createElement('div')
    document.body.append(container)
    context.own(context.require('clientRenderer').mount(container, {
      render: () => slots.renderSlot('root', {}),
    }, context.signal))
  },
}

const started: NativeHost[] = []

afterEach(async () => {
  cleanup()
  document.body.replaceChildren()
  while (started.length > 0) await started.pop()?.stop()
  settingsDocument.hasDocument = false
  settingsDocument.describes = 0
  settingsDocument.open = vi.fn(async () => {})
})

it('shows a registration in the plugins tab and the models section', async () => {
  const scope = new NativeScope()
  const host = new NativeHost(resolveInstallation([
    { plugin: services, scope, config: undefined },
    { plugin: renderer, scope, config: undefined },
    { plugin: locale, scope, config: { locale: 'en' } },
    { plugin: theme, scope, config: undefined },
    { plugin: application, scope, config: { maxLiveTextChars: 1024, maxLiveEvents: 32 } },
    { plugin: sessionPresentation, scope, config: undefined },
    { plugin: probes, scope, config: undefined },
    { plugin: shell, scope, config: undefined },
  ], 'client'))
  await host.start()
  started.push(host)

  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Plugins' }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Plugin list' }))
  expect(await screen.findByText('plugins-slot-probe')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Models' }))
  expect(await screen.findByText('models-slot-probe')).toBeTruthy()
  expect(screen.queryByText('plugins-slot-probe')).toBeNull()
})

it('reports a settings.section registration that reuses a shown page id and keeps one row', async () => {
  const scope = new NativeScope()
  const colliding: NativePlugin = {
    apiVersion: 1,
    name: 'test-native-settings-slot-collision',
    targets: ['client'],
    requires: ['clientSlots'],
    provides: [],
    resolve: () => (context) => {
      const slots = context.require('clientSlots')
      // 'general' is a page this shell renders itself, so nothing at the slot
      // layer rejects the registration; the shell is where it becomes visible.
      context.own(slots.inject('settings.section', () => slots.register({
        name: 'settings.section', id: 'general', order: 0, label: () => 'Hidden general',
      }, () => <p>general-slot-probe</p>)))
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: services, scope, config: undefined },
    { plugin: renderer, scope, config: undefined },
    { plugin: locale, scope, config: { locale: 'en' } },
    { plugin: theme, scope, config: undefined },
    { plugin: application, scope, config: { maxLiveTextChars: 1024, maxLiveEvents: 32 } },
    { plugin: sessionPresentation, scope, config: undefined },
    { plugin: colliding, scope, config: undefined },
    { plugin: shell, scope, config: undefined },
  ], 'client'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await host.start()
    started.push(host)

    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    expect(screen.getAllByRole('button', { name: 'General' })).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"general"'))
  } finally {
    warn.mockRestore()
  }
})

it('falls back from a revoked models page, restores focus, and follows later registration', async () => {
  const scope = new NativeScope()
  const host = new NativeHost(resolveInstallation([
    { plugin: services, scope, config: undefined },
    { plugin: renderer, scope, config: undefined },
    { plugin: locale, scope, config: { locale: 'en' } },
    { plugin: theme, scope, config: undefined },
    { plugin: application, scope, config: { maxLiveTextChars: 1024, maxLiveEvents: 32 } },
    { plugin: sessionPresentation, scope, config: undefined },
    { plugin: probes, scope, config: undefined },
    { plugin: shell, scope, config: undefined },
  ], 'client'))
  await host.start()
  started.push(host)

  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  const modelsButton = await screen.findByRole('button', { name: 'Models' })
  fireEvent.click(modelsButton)
  expect(await screen.findByText('models-slot-probe')).toBeTruthy()
  modelsButton.focus()

  disposeModels?.()
  const general = await screen.findByRole('button', { name: 'General' })
  expect(general.getAttribute('aria-current')).toBe('true')
  expect(screen.queryByRole('button', { name: 'Models' })).toBeNull()
  expect(screen.queryByText('models-slot-probe')).toBeNull()
  expect((await screen.findByText('Model settings are not available in this installation. Showing General settings.'))
    .getAttribute('role')).toBe('status')
  expect(document.activeElement).toBe(general)

  registerModels?.()
  await waitFor(() => {
    expect(screen.queryByText('Model settings are not available in this installation. Showing General settings.')).toBeNull()
  })
  act(() => { requestNativeModelSettings() })
  expect(await screen.findByText('models-slot-probe')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Models' }).getAttribute('aria-current')).toBe('true')

  const closeButton = screen.getByRole('button', { name: 'Close settings' })
  closeButton.focus()
  disposeModels?.()
  expect((await screen.findByText('Model settings are not available in this installation. Showing General settings.'))
    .getAttribute('role')).toBe('status')
  expect(screen.getByRole('button', { name: 'General' }).getAttribute('aria-current')).toBe('true')
  expect(document.activeElement).toBe(closeButton)
})

it('restores focus to General when another registered settings page retires', async () => {
  let disposeExtra: (() => void) | undefined
  const extraProbe: NativePlugin = {
    apiVersion: 1,
    name: 'test-native-settings-slot-extra',
    targets: ['client'],
    requires: ['clientSlots'],
    provides: [],
    resolve: () => (context) => {
      const slots = context.require('clientSlots')
      context.own(slots.inject('settings.section', () => {
        const dispose = slots.register({
          name: 'settings.section',
          id: 'extra',
          order: 1,
          label: () => 'Extra',
        }, () => <p>extra-slot-probe</p>)
        disposeExtra = dispose
        return dispose
      }))
    },
  }
  const scope = new NativeScope()
  const host = new NativeHost(resolveInstallation([
    { plugin: services, scope, config: undefined },
    { plugin: renderer, scope, config: undefined },
    { plugin: locale, scope, config: { locale: 'en' } },
    { plugin: theme, scope, config: undefined },
    { plugin: application, scope, config: { maxLiveTextChars: 1024, maxLiveEvents: 32 } },
    { plugin: sessionPresentation, scope, config: undefined },
    { plugin: extraProbe, scope, config: undefined },
    { plugin: shell, scope, config: undefined },
  ], 'client'))
  try {
    await host.start()
    started.push(host)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    const extraButton = await screen.findByRole('button', { name: 'Extra' })
    fireEvent.click(extraButton)
    expect(await screen.findByText('extra-slot-probe')).toBeTruthy()
    extraButton.focus()
    disposeExtra?.()
    const general = await screen.findByRole('button', { name: 'General' })
    expect(general.getAttribute('aria-current')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Extra' })).toBeNull()
    expect(screen.queryByText('Model settings are not available in this installation. Showing General settings.')).toBeNull()
    expect(document.activeElement).toBe(general)
  } finally {
    disposeExtra = undefined
  }
})

it.each([
  { hasDocument: false, open: 'hidden' },
  { hasDocument: true, open: 'ok' },
  { hasDocument: true, open: 'fail' },
] as const)('opens the settings file only when the Host reports a document ($open)', async ({ hasDocument, open }) => {
  settingsDocument.hasDocument = hasDocument
  settingsDocument.open = open === 'fail'
    ? vi.fn(async () => { throw new Error('native/settings') })
    : vi.fn(async () => {})
  const scope = new NativeScope()
  const host = new NativeHost(resolveInstallation([
    { plugin: services, scope, config: undefined },
    { plugin: renderer, scope, config: undefined },
    { plugin: locale, scope, config: { locale: 'en' } },
    { plugin: theme, scope, config: undefined },
    { plugin: application, scope, config: { maxLiveTextChars: 1024, maxLiveEvents: 32 } },
    { plugin: sessionPresentation, scope, config: undefined },
    { plugin: shell, scope, config: undefined },
  ], 'client'))
  await host.start()
  started.push(host)
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  if (!hasDocument) {
    await screen.findByRole('button', { name: 'General' })
    await waitFor(() => { expect(settingsDocument.describes).toBeGreaterThan(0) })
    expect(screen.queryByRole('button', { name: 'Open settings file' })).toBeNull()
    expect(settingsDocument.open).not.toHaveBeenCalled()
    return
  }
  fireEvent.click(await screen.findByRole('button', { name: 'Open settings file' }))
  await waitFor(() => { expect(settingsDocument.open).toHaveBeenCalledTimes(1) })
  if (open === 'fail') expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not open the settings file.')
  else expect(screen.queryByRole('alert')).toBeNull()
})
