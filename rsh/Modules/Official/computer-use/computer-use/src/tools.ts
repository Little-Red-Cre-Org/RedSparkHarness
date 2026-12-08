/** Model-facing schemas and Session-owned window references. */
import { ComputerUseUnavailable } from './errors.ts'
import { randomUUID } from 'node:crypto'
import type { AttachmentOperations, ImageAttachmentRef } from '@redspark/rsh-attachment/native'
import { brandString } from '@redspark/rsh-brand'
import type { NativeModel } from '@redspark/rsh-native-model-execution'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import type { NativeValueToolContribution, NativeToolExecution } from '@redspark/rsh-native-tools'
import type { ActionStatus, ComputerUseDriver, DriverAction, DriverElement, DriverSession, DriverWindow, ElementRef, WindowRef } from './types.ts'

const REFERENCE_TTL_MS = 120_000
const MAX_WINDOWS = 12
const MAX_OBSERVATION_ROWS = 48

const REF = { type: 'string' } as const

/** Model schema for finding one running application's windows. */
export const discoverSchema = {
  name: 'computer_use_discover',
  description: 'Ask the user to allow listing visible windows of one running desktop app by exact app name. Use a returned window reference with computer_use_observe.',
  parameters: { type: 'object', properties: {
    app: { type: 'string', description: 'Exact name of the running app.' },
  }, required: ['app'], additionalProperties: false },
} as const satisfies NativeValueToolContribution['schema']

/** Model schema for an observation of one previously discovered window. */
export const observeSchema = {
  name: 'computer_use_observe',
  description: 'Ask the user to allow reading one discovered desktop window. Returns accessibility elements and optionally a screenshot when the current model accepts images.',
  parameters: { type: 'object', properties: {
    window: { ...REF, description: 'Window reference from computer_use_discover.' },
    screenshot: { type: 'boolean', description: 'Request a screenshot in addition to accessibility elements. Defaults to false.' },
  }, required: ['window'], additionalProperties: false },
} as const satisfies NativeValueToolContribution['schema']

/** Model schema for one action with an element reference from the last observation. */
export const actSchema = {
  name: 'computer_use_act',
  description: 'Ask the user to allow one background click or text entry on a live element. Observe again before the next action. If the effect is unverifiable, inspect the window before considering another action.',
  parameters: { type: 'object', properties: {
    window: { ...REF, description: 'Observed window reference.' },
    element: { ...REF, description: 'Element reference from the most recent observation of this window.' },
    action: { type: 'string', enum: ['click', 'type_text'] },
    text: { type: 'string', description: 'Plain text to enter, required only for type_text.' },
  }, required: ['window', 'element', 'action'], additionalProperties: false },
} as const satisfies NativeValueToolContribution['schema']

interface Observation {
  readonly expires: number
  readonly lease: DriverSession
  readonly elements: ReadonlyMap<ElementRef, { readonly token: DriverElement; readonly label: string }>
}

interface WindowState {
  readonly target: DriverWindow
  readonly expires: number
  observation?: Observation
}

interface SessionState {
  readonly windows: Map<WindowRef, WindowState>
  readonly lifetime: AbortController
  lease?: DriverSession
}

interface ComputerUseOutcome {
  readonly status: ActionStatus
  readonly message?: string
  readonly app?: string
  readonly windows?: readonly { readonly window: WindowRef; readonly title: string }[]
  readonly truncated?: boolean
  readonly title?: string
  readonly window?: WindowRef
  readonly partial?: boolean
  readonly screenshot?: 'attached' | 'unavailable' | 'not-requested'
  readonly elements?: readonly {
    readonly role: string
    readonly depth: number
    readonly label?: string
    readonly value?: string
    readonly enabled?: boolean
    readonly element?: ElementRef
  }[]
  readonly attachment?: ImageAttachmentRef
}

