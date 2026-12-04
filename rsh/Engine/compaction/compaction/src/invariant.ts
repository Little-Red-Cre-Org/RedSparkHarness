/** Package-owned compaction log-stream invariants. @module @redspark/rsh-compaction/invariant */

import { isReplacementSurfaceEvent, SessionSeq } from '@redspark/rsh-session/native'
import type { SessionEvent } from '@redspark/rsh-session/native'
import { SurfaceManager } from '@redspark/rsh-session/surface'
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import type { CompactionId } from './brand.ts'
import { isCompactCheckpointSource } from './checkpoint.ts'
import type { CompactionCheckpointSource } from './checkpoint.ts'
import type {} from './types.ts'

const PACKAGE_NAME = '@redspark/rsh-compaction'

interface CompactionTrace {
  compactionId: CompactionId
  sourceCommandId: string | undefined
  startSeq: SessionSeq
  turn: number | null
  summarized: boolean
}

interface SessionTrace {
  openTurn: number | null
  compaction: CompactionTrace | undefined
  surfaceEvents: SessionEvent[]
  surface: SurfaceManager
}

type CompactionTransition =
  | { kind: 'start'; compactionId: CompactionId; sourceCommandId: string | undefined; startSeq: SessionSeq; turn: number | null }
  | { kind: 'summary'; compactionId: CompactionId; sourceCommandId: string | undefined; startSeq: SessionSeq; turn: number | null }
  | { kind: 'end' }
  | { kind: 'end-seed' }

/** Require a durable opaque identity to be a non-empty string. */
function validateId(value: unknown, label: string, fail: InvariantFailure): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) fail(`${label} must be a non-empty string`)
}

/** Validate a durable event-sequence identity at this package's event boundary. */
function validateSeq(value: unknown, label: string, fail: InvariantFailure): SessionSeq {
  if (typeof value !== 'number') return fail(`${label} must be a non-negative safe integer event seq`)
  try {
    return SessionSeq(value)
  } catch {
    return fail(`${label} must be a non-negative safe integer event seq`)
  }
}

/** Validate one shadowed surface span and its complete ordered identity list. */
function validateShadowedSeqs(
  trace: SessionTrace,
  event: SessionEvent<'compaction/summary' | 'compaction/prune'>,
  fail: InvariantFailure,
): void {
  const eventType = event.type
  const { data } = event
  const start = validateSeq(data.shadowedRange.start, `${eventType} shadowedRange.start`, fail)
  const end = validateSeq(data.shadowedRange.end, `${eventType} shadowedRange.end`, fail)
  const seqs = data.shadowedSeqs.map((seq, index) => validateSeq(seq, `${eventType} shadowedSeqs[${index}]`, fail))
  if (seqs.length === 0) fail(`${eventType} shadowedSeqs must be non-empty`)
  if (seqs[0] !== start || seqs.at(-1) !== end) {
    fail(`${eventType} shadowedRange must match the first and last shadowedSeqs`)
  }
  const surface = trace.surface.nodes
  const startIndex = surface.indexOf(start)
  const endIndex = surface.indexOf(end)
  if (startIndex < 0 || endIndex < startIndex) {
    fail(`${eventType} shadowed seqs must name an earlier current surface span`)
  }
  const expected = surface.slice(startIndex, endIndex + 1)
  if (expected.length !== seqs.length
    || expected.some((seq, index) => seq !== seqs[index])) {
    fail(`${eventType} shadowedSeqs must list every node in the current surface span`)
  }
}

/** Keep the optional initiating command identity stable across one transaction. */
function validateSourceCommandId(
  eventType: string,
  value: unknown,
  expected: string | undefined,
  fail: InvariantFailure,
): void {
  if (value !== undefined) validateId(value, `${eventType} sourceCommandId`, fail)
  if (value !== expected) {
    fail(`${eventType} sourceCommandId ${String(value)} does not match compaction/start sourceCommandId ${String(expected)}`)
  }
}

/** Validate one replacement checkpoint against its open compaction transaction. */
function validateCheckpoint(
  trace: SessionTrace,
  event: SessionEvent<'user/message'>,
  fail: InvariantFailure,
): void {
  const source = event.data.source as typeof event.data.source & Partial<CompactionCheckpointSource>
  validateId(source.compactionId, 'compaction checkpoint compactionId', fail)
  if (source.sourceCommandId !== undefined) {
    validateId(source.sourceCommandId, 'compaction checkpoint sourceCommandId', fail)
  }
  const open = trace.compaction
  if (open === undefined) fail('compaction checkpoint has no matching compaction/start')
  if (source.compactionId !== open.compactionId) {
    fail(`compaction checkpoint id ${source.compactionId} does not match compaction/start id ${open.compactionId}`)
  }
  validateSourceCommandId('compaction checkpoint', source.sourceCommandId, open.sourceCommandId, fail)
}

