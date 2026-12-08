/** Exact-window discovery and observation using the pinned SDK's responses. */
import { brandString } from '@redspark/rsh-brand'
import { ActionDeliveryMode, ActionEffect, ActionRoute, type AppInfo, type CuaDriver,
  type SnapshotImage, type WindowElement, type WindowInfo } from '@trycua/cua-driver'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openCuaDriver } from '../src/cua-driver.ts'
import { loadLinuxCuaSdk } from '../src/cua-linux-sdk.ts'
import type { DriverElement, DriverSession, DriverWindowGeneration } from '../src/types.ts'

const sdk = vi.hoisted(() => ({
  listApps: vi.fn<CuaDriver['listApps']>(),
  listToolsJson: vi.fn<CuaDriver['listToolsJson']>(),
  listWindows: vi.fn<CuaDriver['listWindows']>(),
  getWindowState: vi.fn<CuaDriver['getWindowState']>(),
  click: vi.fn<CuaDriver['click']>(),
  callTool: vi.fn<CuaDriver['callTool']>(),
  endSession: vi.fn<CuaDriver['endSession']>(),
  shutdown: vi.fn<CuaDriver['shutdown']>(),
  uniffiDestroy: vi.fn<CuaDriver['uniffiDestroy']>(),
  instanceOf: vi.fn(() => true),
}))

vi.mock('@trycua/cua-driver', () => ({
  CuaDriver: { createConfigured: () => sdk, instanceOf: sdk.instanceOf },
  SessionPermissionMode: { Standard: 'standard' },
  ActionEffect: { Confirmed: 0, Unverifiable: 2, Refused: 4 },
  ActionRoute: { Accessibility: 0, SyntheticEvents: 1 },
  ActionDeliveryMode: { Background: 0, Foreground: 1 },
  InputDeliveryMode: { Background: 0 },
  ClickButton: { Left: 0 },
  ActionTarget: { Window: class Window { constructor(readonly inner: { pid: number; windowId: bigint }) {} } },
  ClickPosition: { Element: class Element { constructor(readonly inner: { elementToken: string }) {} } },
}))

vi.mock('../src/cua-linux-sdk.ts', () => ({
  loadLinuxCuaSdk: vi.fn(() => import('@trycua/cua-driver')),
}))

const browser: AppInfo = { pid: 10, name: 'chrome', bundleId: 'com.google.Chrome', running: true, active: true }
const helper: AppInfo = { ...browser, pid: 11, active: false }
const target = { pid: 20, id: 21n, app: 'Fixture', title: 'Fixture window' }
const signal = new AbortController().signal
const session = brandString<DriverSession>('fixture-session')
const token = brandString<DriverElement>('fixture:1')

function windowFor(pid: number, overrides: Partial<WindowInfo> = {}): WindowInfo {
  return {
    pid, windowId: 18n, title: 'Fixture — Google Chrome', appName: 'chrome', isOnScreen: true,
    bounds: { x: 0, y: 0, width: 640, height: 480 }, ...overrides,
  }
}