const outcome: NativeValueToolContribution['output'] = {
  schema: { type: 'object', properties: {
    status: { type: 'string', enum: ['confirmed', 'unverifiable', 'refused'] },
    message: { type: 'string' }, app: { type: 'string' }, title: { type: 'string' }, window: REF,
    partial: { type: 'boolean' }, truncated: { type: 'boolean' },
    screenshot: { type: 'string', enum: ['attached', 'unavailable', 'not-requested'] },
    windows: { type: 'array', maxItems: MAX_WINDOWS, items: { type: 'object', properties: {
      window: REF, title: { type: 'string' },
    }, required: ['window', 'title'], additionalProperties: false } },
    elements: { type: 'array', maxItems: MAX_OBSERVATION_ROWS, items: { type: 'object', properties: {
      role: { type: 'string' }, depth: { type: 'integer' }, label: { type: 'string' },
      value: { type: 'string' }, enabled: { type: 'boolean' }, element: REF,
    }, required: ['role', 'depth'], additionalProperties: false } },
    attachment: { type: 'object', properties: {
      attachmentId: { type: 'string' }, mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
      bytes: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' }, name: { type: 'string' },
      originalDimensions: { type: 'object', properties: { width: { type: 'integer' }, height: { type: 'integer' } },
        required: ['width', 'height'], additionalProperties: false },
    }, required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'], additionalProperties: false },
  }, required: ['status'], additionalProperties: false },
  render(_call, canonical) {
    const { attachment, ...detail } = canonical as unknown as ComputerUseOutcome
    return { isError: detail.status === 'refused', content: [
      { type: 'text', text: JSON.stringify(detail) },
      ...(attachment === undefined ? [] : [{ type: 'image' as const, attachment }]),
    ], ...(attachment === undefined || detail.title === undefined ? {} : { meta: { windowTitle: detail.title } }) }
  },
}

function refused(message: string): ComputerUseOutcome {
  return { status: 'refused', message }
}

function display(text: string, limit: number): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, limit)
}

function windowLabel(target: DriverWindow): string {
  return `${JSON.stringify(display(target.title, 160))} in ${JSON.stringify(display(target.app, 120))}`
}

/** Owns one Desktop Host's input serialization and per-owner, expiring reference tables. */
export class ComputerUseTools {
  private readonly sessions = new Map<NativeActiveSessionOwner, SessionState>()
  private pending: Promise<void> = Promise.resolve()
  private driver: Promise<ComputerUseDriver> | undefined
  private closing = false

  constructor(
    private readonly active: Pick<NativeActiveSessionOperations, 'owner'>,
    private readonly attachments: Pick<AttachmentOperations, 'imageLimits' | 'saveImage'> | undefined,
    private readonly model: Pick<NativeModel, 'resolveModel'> | undefined,
    private readonly openDriver: () => Promise<ComputerUseDriver>,
  ) {}

  /** @returns the three model contributions whose invocation requires a live interactive owner. */
  contributions(): readonly NativeValueToolContribution[] {
    return [
      { schema: discoverSchema, output: outcome, execute: call => this.discover(call) },
      { schema: observeSchema, output: outcome, execute: call => this.observe(call) },
      { schema: actSchema, output: outcome, execute: call => this.act(call) },
    ]
  }

  /** @param owner - released exact Session owner. @returns completion of reference and driver-lease invalidation. */
  async release(owner: NativeActiveSessionOwner): Promise<void> {
    const state = this.sessions.get(owner)
    this.sessions.delete(owner)
    state?.lifetime.abort()
    const lease = state?.lease
    if (lease === undefined) return
    await this.serialize(async () => {
      try { await (await this.driver)?.end(lease) }
      catch {
        // A lease may already be closed by the SDK, which also expires abandoned leases independently.
      }
    })
  }

  /** @returns completion after approved operations drain and the driver closes. */
  close(): Promise<void> {
    this.closing = true
    for (const state of this.sessions.values()) state.lifetime.abort()
    this.sessions.clear()
    return this.serialize(async () => {
      const driver = await this.driver
      await driver?.close()
    })
  }

  private owner(call: NativeToolExecution): NativeActiveSessionOwner | undefined {
    if (this.closing || call.turn === undefined || call.parent !== undefined || call.delegationContext !== undefined) return undefined
    const owner = this.active.owner(call.agent, call.session)
    return owner?.invocation === 'root' && owner.rootOrigin === undefined ? owner : undefined
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pending.then(operation)
    this.pending = next.then(() => undefined, () => undefined)
    return next
  }

  private async approved(
    call: NativeToolExecution, owner: NativeActiveSessionOwner, reason: string,
    perform: (driver: ComputerUseDriver, signal: AbortSignal) => Promise<ComputerUseOutcome>,
  ): Promise<ComputerUseOutcome> {
    if (call.requestApproval === undefined) return refused('An interactive one-call approval channel is required.')
    const approval = await call.requestApproval({ reason, authority: 'session-owner' }, call.signal)
    if (approval !== 'allowed-once') return refused(`Computer Use approval: ${approval}.`)
    const stillOwned = (): boolean => !call.signal.aborted && this.owner(call) === owner
    return this.serialize(async () => {
      if (!stillOwned()) return refused('This Session no longer owns the request.')
      let driver: ComputerUseDriver
      try { driver = await (this.driver ??= this.openDriver()) }
      catch (error: unknown) {
        this.driver = undefined
        return refused(error instanceof ComputerUseUnavailable ? error.message : 'The local Computer Use driver is unavailable.')
      }
      if (!stillOwned()) return refused('This Session no longer owns the request.')
      const signal = AbortSignal.any([call.signal, AbortSignal.timeout(15_000)])
      return perform(driver, signal)
    })
  }

