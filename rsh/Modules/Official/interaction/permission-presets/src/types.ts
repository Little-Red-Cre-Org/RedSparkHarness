/** Durable permission event and client-facing values. */
import type {} from '@redspark/rsh-session/types'

/** The select-option shape a presentation layer advertises for one preset (or for the derived `custom` state). */
export interface PresetOption {
  /** Stable option value: the table key, or `custom`. */
  value: string
  /** The display label. */
  name: string
  /** One user-facing sentence on what the value means; omitted when not configured. */
  description?: string
}

/**
 * Current permission selector: every switchable preset in table
 * order (plus the derived current-only `custom` when the knobs match no
 * entry) and the effective current value.
 */
export interface PermissionSelect {
  /** Switchable presets, plus `custom` appended exactly while it is current. */
  options: PresetOption[]
  /** The effective current value: a preset table key, or `custom`. */
  currentValue: string
}

declare module '@redspark/rsh-session/types' {
  interface SessionEventMap {
    /**
     * Records the selected preset as durable, log-only user intent. The knob
     * events follow in the same turn and control execution; this event stays
     * out of the model transcript and lets the preset Provider preserve a selection when bundles match.
     */
    'permission/preset': { preset: string }
  }
}