beforeEach(() => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
  vi.stubEnv('WAYLAND_DISPLAY', undefined)
  sdk.listApps.mockReset()
  sdk.listToolsJson.mockReset().mockResolvedValue(JSON.stringify({ tools: [{ name: 'rsh_x11_act' }, { name: 'rsh_x11_pin' }] }))
  vi.mocked(loadLinuxCuaSdk).mockClear()
  sdk.listWindows.mockReset()
  sdk.getWindowState.mockReset()
  sdk.click.mockReset()
  sdk.callTool.mockReset()
  sdk.endSession.mockReset()
  sdk.shutdown.mockReset()
  sdk.uniffiDestroy.mockReset()
  sdk.instanceOf.mockReset().mockReturnValue(true)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('lists windows once and selects the only eligible owner among exact-name helpers', async () => {
  sdk.listApps.mockResolvedValue({ apps: [helper, browser, { ...helper, pid: 12 }, { ...browser, pid: 13, name: 'Chrome' }] })
  sdk.listWindows.mockResolvedValue({ windows: [
    windowFor(helper.pid, { minimized: true }),
    windowFor(12, { bounds: { x: 0, y: 0, width: 0, height: 0 } }),
    windowFor(13),
    windowFor(browser.pid),
    windowFor(browser.pid, { windowId: 19n }),
  ] })
  const driver = await openCuaDriver()
  const signal = new AbortController().signal
  const refs = await driver.discover('chrome', signal)
  expect(refs).toEqual([18n, 19n].map(id => ({
    pid: browser.pid, id, title: 'Fixture — Google Chrome', app: 'chrome', applicationIdentity: browser.bundleId,
  })))
  expect(sdk.listWindows).toHaveBeenCalledExactlyOnceWith({ onScreenOnly: true }, { signal })
  await expect(driver.current(refs[0]!, signal)).resolves.toBe(true)
  expect(sdk.listWindows).toHaveBeenCalledTimes(2)
})

it('refuses multiple eligible PIDs and never rebinds the original window to a different PID', async () => {
  sdk.listApps.mockResolvedValue({ apps: [browser] })
  sdk.listWindows.mockResolvedValue({ windows: [windowFor(browser.pid)] })
  const driver = await openCuaDriver()
  const signal = new AbortController().signal
  const [ref] = await driver.discover('chrome', signal)
  if (ref === undefined) throw new Error('missing fixture window')
  expect(sdk.listWindows).toHaveBeenCalledExactlyOnceWith({ onScreenOnly: true, pid: browser.pid }, { signal })

  sdk.listApps.mockResolvedValue({ apps: [browser, helper] })
  sdk.listWindows.mockResolvedValue({ windows: [windowFor(browser.pid), windowFor(helper.pid)] })
  await expect(driver.discover('chrome', signal)).resolves.toEqual([])
  await expect(driver.current(ref, signal)).resolves.toBe(false)

  sdk.listWindows.mockResolvedValue({ windows: [windowFor(helper.pid)] })
  await expect(driver.current(ref, signal)).resolves.toBe(false)
})

it('checks the application identity, window ID and title for the original PID', async () => {
  sdk.listApps.mockResolvedValue({ apps: [helper, browser] })
  sdk.listWindows.mockResolvedValue({ windows: [windowFor(browser.pid)] })
  const driver = await openCuaDriver()
  const signal = new AbortController().signal
  const [ref] = await driver.discover('chrome', signal)
  if (ref === undefined) throw new Error('missing fixture window')

  sdk.listApps.mockResolvedValueOnce({ apps: [helper, { ...browser, bundleId: 'com.other.Chrome' }] })
  await expect(driver.current(ref, signal)).resolves.toBe(false)
  sdk.listWindows.mockResolvedValueOnce({ windows: [windowFor(browser.pid, { windowId: 19n })] })
  await expect(driver.current(ref, signal)).resolves.toBe(false)
  sdk.listWindows.mockResolvedValueOnce({ windows: [windowFor(browser.pid, { title: 'Different title' })] })
  await expect(driver.current(ref, signal)).resolves.toBe(false)
})

it('observes depth-16 controls within the 64-element SDK budget', async () => {
  const pid = 20
  const id = 21n
  const title = 'Fixture — GitHub Desktop'
  const controls: WindowElement[] = [
    { elementIndex: 56n, role: 'tab', label: 'History', depth: 15, elementToken: 'fixture:56' },
    { elementIndex: 57n, role: 'button', label: 'Commit', depth: 16, elementToken: 'fixture:57' },
  ]
  sdk.getWindowState.mockImplementation(async request => ({
    pid, windowId: id, windowTitle: title, images: [],
    elements: controls.filter(control => control.depth <= (request.maxDepth ?? Infinity)).slice(0, request.maxElements),
  }))
  const driver = await openCuaDriver()
  const session = brandString<DriverSession>('fixture-session')
  const signal = new AbortController().signal
  const observed = await driver.observe({ pid, id, app: 'GitHub Desktop', title }, session, 0, signal)
  expect(observed?.elements.map(element => element.label)).toEqual(['History', 'Commit'])
  expect(sdk.getWindowState).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    pid, windowId: id, session, maxDepth: 16, maxElements: 64,
  }), { signal })
})