  private async discover(call: NativeToolExecution): Promise<ComputerUseOutcome> {
    const owner = this.owner(call)
    if (owner === undefined) return refused('Computer Use requires the active interactive root Session.')
    const { app } = call.arguments as { app: string }
    if (app.length === 0 || app.length > 120 || app.trim() !== app || /[\p{Cc}\p{Cf}]/u.test(app)) return refused('Provide an exact app name.')
    return this.approved(call, owner, `List visible desktop windows in ${JSON.stringify(app)}.`, async (driver, signal) => {
      const state = this.sessions.get(owner) ?? { windows: new Map<WindowRef, WindowState>(), lifetime: new AbortController() }
      this.sessions.set(owner, state)
      state.windows.clear()
      let targets: readonly DriverWindow[]
      let pinned: readonly (DriverWindow | undefined)[]
      try {
        targets = await driver.discover(app, signal)
        pinned = await Promise.all(targets.slice(0, MAX_WINDOWS).map(target => driver.pin(target, signal)))
      }
      catch { return refused('The local desktop windows could not be listed.') }
      if (signal.aborted || this.owner(call) !== owner) return refused('Desktop window discovery ended before completion.')
      const expires = performance.now() + REFERENCE_TTL_MS
      const windows = pinned.filter((target): target is DriverWindow => target !== undefined).map((target) => {
        const window = brandString<WindowRef>(randomUUID())
        state.windows.set(window, { target, expires })
        return { window, title: display(target.title, 160) }
      })
      return { status: 'confirmed', app, windows, truncated: targets.length > MAX_WINDOWS }
    })
  }

  private lookup(owner: NativeActiveSessionOwner, ref: WindowRef): WindowState | undefined {
    const windows = this.sessions.get(owner)?.windows
    if (windows === undefined) return undefined
    const entry = windows.get(ref)
    if (entry !== undefined && entry.expires <= performance.now()) {
      windows.delete(ref)
      return undefined
    }
    return entry
  }

