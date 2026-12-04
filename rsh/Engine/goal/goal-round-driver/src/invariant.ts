/** Package-owned goal-round prompt invariants. @module @redspark/rsh-goal-round-driver/invariant */

import { isDeepStrictEqual } from 'node:util'
import { foldGoal } from '@redspark/rsh-goal/projection'
import type { FoldedGoal, GoalMessageSource, GoalView } from '@redspark/rsh-goal/native'
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import type { SessionEvent } from '@redspark/rsh-session/native'
import { renderGoalRoundPrompt } from './prompt.ts'

const PACKAGE_NAME = '@redspark/rsh-goal-round-driver'

/** Attribute strict goal-fold failures to this companion's reconstruction. */
function foldChecked(events: readonly SessionEvent[], fail: InvariantFailure): FoldedGoal {
  try {
    return foldGoal(events)
  } catch (error: unknown) {
    /* v8 ignore next -- the strict goal decoder throws Error instances */
    const message = error instanceof Error ? error.message : String(error)
    return fail(`cannot reconstruct the goal before a continuation message: ${message}`)
  }
}

/** Recreate the live-shaped view consumed by the package's pure prompt renderer. */
function goalView(folded: FoldedGoal, source: GoalMessageSource, fail: InvariantFailure): GoalView {
  const goal = folded.goal
  if (goal === undefined || folded.createdAt === undefined || folded.updatedAt === undefined
    || goal.phase !== 'active' || goal.id !== source.goalId || goal.revision !== source.revision
    || source.round !== folded.roundsStarted + 1 || source.round > goal.maxGoalRounds) {
    return fail(`goal round ${source.round} cannot be reconstructed from the preceding durable goal state`)
  }
  return {
    ...goal,
    roundsStarted: folded.roundsStarted,
    createdAt: folded.createdAt,
    updatedAt: folded.updatedAt,
    activation: 'armed',
  }
}

/** Validate one package-owned continuation message against its durable prefix. */
function validateEvent(
  prior: readonly SessionEvent[],
  event: SessionEvent,
  fail: InvariantFailure,
): void {
  if (event.type !== 'user/message') return
  const source = event.data.source
  if (source.kind !== 'goal' || source.round <= 0) return
  const expected = renderGoalRoundPrompt(goalView(foldChecked(prior, fail), source, fail), source.round)
  if (!isDeepStrictEqual(event.data.content, expected)) {
    fail(`goal round ${source.round} content does not match the package-owned continuation prompt`)
  }
}

/**
 * Check committed Goal prompts and guard new prompt events on the exact active Session.
 * @param invariants - selected Native diagnostics registry.
 * @param activeSessions - exact owner registry for the participating Sessions.
 * @returns removal of owner observers and append guards.
 */
export function registerInvariant(
  invariants: NativeInvariantRegistry,
  activeSessions: NativeActiveSessionOperations,
): Promise<() => Promise<void>> {
  return invariants.register(PACKAGE_NAME, (host, fail) => {
    const watched = new Map<NativeActiveSessionOwner, () => void>()
    const attach = (owner: NativeActiveSessionOwner): void => {
      if (watched.has(owner)) return
      const session = owner.session
      // oxlint-disable-next-line typescript/no-deprecated -- The current in-memory prefix precedes any subsequent guarded append.
      const history = session.snapshotEvents()
      for (const [index, event] of history.entries()) {
        if (event.type === 'user/message' && event.data.source.kind === 'goal') validateEvent(history.slice(0, index), event, fail)
      }
      watched.set(owner, session.onBeforeAppend((event, prior) => { validateEvent(prior, event, fail) }))
    }
    host.own(() => {
      for (const release of watched.values()) release()
      watched.clear()
    })
    host.own(activeSessions.onAttached((owner) => { attach(owner) }))
    host.own(activeSessions.onDetached((owner) => {
      watched.get(owner)?.()
      watched.delete(owner)
    }))
    for (const owner of activeSessions.owners()) attach(owner)
  })
}
