/** Durable route policy field in released Session histories. */

import type {} from '@redspark/rsh-session/types'

declare module '@redspark/rsh-session/types' {
  interface SessionEventMap {
    /**
     * Records that this session's delegation tool exposes child provider,
     * model, and reasoning-effort selection. Appended before the first model
     * request; absence means the fixed-route definition. Log-only: it carries
     * no `surfaceOp` and never enters model history.
     */
    'subagent/model-selection-policy': {
      /** Exact routes this Session may select explicitly for a child. */
      allowedModels: { provider: string; model: string }[]
    }
  }
}