/** Compaction starts still unmatched when a later seed boundary made them stale. */
function inheritedOrphanStartSeqs(
  events: readonly SessionEvent[],
): ReadonlySet<SessionSeq> {
  const stale = new Set<SessionSeq>()
  let openStartSeq: SessionSeq | undefined
  for (const event of events) {
    if (event.type === 'compaction/start') {
      openStartSeq = event.seq
    } else if (event.type === 'compaction/end') {
      openStartSeq = undefined
    } else if (event.type === 'session/end-seed') {
      if (openStartSeq !== undefined) stale.add(openStartSeq)
      openStartSeq = undefined
    }
  }
  return stale
}

/** Keep every live compaction bracket on one side of each turn boundary. */
function validateTurnBoundary(
  trace: SessionTrace,
  event: SessionEvent,
  fail: InvariantFailure,
): void {
  if (
    (event.type !== 'turn/start' && event.type !== 'turn/end')
    || trace.compaction === undefined
  ) return
  const owner = trace.compaction.turn === null
    ? 'standalone compaction'
    : `compaction for turn ${trace.compaction.turn}`
  fail(`${event.type} cannot cross an open ${owner}`)
}

/** Apply a committed fact to the independent transaction and surface trace. */
function commitTrace(
  trace: SessionTrace,
  event: SessionEvent,
  transition: CompactionTransition | undefined,
): void {
  if (transition !== undefined) trace.compaction = applyCompactionTransition(transition)
  if (event.type === 'turn/start') trace.openTurn = event.data.turn
  if (event.type === 'turn/end') trace.openTurn = null
  trace.surfaceEvents.push(event)
}

/** Require a numbered bracket inside its exact turn, or a standalone bracket between turns. */
function validateOwner(
  owner: number | null,
  openTurn: number | null,
  eventType: 'compaction/start' | 'compaction/summary' | 'compaction/end',
  fail: InvariantFailure,
): void {
  if (owner === null) {
    if (openTurn !== null) fail(`${eventType} is standalone but turn ${openTurn} is open`)
    return
  }
  if (openTurn === null) fail(`${eventType} for turn ${owner} appended outside any open turn`)
  if (owner !== openTurn) fail(`${eventType} names turn ${owner} but open turn is ${openTurn}`)
}

/** Validate one compaction event without advancing committed trace state. */
function validateCompactionEvent(
  trace: SessionTrace,
  event: SessionEvent,
  fail: InvariantFailure,
): CompactionTransition | undefined {
  if (event.type === 'session/end-seed') return { kind: 'end-seed' }
  if (event.type === 'compaction/prune') {
    validateShadowedSeqs(trace, event, fail)
    return undefined
  }
  if (event.type === 'user/message'
    && isReplacementSurfaceEvent(event)
    && isCompactCheckpointSource(event.data.source)) {
    validateCheckpoint(trace, event, fail)
    return undefined
  }
  if (event.type !== 'compaction/start' && event.type !== 'compaction/summary' && event.type !== 'compaction/end') {
    return undefined
  }
  const open = trace.compaction
  if (event.type === 'compaction/start') {
    validateId(event.data.compactionId, 'compaction/start compactionId', fail)
    if (event.data.sourceCommandId !== undefined) {
      validateId(event.data.sourceCommandId, 'compaction/start sourceCommandId', fail)
    }
    if (open !== undefined) {
      const owner = open.turn === null ? 'standalone compaction' : `turn ${open.turn}`
      fail(`compaction/start while ${owner} is still compacting`)
    }
    validateOwner(event.data.turn, trace.openTurn, event.type, fail)
    return {
      kind: 'start',
      compactionId: event.data.compactionId,
      sourceCommandId: event.data.sourceCommandId,
      startSeq: event.seq,
      turn: event.data.turn,
    }
  }
  if (event.type === 'compaction/summary') {
    validateId(event.data.compactionId, 'compaction/summary compactionId', fail)
    if (event.data.sourceCommandId !== undefined) {
      validateId(event.data.sourceCommandId, 'compaction/summary sourceCommandId', fail)
    }
    if (open === undefined) fail('compaction/summary has no matching compaction/start')
    if (event.data.compactionId !== open.compactionId) {
      fail(`compaction/summary id ${event.data.compactionId} does not match compaction/start id ${open.compactionId}`)
    }
    validateSourceCommandId('compaction/summary', event.data.sourceCommandId, open.sourceCommandId, fail)
    validateOwner(open.turn, trace.openTurn, event.type, fail)
    if (open.summarized) fail('compaction/summary repeated within one compaction')
    validateShadowedSeqs(trace, event, fail)
    if (!Number.isSafeInteger(event.data.shadowedTokenCount) || event.data.shadowedTokenCount < 0) {
      fail('compaction/summary shadowedTokenCount must be a non-negative safe integer')
    }
    return {
      kind: 'summary',
      compactionId: open.compactionId,
      sourceCommandId: open.sourceCommandId,
      startSeq: open.startSeq,
      turn: open.turn,
    }
  }
  validateId(event.data.compactionId, 'compaction/end compactionId', fail)
  if (event.data.sourceCommandId !== undefined) {
    validateId(event.data.sourceCommandId, 'compaction/end sourceCommandId', fail)
  }
  if (open === undefined) fail('compaction/end has no matching compaction/start')
  if (event.data.compactionId !== open.compactionId) {
    fail(`compaction/end id ${event.data.compactionId} does not match compaction/start id ${open.compactionId}`)
  }
  validateSourceCommandId('compaction/end', event.data.sourceCommandId, open.sourceCommandId, fail)
  if (event.data.turn !== open.turn) {
    fail(`compaction/end owner ${String(event.data.turn)} does not match compaction/start owner ${String(open.turn)}`)
  }
  validateOwner(open.turn, trace.openTurn, event.type, fail)
  if (event.data.error === undefined && !open.summarized) {
    fail('successful compaction/end requires one compaction/summary')
  }
  return { kind: 'end' }
}

