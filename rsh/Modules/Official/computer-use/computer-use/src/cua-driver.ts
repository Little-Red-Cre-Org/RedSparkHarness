/** Pinned CUA SDK adapter for local window and accessibility operations. */
import { ComputerUseUnavailable } from './errors.ts'
import { loadLinuxCuaSdk } from './cua-linux-sdk.ts'
import { brandString } from '@redspark/rsh-brand'
import type { ActionResult, AppInfo, CuaDriver, SnapshotImage, WindowElement, WindowInfo } from '@trycua/cua-driver'
import type { ActionStatus, ComputerUseDriver, DriverAction, DriverElement, DriverObservation, DriverSession, DriverWindow,
  DriverWindowGeneration } from './types.ts'

type CuaSdk = typeof import('@trycua/cua-driver')

const SELF_NAME = /^(?:redspark(?: harness)?|rsh|dsh)(?:[ ._-]|$)/iu
const blockedPids = new Set([process.pid, process.ppid])
const MAX_ELEMENTS = 64
const MAX_DEPTH = 16
const MAX_IMAGE_DIMENSION = 1280

function eligible(window: WindowInfo): boolean {
  return window.windowId > 0n && window.isOnScreen
    && window.bounds.width > 0 && window.bounds.height > 0
    && window.minimized !== true && window.kind === undefined && window.title.trim().length > 0
    && !SELF_NAME.test(window.appName)
}

function png(image: SnapshotImage | undefined, limit: number): Uint8Array | undefined {
  if (image?.mimeType !== 'image/png' || limit === 0 || image.dataBase64.length > Math.ceil(limit / 3) * 4) return undefined
  const bytes = Buffer.from(image.dataBase64, 'base64')
  return bytes.byteLength > limit || bytes.byteLength < 8 ? undefined : bytes
}

function status(sdk: CuaSdk, result: ActionResult | undefined): ActionStatus {
  if (result?.effect === sdk.ActionEffect.Refused) return 'refused'
  return result?.effect === sdk.ActionEffect.Confirmed
    && (result.route === sdk.ActionRoute.Accessibility || result.delivery?.mode === sdk.ActionDeliveryMode.Background)
    ? 'confirmed' : 'unverifiable'
}