it('excludes the harness and resolves the launch identity for an unbundled application', async () => {
  const { bundleId: _bundleId, ...unbundled } = browser
  sdk.listApps.mockResolvedValueOnce({ apps: [browser, { ...browser, name: 'RSH' }, { ...browser, name: 'RSH', pid: process.pid }] })
  const driver = await openCuaDriver()
  await expect(driver.discover('RSH', signal)).resolves.toEqual([])
  expect(sdk.listWindows).not.toHaveBeenCalled()

  sdk.listApps.mockResolvedValue({ apps: [{ ...unbundled, launchPath: '/fixture/chrome' }] })
  sdk.listWindows.mockResolvedValue({ windows: [windowFor(browser.pid)] })
  await expect(driver.discover('chrome', signal)).resolves.toMatchObject([{ applicationIdentity: '/fixture/chrome' }])
  sdk.listApps.mockResolvedValue({ apps: [unbundled] })
  const [window] = await driver.discover('chrome', signal)
  expect(window).toBeDefined()
  expect(window).not.toHaveProperty('applicationIdentity')
})

it('returns accessibility for the exact window and drops sensitive or disabled action data', async () => {
  const state = { pid: target.pid, windowId: target.id, windowTitle: target.title, images: [] }
  sdk.getWindowState.mockResolvedValueOnce({ ...state, windowTitle: 'Another window' })
  const driver = await openCuaDriver()
  await expect(driver.observe(target, session, 0, signal)).resolves.toBeUndefined()
  sdk.getWindowState.mockResolvedValueOnce(state)
  await expect(driver.observe(target, session, 0, signal)).resolves.toEqual({ elements: [], partial: true })

  sdk.getWindowState.mockResolvedValueOnce({ ...state, elements: [
    { elementIndex: 1n, role: 'text', depth: 2, label: 'Secret', value: 'sensitive', elementToken: 'hidden', isPassword: true },
    { elementIndex: 2n, role: 'secure text', depth: 2, label: 'Also secret', value: 'sensitive', elementToken: 'hidden' },
    { elementIndex: 3n, role: 'button', depth: 2, label: 'Disabled', enabled: false, elementToken: 'disabled' },
    { elementIndex: 4n, role: 'text', depth: 2, value: 'Allowed', enabled: true, elementToken: 'visible' },
  ] })
  await expect(driver.observe(target, session, 0, signal)).resolves.toEqual({ partial: false, elements: [
    { role: 'text', depth: 2 }, { role: 'secure text', depth: 2 },
    { role: 'button', depth: 2, label: 'Disabled', enabled: false },
    { role: 'text', depth: 2, value: 'Allowed', enabled: true, token: 'visible' },
  ] })
})

it('returns only a bounded PNG from a proven window frame', async () => {
  const driver = await openCuaDriver()
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const image: SnapshotImage = { mimeType: 'image/png', dataBase64: png.toString('base64') }
  const state = { pid: target.pid, windowId: target.id, elements: [], images: [image] }
  sdk.getWindowState.mockResolvedValueOnce({ ...state, screenshotFrameValid: true })
  await expect(driver.observe(target, session, png.length, signal)).resolves.toMatchObject({ screenshot: png })
  const rejected = [
    { frames: [image], limit: 0 },
    { frames: [image], limit: 3 },
    { frames: [image], limit: 7 },
    { frames: [{ ...image, dataBase64: 'AAAA' }], limit: 16 },
    { frames: [{ ...image, mimeType: 'image/jpeg' }], limit: 16 },
    { frames: [image], limit: 16, screenshotFrameValid: false },
  ]
  for (const { frames, limit, screenshotFrameValid } of rejected) {
    sdk.getWindowState.mockResolvedValueOnce({ ...state, images: frames,
      ...(screenshotFrameValid === undefined ? {} : { screenshotFrameValid }) })
    await expect(driver.observe(target, session, limit, signal)).resolves.toEqual({ partial: false, elements: [] })
  }
})