  private async observe(call: NativeToolExecution): Promise<ComputerUseOutcome> {
    const owner = this.owner(call)
    if (owner === undefined) return refused('Computer Use requires the active interactive root Session.')
    const { window, screenshot } = call.arguments as { window: WindowRef; screenshot?: boolean }
    const entry = this.lookup(owner, window)
    if (entry === undefined) return refused('Discover the live window again.')
    const label = windowLabel(entry.target)
    const capture = screenshot === true
    return this.approved(call, owner, `Read accessibility${capture ? ' and capture a screenshot' : ''} for ${label}.`,
      async (driver, signal) => {
        const state = this.sessions.get(owner)
        if (state === undefined || this.lookup(owner, window) !== entry) return refused('Discover the live window again.')
        delete entry.observation
        let imageLimit = 0
        const attachments = this.attachments
        if (capture && attachments !== undefined) {
          const route = call.session.requestHeader()?.config
          try {
            const info = route === undefined ? undefined : await this.model?.resolveModel?.(route.provider, route.model, signal)
            if (info?.inputModalities?.includes('image') && attachments.imageLimits.mediaTypes.includes('image/png')) {
              imageLimit = Math.min(attachments.imageLimits.maxImageBytes, attachments.imageLimits.maxMessageImageBytes)
            }
          } catch {
            // Route resolution failure withholds screenshot admission while preserving accessibility.
          }
        }
        let observed
        let lease: DriverSession
        try {
          if (!(await driver.current(entry.target, signal))) return refused('Discover the live window again.')
          signal.throwIfAborted()
          if (this.owner(call) !== owner || this.lookup(owner, window) !== entry) return refused('Discover the live window again.')
          lease = state.lease ??= brandString<DriverSession>(randomUUID())
          observed = await driver.observe(entry.target, lease, imageLimit, signal)
        } catch { return refused('The local window could not be observed.') }
        const stillOwned = (): boolean => !signal.aborted && this.owner(call) === owner
        if (observed === undefined || !stillOwned()) return refused('The exact window could not be observed.')
        let image: ImageAttachmentRef | undefined
        if (attachments !== undefined && imageLimit > 0 && observed.screenshot !== undefined) {
          try {
            image = await attachments.saveImage({ data: observed.screenshot, mediaType: 'image/png', name: 'window.png' })
          } catch {
            // Image admission can reject independently of the accessibility observation.
          }
        }
        if (!stillOwned()) return refused('Window observation ended before completion.')
        const elements = new Map<ElementRef, { token: DriverElement; label: string }>()
        const visible = observed.elements.length <= MAX_OBSERVATION_ROWS ? observed.elements : observed.elements.filter(row =>
          !((row.role === 'panel' || row.role === 'section') && /^[\s\uFFFC]*$/u.test(row.label ?? '') && (row.value ?? '') === ''))
        const rows = visible.slice(0, MAX_OBSERVATION_ROWS).map((row) => {
          const role = display(row.role, 40)
          const name = row.label === undefined ? undefined : display(row.label, 85)
          const element = row.token === undefined ? undefined : brandString<ElementRef>(randomUUID())
          if (element !== undefined && row.token !== undefined) elements.set(element, { token: row.token, label: name || role })
          return { role, depth: row.depth, ...(name === undefined ? {} : { label: name }),
            ...(row.value === undefined ? {} : { value: display(row.value, 96) }),
            ...(row.enabled === undefined ? {} : { enabled: row.enabled }),
            ...(element === undefined ? {} : { element }) }
        })
        entry.observation = { elements, lease, expires: performance.now() + REFERENCE_TTL_MS }
        const imageStatus = capture ? image === undefined ? 'unavailable' : 'attached' : 'not-requested'
        const partial = observed.partial || observed.elements.length > rows.length
        const status = partial || imageStatus === 'unavailable' ? 'unverifiable' : 'confirmed'
        return { status, window, title: display(entry.target.title, 160), partial, screenshot: imageStatus, elements: rows,
          ...(image === undefined ? {} : { attachment: image }) }
      })
  }

  private async act(call: NativeToolExecution): Promise<ComputerUseOutcome> {
    const owner = this.owner(call)
    if (owner === undefined) return refused('Computer Use requires the active interactive root Session.')
    const args = call.arguments as { window: WindowRef; element: ElementRef }
      & ({ action: 'click' | 'type_text'; text?: string })
    let action: DriverAction = { kind: 'click' }
    if (args.action === 'type_text') {
      if (args.text === undefined || args.text.length === 0 || args.text.length > 512 || /[\p{Cc}\p{Cf}]/u.test(args.text)) {
        return refused('Enter 1–512 characters of plain text.')
      }
      action = { kind: 'type_text', text: args.text }
    } else if (args.text !== undefined) return refused('Use text only with type_text.')
    const entry = this.lookup(owner, args.window)
    const observation = entry?.observation
    const element = observation?.elements.get(args.element)
    if (entry === undefined || observation === undefined || element === undefined || observation.expires <= performance.now()) {
      return refused('Observe this live window again before choosing an element.')
    }
    const operation = action.kind === 'click' ? 'Click' : `Type ${JSON.stringify(action.text)} into`
    return this.approved(call, owner, `${operation} ${JSON.stringify(element.label)} in ${windowLabel(entry.target)}.`,
      async (driver, signal) => {
        const state = this.sessions.get(owner)
        if (state === undefined || this.lookup(owner, args.window) !== entry || entry.observation !== observation
          || observation.expires <= performance.now()) return refused('Observe this live window again before choosing an element.')
        delete entry.observation
        const active = AbortSignal.any([signal, state.lifetime.signal,
          AbortSignal.timeout(Math.max(1, Math.ceil(observation.expires - performance.now())))])
        try {
          if (!(await driver.current(entry.target, active))) return refused('Discover the live window again.')
          active.throwIfAborted()
          if (this.owner(call) !== owner || this.lookup(owner, args.window) !== entry
            || observation.expires <= performance.now()) return refused('Observe this live window again before choosing an element.')
        } catch { return refused('The exact window could not be rechecked.') }
        let outcome: ActionStatus
        try { outcome = await driver.act(entry.target, observation.lease, element.token, action, active) }
        catch { outcome = 'unverifiable' }
        return { status: outcome, window: args.window, message: 'Observe the window again before taking another action.' }
      })
  }
}
