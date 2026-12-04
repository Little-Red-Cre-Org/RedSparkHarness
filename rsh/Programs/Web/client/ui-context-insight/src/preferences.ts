/** Saved presentation defaults shared by the Native Context Insights views. */

/** Context view settings stored on this client. */
export interface ContextPreferences {
  readonly range: 'today' | 'week' | 'month'
  readonly granularity: 'steps' | 'turns'
  readonly mode: 'total' | 'delta'
  readonly placement: 'both' | 'tabOnly' | 'rightbarOnly' | 'hidden'
  readonly fleet: boolean
  readonly overview: boolean
  readonly balance: 'account' | 'api' | 'hidden'
}

const key = 'rsh.context-insights'
const defaults: ContextPreferences = {
  range: 'month', granularity: 'steps', mode: 'total', placement: 'both',
  fleet: true, overview: true, balance: 'account',
}

/**
 * Load this browser's presentation defaults.
 * @returns validated preferences, or defaults if storage cannot supply them.
 */
export function readPreferences(): ContextPreferences {
  try {
    const raw = globalThis.localStorage.getItem(key)
    if (raw === null) return defaults
    const value: unknown = JSON.parse(raw)
    if (value === null || typeof value !== 'object') return defaults
    return {
      range: 'range' in value && (value.range === 'today' || value.range === 'week') ? value.range : defaults.range,
      granularity: 'granularity' in value && value.granularity === 'turns' ? 'turns' : defaults.granularity,
      mode: 'mode' in value && value.mode === 'delta' ? 'delta' : defaults.mode,
      placement: 'placement' in value && (value.placement === 'tabOnly' || value.placement === 'rightbarOnly'
        || value.placement === 'hidden') ? value.placement : defaults.placement,
      fleet: !('fleet' in value) || value.fleet !== false,
      overview: !('overview' in value) || value.overview !== false,
      balance: 'balance' in value && (value.balance === 'hidden' || value.balance === 'api') ? value.balance : defaults.balance,
    }
  } catch (error: unknown) {
    if (error instanceof SyntaxError || error instanceof DOMException) return defaults
    throw error
  }
}

/**
 * Save these presentation defaults.
 * @param value - preferences to replace.
 */
export function writePreferences(value: ContextPreferences): void {
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(value))
  } catch (error: unknown) {
    if (error instanceof DOMException) return
    throw error
  }
}