it('does not request or admit an unmarked Windows screenshot', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  const driver = await openCuaDriver()
  sdk.getWindowState.mockResolvedValueOnce({
    pid: target.pid, windowId: target.id, elements: [{ elementIndex: 1n, role: 'button', depth: 1, label: 'Open' }],
    images: [{ mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' }], screenshotFrameValid: true,
  })
  await expect(driver.observe(target, session, 64, signal)).resolves.toEqual({
    elements: [{ role: 'button', depth: 1, label: 'Open' }], partial: false,
  })
  expect(sdk.getWindowState).toHaveBeenCalledOnce()
  expect(sdk.getWindowState.mock.calls[0]?.[0].includeScreenshot).toBe(false)
})

const linuxBounds = { x: 10, y: 20, width: 640, height: 480 }
const linuxFrame = { x: 10, y: 20, w: 640, h: 480 }
const linuxImage = { mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' }
const linuxMetadata = {
  pid: target.pid, window_id: Number(target.id), window_title: target.title, window_bounds: linuxBounds,
  window_scope_proven: true, coordinate_frame: 'window', screenshot_mime_type: 'image/png', screenshot_frame_valid: true, elements_complete: true,
}
const pinnedTarget = { ...target, generation: brandString<DriverWindowGeneration>('fixture-generation') }
const linuxWindow = windowFor(target.pid, { windowId: target.id, title: target.title, bounds: linuxBounds })

function linuxResult(snapshotId: string, rows: readonly object[], fields: object = {}) {
  return {
    isError: false, degraded: false, rawJson: '', text: '', images: [linuxImage],
    structuredJson: JSON.stringify({ ...linuxMetadata, snapshot_id: snapshotId, elements: rows, ...fields }),
  }
}

function linuxRows(snapshot: string, rootId = 0, buttonId = 1) {
  return [
    { element_index: rootId, depth: 0, role: 'frame', label: target.title, frame: linuxFrame },
    {
      element_index: buttonId, depth: 16, role: 'button', label: 'Commit', frame: { x: 30, y: 40, w: 20, h: 10 },
      element_token: `${snapshot}:${buttonId}`, parent_index: rootId,
    },
  ]
}

async function openLinux() {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }))
  vi.stubEnv('DISPLAY', ':fixture')
  sdk.listWindows.mockResolvedValue({ windows: [linuxWindow] })
  return openCuaDriver()
}

it('pins the X11 discovery result before using its exact generation in a desktop read', async () => {
  const driver = await openLinux()
  await expect(driver.observe(target, session, 0, signal)).resolves.toBeUndefined()
  await expect(driver.act(target, session, brandString<DriverElement>('s00000001:0'), { kind: 'click' }, signal))
    .resolves.toBe('refused')
  expect(sdk.callTool).not.toHaveBeenCalled()

  sdk.callTool.mockResolvedValueOnce({
    ...linuxResult('fixture-snapshot', []), structuredJson: JSON.stringify({ rsh_window_generation: pinnedTarget.generation }),
  })
  await expect(driver.pin(target, signal)).resolves.toEqual(pinnedTarget)
  expect(sdk.callTool).toHaveBeenCalledExactlyOnceWith('rsh_x11_pin', JSON.stringify({
    pid: target.pid, window_id: Number(target.id),
  }), { signal })

  sdk.callTool.mockResolvedValueOnce({ ...linuxResult('fixture-snapshot', []), isError: true })
  await expect(driver.pin(target, signal)).resolves.toBeUndefined()
})

