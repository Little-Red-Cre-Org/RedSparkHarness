/** Exact-window operations supplied by the platform implementation to the RSH tool consumer. */
import type { Branded } from '@redspark/rsh-brand'

/** Live RSH window reference issued by discovery. */
export type WindowRef = Branded<'ComputerUseWindowRef'>
/** Live RSH element reference issued by one observation. */
export type ElementRef = Branded<'ComputerUseElementRef'>
/** Driver lease label owned by a single active RSH Session. */
export type DriverSession = Branded<'ComputerUseDriverSession'>
/** Opaque platform element identity from a single observation. */
export type DriverElement = Branded<'ComputerUseDriverElement'>
/** Platform lifetime proof for a discovered X11 window. */
export type DriverWindowGeneration = Branded<'ComputerUseDriverWindowGeneration'>

/** Minimum platform data needed to resolve the same window immediately before use. */
export interface DriverWindow {
  readonly pid: number
  readonly id: bigint
  readonly app: string
  readonly applicationIdentity?: string
  readonly title: string
  readonly generation?: DriverWindowGeneration
}

/** Accessibility information and its snapshot-bound platform reference. */
export interface DriverObservation {
  readonly elements: readonly {
    readonly token?: DriverElement
    readonly role: string
    readonly depth: number
    readonly label?: string
    readonly value?: string
    readonly enabled?: boolean
  }[]
  readonly partial: boolean
  readonly screenshot?: Uint8Array
}

/** Only element-bound inputs supported by the RSH tool. */
export type DriverAction = { readonly kind: 'click' } | { readonly kind: 'type_text'; readonly text: string }

/** Reported evidence of an action's effect. */
export type ActionStatus = 'confirmed' | 'unverifiable' | 'refused'

/** Window-scoped OS operations. The consumer owns authority, retention and tool presentation. */
export interface ComputerUseDriver {
  /** @param app - exact running app name. @param signal - operation lifetime. @returns unambiguous app's eligible windows. */
  discover(app: string, signal: AbortSignal): Promise<readonly DriverWindow[]>
  /** @param window - eligible window. @param signal - operation lifetime. @returns the bound window, if still live. */
  pin(window: DriverWindow, signal: AbortSignal): Promise<DriverWindow | undefined>
  /**
   * @param window - previously discovered target. @param signal - operation lifetime.
   * @returns whether the same target is still available.
   */
  current(window: DriverWindow, signal: AbortSignal): Promise<boolean>
  /**
   * @param window - exact live target. @param session - owning driver lease.
   * @param imageByteLimit - safe PNG byte ceiling, or zero for accessibility only. @param signal - operation lifetime.
   * @returns live observation or undefined when target identity cannot be established.
   */
  observe(window: DriverWindow, session: DriverSession, imageByteLimit: number, signal: AbortSignal): Promise<DriverObservation | undefined>
  /**
   * @param window - exact live target. @param session - owning driver lease. @param token - current observation's element.
   * @param action - requested background input. @param signal - operation, Session owner and observation lifetime.
   * @returns the observed evidence of effect.
   */
  act(window: DriverWindow, session: DriverSession, token: DriverElement, action: DriverAction,
    signal: AbortSignal): Promise<ActionStatus>
  /** @param session - released RSH owner's lease. @returns completion of lease release. */
  end(session: DriverSession): Promise<void>
  /** @returns completion after the native runtime drains and releases its handle. */
  close(): Promise<void>
}
