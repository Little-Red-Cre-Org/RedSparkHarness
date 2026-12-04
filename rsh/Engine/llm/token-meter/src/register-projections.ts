/** Token fold registrations used by Sessions and offline history measurements. */
import type { NativeSessionProjectionOperations } from '@redspark/rsh-session-projection/native'
import { contextBreakdownProjectionDefinition } from './breakdown-projection.ts'
import { contextPressureProjectionDefinition, tokenUsageProjectionDefinition } from './usage-projection.ts'

/** Register usage, pressure and heuristic context breakdown folds.
 * @param projections - selected projection registry.
 * @returns disposer for all three registrations.
 */
export function registerTokenMeterProjections(projections: Pick<NativeSessionProjectionOperations, 'register'>): () => void {
  const releases: (() => void)[] = []
  const release = () => { for (const dispose of releases.splice(0).reverse()) dispose() }
  try {
    releases.push(projections.register(tokenUsageProjectionDefinition))
    releases.push(projections.register(contextPressureProjectionDefinition))
    releases.push(projections.register(contextBreakdownProjectionDefinition))
  } catch (error) {
    release()
    throw error
  }
  return release
}