it('requires window-frame validation and withholds a marked X11 root crop even when frame-valid', async () => {
  const driver = await openLinux()
  const rows = linuxRows('s00000001')
  sdk.callTool.mockResolvedValueOnce(linuxResult('s00000001', rows))
  const verified = await driver.observe(pinnedTarget, session, 64, signal)
  expect(verified?.screenshot).toEqual(Buffer.from(linuxImage.dataBase64, 'base64'))
  expect(sdk.callTool).toHaveBeenCalledExactlyOnceWith('get_window_state', JSON.stringify({
    pid: target.pid, window_id: Number(target.id), window_generation: pinnedTarget.generation, session, tree_format: 'elements', include_accessibility_tree: true,
    include_screenshot: true, max_elements: 64, max_depth: 16, max_image_dimension: 1280,
  }), { signal })
  for (const fields of [{ screenshot_composited: true }, { screenshot_frame_valid: undefined }, { coordinate_frame: 'desktop' }]) {
    sdk.callTool.mockResolvedValueOnce(linuxResult('s00000001', rows, fields))
    const observed = await driver.observe(pinnedTarget, session, 64, signal)
    expect(observed).toMatchObject({ partial: false, elements: [expect.any(Object), expect.objectContaining({ label: 'Commit' })] })
    expect(observed).not.toHaveProperty('screenshot')
  }
  sdk.callTool.mockResolvedValueOnce(linuxResult('s00000001', rows, { window_title: 'Sibling' }))
  await expect(driver.observe(pinnedTarget, session, 64, signal)).resolves.toBeUndefined()
})

it('retains GTK controls without an indexed root only when the private SDK proves their window', async () => {
  const driver = await openLinux()
  const control = {
    element_index: 0, depth: 1, role: 'button', label: 'Commit', element_token: 's00000001:0',
  }
  const observations = [{ role: 'frame', depth: 0, label: target.title }]
  sdk.callTool.mockResolvedValueOnce(linuxResult('s00000001', [control, {
    ...control, element_index: 1, label: 'Password', role: 'password text', value: 'private', element_token: 's00000001:1',
  }], { observations }))
  await expect(driver.observe(pinnedTarget, session, 0, signal)).resolves.toEqual({ partial: false, elements: [
    { role: 'button', depth: 1, label: 'Commit', token: control.element_token }, { role: 'password text', depth: 1 },
  ] })

  sdk.callTool.mockResolvedValueOnce(linuxResult('s00000001', [control], { window_scope_proven: false, observations }))
  await expect(driver.observe(pinnedTarget, session, 64, signal)).resolves.toEqual({
    partial: true, elements: [], screenshot: Buffer.from(linuxImage.dataBase64, 'base64'),
  })
  sdk.callTool.mockResolvedValueOnce(linuxResult('s00000001', [control], { window_scope_proven: undefined }))
  await expect(driver.observe(pinnedTarget, session, 64, signal)).resolves.toBeUndefined()
})

it('dispatches only the original Linux snapshot token through the exact native action', async () => {
  const driver = await openLinux()
  const original = brandString<DriverElement>('s00000001:7')
  sdk.callTool.mockResolvedValueOnce({
    ...linuxResult('s00000001', []), structuredJson: JSON.stringify({ rsh_status: 'unverifiable' }),
  })
  await expect(driver.act(pinnedTarget, session, original, { kind: 'type_text', text: '前后' }, signal)).resolves.toBe('unverifiable')
  expect(sdk.callTool).toHaveBeenCalledExactlyOnceWith('rsh_x11_act', JSON.stringify({
    pid: target.pid, window_id: Number(target.id), window_generation: pinnedTarget.generation, session, element_token: original, action: 'type_text', text: '前后',
  }), { signal })

  sdk.callTool.mockResolvedValueOnce({
    ...linuxResult('s00000001', []), isError: true, structuredJson: JSON.stringify({ rsh_status: 'refused' }),
  })
  await expect(driver.act(pinnedTarget, session, original, { kind: 'click' }, signal)).resolves.toBe('refused')
  await expect(driver.act(pinnedTarget, session, token, { kind: 'click' }, signal)).resolves.toBe('refused')
  await expect(driver.act(pinnedTarget, session, original, { kind: 'click' }, AbortSignal.abort())).resolves.toBe('refused')
  expect(sdk.click).not.toHaveBeenCalled()
  expect(sdk.callTool).toHaveBeenCalledTimes(2)
})

