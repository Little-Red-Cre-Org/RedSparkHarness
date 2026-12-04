/** Package-owned hook invocation/result stream invariants. @module @redspark/rsh-hook-protocol/invariant */

import type { NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { SessionSeq, type Session, type SessionEvent } from '@redspark/rsh-session/native'
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type {} from '@redspark/rsh-native-headless/lifecycle-events'
import type {} from './types.ts'

const PACKAGE_NAME = '@redspark/rsh-hook-protocol'

interface HookTransition {
  key: string
  delta: 1 | -1
}

interface HookTrace {
  openTurn: number | null
  pending: Map<string, number>
  nextSeq: number
}

/** Correlation key shared by an invoked/result pair. */
function hookKey(data: { turn: number; point: string; handlerId: string }): string {
  return `${data.turn}\0${data.point}\0${data.handlerId}`
}

/** Validate one hook event against committed pending invocations. */
function validateHookEvent(
  trace: HookTrace,
  event: SessionEvent,
  fail: InvariantFailure,
): HookTransition | undefined {
  if (event.type !== 'hook/invoked' && event.type !== 'hook/result') return undefined
  if (trace.openTurn === null) fail(`${event.type} appended outside any open turn`)
  if (event.data.turn !== trace.openTurn) {
    fail(`${event.type} names turn ${event.data.turn} but open turn is ${trace.openTurn}`)
  }
  if (event.type === 'hook/invoked') {
    if (event.data.point.length === 0 || event.data.handlerId.length === 0) {
      fail('hook/invoked point and handlerId must be non-empty')
    }
    const dialect: string = event.data.dialect
    if (dialect !== 'claude-code' && dialect !== 'codex') {
      fail(`hook/invoked carries unknown dialect ${JSON.stringify(dialect)}`)
    }
    return { key: hookKey(event.data), delta: 1 }
  }
  const key = hookKey(event.data)
  if ((trace.pending.get(key) ?? 0) === 0) {
    fail(`hook/result has no matching hook/invoked for ${JSON.stringify(event.data.handlerId)}`)
  }
  if (!Number.isFinite(event.data.durationMs) || event.data.durationMs < 0) {
    fail('hook/result durationMs must be a non-negative finite number')
  }
  return { key, delta: -1 }
}

/** Apply one committed hook-pair transition. */
function applyHookTransition(pending: Map<string, number>, transition: HookTransition): void {
  const next = (pending.get(transition.key) ?? 0) + transition.delta
  if (next === 0) pending.delete(transition.key)
  else pending.set(transition.key, next)
}

function advanceTrace(session: Session, trace: HookTrace, fail: InvariantFailure): void {
  for (; trace.nextSeq < session.seq; trace.nextSeq += 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Check the accepted prefix without copying the Session log.
    const event = session.eventAt(SessionSeq(trace.nextSeq))
    if (event === undefined) return fail('accepted Session event is missing')
    if (event.type === 'turn/start') trace.openTurn = event.data.turn
    else if (event.type === 'turn/end') trace.openTurn = null
    const transition = validateHookEvent(trace, event, fail)
    if (transition !== undefined) applyHookTransition(trace.pending, transition)
  }
}

/**
 * Validate the committed prefix on Session start and subsequent hook appends.
 * @param invariants - selected invariant registry.
 * @param agents - Agent owner registry that releases per-Session checks.
 * @returns awaited removal of the session subscription and every live check.
 */
export const registerInvariant = (
  invariants: NativeInvariantRegistry,
  agents: NativeAgentRegistry,
): Promise<() => Promise<void>> => invariants.register(PACKAGE_NAME, (host, fail) => {
  const sessions = new Map<Session, () => void>()
  host.own(() => {
    for (const release of sessions.values()) release()
  })
  host.on('session/starting', ({ agent, session }) => {
    if (sessions.has(session)) return
    const trace: HookTrace = { openTurn: null, pending: new Map(), nextSeq: 0 }
    advanceTrace(session, trace, fail)
    const release = (): void => {
      detach()
      removeOwnerCleanup()
      sessions.delete(session)
    }
    const removeOwnerCleanup = agents.onDispose(agent, release)
    const detach = session.onBeforeAppend((event) => {
      if (event.type !== 'hook/invoked' && event.type !== 'hook/result') return
      advanceTrace(session, trace, fail)
      validateHookEvent(trace, event, fail)
    })
    sessions.set(session, release)
  })
})