/** Apply one committed compaction transition. */
function applyCompactionTransition(
  transition: CompactionTransition,
): CompactionTrace | undefined {
  if (transition.kind === 'start') {
    return {
      compactionId: transition.compactionId,
      sourceCommandId: transition.sourceCommandId,
      startSeq: transition.startSeq,
      turn: transition.turn,
      summarized: false,
    }
  }
  if (transition.kind === 'summary') {
    return {
      compactionId: transition.compactionId,
      sourceCommandId: transition.sourceCommandId,
      startSeq: transition.startSeq,
      turn: transition.turn,
      summarized: true,
    }
  }
  return undefined
}

/** Validate existing and newly attached Session owners and guard compaction writes.
 * @param invariants - selected diagnostic registry.
 * @param activeSessions - exact Program Session owners.
 * @returns awaited removal of the observers and their append guards.
 */
export const registerInvariant = (invariants: NativeInvariantRegistry,
  activeSessions: NativeActiveSessionOperations): Promise<() => Promise<void>> =>
  invariants.register(PACKAGE_NAME, (host, fail) => {
    const tracked = new Map<NativeActiveSessionOwner, () => void>()
    const watch = (owner: NativeActiveSessionOwner): void => {
      if (tracked.has(owner)) return
      const { session } = owner
      const surfaceEvents: SessionEvent[] = []
      const trace: SessionTrace = {
        openTurn: null,
        compaction: undefined,
        surfaceEvents,
        surface: new SurfaceManager(surfaceEvents),
      }
      // oxlint-disable-next-line typescript/no-deprecated -- The diagnostic replays the existing log when an owner attaches.
      const inherited = session.snapshotEvents()
      const stale = inheritedOrphanStartSeqs(inherited)
      for (const event of inherited) {
        // A constructor repair can close an interrupted turn before end-seed
        // retires the inherited compaction that belonged to it.
        if (trace.compaction === undefined || !stale.has(trace.compaction.startSeq)) {
          validateTurnBoundary(trace, event, fail)
        }
        commitTrace(trace, event, validateCompactionEvent(trace, event, fail))
      }
      tracked.set(owner, session.onBeforeAppend((event) => {
        // Read only committed events. Another append guard can veto a candidate
        // after this diagnostic accepts it.
        for (let seq = surfaceEvents.length; seq < session.seq; seq += 1) {
          // oxlint-disable-next-line typescript/no-deprecated -- Advance through the committed suffix without copying the log.
          const accepted = session.eventAt(SessionSeq(seq))
          if (accepted === undefined) return fail('accepted Session event is missing')
          commitTrace(trace, accepted, validateCompactionEvent(trace, accepted, fail))
        }
        validateTurnBoundary(trace, event, fail)
        validateCompactionEvent(trace, event, fail)
      }))
    }
    host.own(() => {
      for (const release of tracked.values()) release()
      tracked.clear()
    })
    host.own(activeSessions.onDetached((owner) => {
      tracked.get(owner)?.()
      tracked.delete(owner)
    }))
    host.own(activeSessions.onAttached((owner) => { watch(owner) }))
    for (const owner of activeSessions.owners()) watch(owner)
  })