it('withholds Linux authority if the bundled runtime is missing or lacks the exact operation', async () => {
  vi.mocked(loadLinuxCuaSdk).mockRejectedValueOnce(new Error('absent private SDK'))
  await expect(openLinux()).rejects.toThrow('absent private SDK')
  expect(sdk.listToolsJson).not.toHaveBeenCalled()

  sdk.listToolsJson.mockResolvedValueOnce(JSON.stringify({ tools: [{ name: 'click' }] }))
  await expect(openLinux()).rejects.toThrow('lacks exact-window input')
  expect(sdk.uniffiDestroy).toHaveBeenCalledOnce()
})

it('sends exact-window background actions and projects the SDK evidence', async () => {
  const driver = await openCuaDriver()
  sdk.click.mockResolvedValueOnce({ effect: ActionEffect.Confirmed, route: ActionRoute.Accessibility })
  await expect(driver.act(target, session, token, { kind: 'click' }, signal)).resolves.toBe('confirmed')
  expect(sdk.click.mock.calls[0]).toMatchObject([{
    target: { inner: { pid: target.pid, windowId: target.id } }, position: { inner: { elementToken: token } },
    deliveryMode: 0, button: 0, count: 1, session,
  }, { signal }])
  sdk.click.mockResolvedValueOnce({ effect: ActionEffect.Refused, route: ActionRoute.Accessibility })
  await expect(driver.act(target, session, token, { kind: 'click' }, signal)).resolves.toBe('refused')

  const action = { kind: 'type_text', text: 'hello' } as const
  const result = { text: '', images: [], isError: false, degraded: false, rawJson: '' }
  sdk.callTool.mockResolvedValueOnce({ ...result, action: {
    effect: ActionEffect.Confirmed, route: ActionRoute.SyntheticEvents, delivery: { mode: ActionDeliveryMode.Background },
  } })
  await expect(driver.act(target, session, token, action, signal)).resolves.toBe('confirmed')
  expect(sdk.callTool).toHaveBeenCalledExactlyOnceWith('type_text', JSON.stringify({
    target: { kind: 'window', pid: target.pid, window_id: 21 },
    element_token: token, text: 'hello', delivery_mode: 'background', session,
  }), { signal })
  sdk.callTool.mockResolvedValueOnce(result)
  await expect(driver.act(target, session, token, action, signal)).resolves.toBe('unverifiable')
  await expect(driver.act({ ...target, id: 2n ** 53n }, session, token, action, signal)).resolves.toBe('refused')
  expect(sdk.callTool).toHaveBeenCalledTimes(2)
})

it('ends the SDK lease and frees the embedded handle after shutdown', async () => {
  const driver = await openCuaDriver()
  sdk.endSession.mockResolvedValue({ session, active: false })
  await driver.end(session)
  expect(sdk.endSession.mock.calls[0]?.[0]).toEqual({ session })
  const shutdown = Promise.withResolvers<undefined>()
  sdk.shutdown.mockReturnValueOnce(shutdown.promise)
  const closed = driver.close()
  expect(sdk.uniffiDestroy).not.toHaveBeenCalled()
  shutdown.reject(new Error('fixture shutdown failure'))
  await expect(closed).rejects.toThrow('fixture shutdown failure')
  expect(sdk.uniffiDestroy).toHaveBeenCalledOnce()

  sdk.instanceOf.mockReturnValueOnce(false)
  await expect(openCuaDriver()).rejects.toThrow('requires the embedded CUA runtime')
  expect(sdk.shutdown).toHaveBeenCalledTimes(2)
})

it('refuses native Wayland and permits the XWayland backend', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }))
  try {
    vi.stubEnv('WAYLAND_DISPLAY', 'fixture-wayland')
    vi.stubEnv('DISPLAY', undefined)
    vi.stubEnv('CUA_DRIVER_RS_ENABLE_WAYLAND', '1')
    await expect(openCuaDriver()).rejects.toThrow('requires an X11 or XWayland display')
    expect(process.env.CUA_DRIVER_RS_ENABLE_WAYLAND).toBe('1')
    vi.stubEnv('DISPLAY', ':fixture')
    await expect(openCuaDriver()).resolves.toBeDefined()
    expect(process.env.CUA_DRIVER_RS_ENABLE_WAYLAND).toBe('0')
  } finally { vi.unstubAllGlobals() }
})