function project(
  element: Pick<WindowElement, 'role' | 'depth' | 'label' | 'value' | 'enabled' | 'elementToken' | 'isPassword'>,
): DriverObservation['elements'][number] {
  const secret = element.isPassword === true || /password|secure.?text/iu.test(element.role)
  return {
    role: element.role, depth: element.depth,
    ...(element.label === undefined || secret ? {} : { label: element.label }),
    ...(element.value === undefined || secret ? {} : { value: element.value }),
    ...(element.enabled === undefined ? {} : { enabled: element.enabled }),
    ...(element.elementToken === undefined || secret || element.enabled === false
      ? {} : { token: brandString<DriverElement>(element.elementToken) }),
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function index(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function structured(json: string): Record<string, unknown> | undefined {
  let value: unknown
  try { value = JSON.parse(json) }
  catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
  return record(value)
}

function linuxElements(state: Record<string, unknown>): DriverObservation['elements'] {
  if (state.window_scope_proven !== true || state.degraded === true || !Array.isArray(state.elements)) return []
  const rows: readonly unknown[] = state.elements.slice(0, MAX_ELEMENTS)
  const elements: DriverObservation['elements'][number][] = []
  for (const raw of rows) {
    const row = record(raw)
    if (row === undefined || !index(row.depth) || typeof row.role !== 'string') continue
    const token = typeof state.snapshot_id === 'string' && /^s[0-9a-f]{8}$/u.test(state.snapshot_id)
      && index(row.element_index) && row.element_token === `${state.snapshot_id}:${row.element_index}`
      ? row.element_token : undefined
    elements.push(project({
      role: row.role, depth: row.depth,
      ...(typeof row.label === 'string' ? { label: row.label } : {}),
      ...(typeof row.value === 'string' ? { value: row.value } : {}),
      ...(typeof row.enabled === 'boolean' ? { enabled: row.enabled } : {}),
      ...(token === undefined ? {} : { elementToken: token }),
      isPassword: row.is_password === true,
    }))
  }
  return elements
}

async function observeLinux(
  driver: CuaDriver, window: DriverWindow, session: DriverSession, imageByteLimit: number, signal: AbortSignal,
): Promise<DriverObservation | undefined> {
  if (window.id > 0xffff_ffffn || window.generation === undefined) return undefined
  const result = await driver.callTool('get_window_state', JSON.stringify({
    pid: window.pid, window_id: Number(window.id), window_generation: window.generation, session,
    tree_format: 'elements', include_accessibility_tree: true,
    include_screenshot: imageByteLimit > 0, max_elements: MAX_ELEMENTS, max_depth: MAX_DEPTH, max_image_dimension: MAX_IMAGE_DIMENSION,
  }), { signal })
  if (result.isError || result.structuredJson === undefined) return undefined
  const state = structured(result.structuredJson)
  if (state?.pid !== window.pid || state.window_id !== Number(window.id) || state.window_title !== window.title
    || typeof state.window_scope_proven !== 'boolean') return undefined
  // The pinned X11 backend emits the composite flag only when choosing a
  // root-region capture. The typed SDK leaves this flag out.
  const screenshot = state.screenshot_frame_valid === true && state.coordinate_frame === 'window'
    && state.screenshot_mime_type === 'image/png' && (state.screenshot_composited === undefined || state.screenshot_composited === false)
    && result.images.length === 1 ? png(result.images[0], imageByteLimit) : undefined
  const elements = result.degraded ? [] : linuxElements(state)
  return {
    elements,
    partial: !state.window_scope_proven || elements.length === 0 || state.elements_complete !== true
      || state.truncated === true || (Array.isArray(state.elements) && elements.length < state.elements.length),
    ...(screenshot === undefined ? {} : { screenshot }),
  }
}

async function actLinux(
  driver: CuaDriver, window: DriverWindow, session: DriverSession, token: DriverElement, action: DriverAction, signal: AbortSignal,
): Promise<ActionStatus> {
  if (window.id > 0xffff_ffffn || window.generation === undefined || !/^s[0-9a-f]{8}:[0-9]+$/u.test(token)) return 'refused'
  const result = await driver.callTool('rsh_x11_act', JSON.stringify({
    pid: window.pid, window_id: Number(window.id), window_generation: window.generation,
    session, element_token: token, action: action.kind,
    ...(action.kind === 'type_text' ? { text: action.text } : {}),
  }), { signal })
  const reported = result.structuredJson === undefined ? undefined : structured(result.structuredJson)?.rsh_status
  return reported === 'refused' ? 'refused' : 'unverifiable'
}

function adapter(sdk: CuaSdk, driver: CuaDriver, linux: boolean): ComputerUseDriver {
  const apps = async (name: string, signal: AbortSignal) => (await driver.listApps({}, { signal })).apps.filter(app =>
    app.running && app.name === name && app.pid > 0 && !blockedPids.has(app.pid)
    && !SELF_NAME.test(app.name) && !/(?:^|[.])redspark/i.test(app.bundleId ?? ''))
  const windowOwner = async (name: string, signal: AbortSignal) => {
    const matches = await apps(name, signal)
    if (matches.length === 0) return undefined
    const pid = matches.length === 1 ? matches[0]?.pid : undefined
    const { windows } = await driver.listWindows({ onScreenOnly: true, ...pid === undefined ? {} : { pid } }, { signal })
    const candidates = new Map(matches.map(app => [app.pid, app]))
    const eligibleWindows: WindowInfo[] = []
    let owner: AppInfo | undefined
    for (const window of windows) {
      const app = window.pid === undefined ? undefined : candidates.get(window.pid)
      if (app === undefined || !eligible(window)) continue
      if (owner !== undefined && owner.pid !== app.pid) return undefined
      owner = app
      eligibleWindows.push(window)
    }
    return owner === undefined ? undefined : { app: owner, windows: eligibleWindows }
  }
  return {
    async discover(name, signal) {
      const target = await windowOwner(name, signal)
      if (target === undefined) return []
      const { pid, bundleId, launchPath } = target.app
      const applicationIdentity = bundleId ?? launchPath
      return target.windows.map(window => ({
        pid, id: window.windowId, app: name, title: window.title,
        ...(applicationIdentity === undefined ? {} : { applicationIdentity }),
      }))
    },
    async pin(window, signal) {
      if (!linux) return window
      if (window.id > 0xffff_ffffn) return undefined
      const result = await driver.callTool('rsh_x11_pin', JSON.stringify({
        pid: window.pid, window_id: Number(window.id),
      }), { signal })
      if (result.isError || result.structuredJson === undefined) return undefined
      const value = structured(result.structuredJson)?.rsh_window_generation
      return typeof value === 'string' && value.length > 0 && value.length <= 64
        ? { ...window, generation: brandString<DriverWindowGeneration>(value) } : undefined
    },
    async current(window, signal) {
      const target = await windowOwner(window.app, signal)
      return target !== undefined && target.app.pid === window.pid
        && (target.app.bundleId ?? target.app.launchPath) === window.applicationIdentity
        && target.windows.some(row => row.windowId === window.id && row.title === window.title)
    },
    async observe(window, session, imageByteLimit, signal) {
      if (linux) return observeLinux(driver, window, session, imageByteLimit, signal)
      // The Windows SDK can return an unmarked desktop-region BitBlt fallback.
      const includeScreenshot = process.platform === 'darwin' && imageByteLimit > 0
      const state = await driver.getWindowState({
        pid: window.pid, windowId: window.id, session, treeFormat: 'elements', includeAccessibilityTree: true,
        includeScreenshot, maxElements: MAX_ELEMENTS, maxDepth: MAX_DEPTH, maxImageDimension: MAX_IMAGE_DIMENSION,
      }, { signal })
      if (state.pid !== window.pid || state.windowId !== window.id
        || (state.windowTitle !== undefined && state.windowTitle !== window.title)) return undefined
      const screenshot = includeScreenshot && state.screenshotFrameValid === true && state.images.length === 1
        ? png(state.images[0], imageByteLimit) : undefined
      return {
        elements: (state.elements ?? []).slice(0, MAX_ELEMENTS).map(project),
        partial: state.elements === undefined || state.degraded === true || state.truncated === true
          || state.elementsComplete === false || state.elements.length > MAX_ELEMENTS,
        ...(screenshot === undefined ? {} : { screenshot }),
      }
    },
    async act(window, session, token, action, signal) {
      if (signal.aborted) return 'refused'
      if (linux) return actLinux(driver, window, session, token, action, signal)
      if (action.kind === 'click') {
        const result = await driver.click({
          target: new sdk.ActionTarget.Window({ pid: window.pid, windowId: window.id }),
          position: new sdk.ClickPosition.Element({ elementToken: token }),
          deliveryMode: sdk.InputDeliveryMode.Background, button: sdk.ClickButton.Left, count: 1, session,
        }, { signal })
        return status(sdk, result)
      }
      // The typed SDK method omits element targeting and delivery mode. The pinned wire operation requires both here.
      if (window.id > BigInt(Number.MAX_SAFE_INTEGER)) return 'refused'
      const result = await driver.callTool('type_text', JSON.stringify({
        target: { kind: 'window', pid: window.pid, window_id: Number(window.id) },
        element_token: token, text: action.text, delivery_mode: 'background', session,
      }), { signal })
      return status(sdk, result.action)
    },
    async end(session) {
      await driver.endSession({ session }, { signal: AbortSignal.timeout(5_000) })
    },
    async close() {
      try { await driver.shutdown() } finally { driver.uniffiDestroy() }
    },
  }
}

/** Load the bundled SDK without a daemon or browser authority. @returns the local OS adapter. */
export async function openCuaDriver(): Promise<ComputerUseDriver> {
  const linux = process.platform === 'linux'
  if (linux) {
    if (!process.env.DISPLAY) {
      throw new ComputerUseUnavailable('Computer Use on Linux requires an X11 or XWayland display. Native Wayland windows are unavailable.')
    }
    // CUA can report a process-wide AT-SPI tree for an exact native Wayland window.
    process.env.CUA_DRIVER_RS_ENABLE_WAYLAND = '0'
  }
  const sdk = linux ? await loadLinuxCuaSdk() : await import('@trycua/cua-driver')
  const mode = sdk.SessionPermissionMode.Standard
  const driver = sdk.CuaDriver.createConfigured({
    claudeCodeCompatibility: false,
    authorization: {
      allowedModes: [mode], compatibilityMode: mode, unrestrictedAcknowledged: false,
      maxSessionTtlSeconds: 600n, maxIdleTtlSeconds: 120n,
    },
  })
  if (!sdk.CuaDriver.instanceOf(driver)) {
    await driver.shutdown()
    throw new Error('Computer Use requires the embedded CUA runtime')
  }
  if (linux) {
    try {
      const inventory = structured(await driver.listToolsJson({ signal: AbortSignal.timeout(5_000) }))
      const tools: readonly unknown[] = Array.isArray(inventory?.tools) ? inventory.tools : []
      if (!['rsh_x11_act', 'rsh_x11_pin'].every(name => tools.some(tool => record(tool)?.name === name))) {
        throw new ComputerUseUnavailable('The installed Linux Computer Use SDK lacks exact-window input.')
      }
    } catch (error: unknown) {
      try { await driver.shutdown() } finally { driver.uniffiDestroy() }
      throw error
    }
  }
  return adapter(sdk, driver, linux)
}
