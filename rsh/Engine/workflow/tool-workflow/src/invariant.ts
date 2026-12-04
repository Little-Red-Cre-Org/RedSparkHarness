/** Package-owned durable workflow-record invariants. @module @redspark/rsh-tool-workflow/invariant */

import type { SessionEvent } from '@redspark/rsh-session/native'
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import type {} from './types.ts'

const PACKAGE_NAME = '@redspark/rsh-tool-workflow'

interface RunTrace {
  ended: boolean
  readonly members: Map<number, boolean>
}

type WorkflowTrace = Map<string, RunTrace>

/** Whether this package owns the candidate Session event. */
function isWorkflowRecordEvent(event: SessionEvent): boolean {
  return event.type.startsWith('tool-workflow/')
}

/** Require a durable opaque identity to be a non-empty string. */
function stringId(value: unknown, label: string, fail: InvariantFailure): string {
  if (typeof value !== 'string' || value.length === 0) fail(`${label} must be a non-empty string`)
  return value
}

/** Require one workflow member's 1-based sequence identity. */
function memberSeq(value: unknown, fail: InvariantFailure): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    fail('tool-workflow member seq must be a positive safe integer')
  }
  return value as number
}

/** Read one plain payload field without trusting restored plugin data. */
function recordOf(event: SessionEvent, fail: InvariantFailure): Record<string, unknown> {
  const data: unknown = event.data
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    fail(`${event.type} data must be a JSON object`)
  }
  return data as Record<string, unknown>
}

/** Copy only the run one candidate can mutate; other committed states stay shared. */
function cloneTraceForEvent(
  source: WorkflowTrace,
  event: SessionEvent,
  fail: InvariantFailure,
): WorkflowTrace {
  const trace = new Map(source)
  if (event.type === 'tool-workflow/run-start') return trace
  const data = recordOf(event, fail)
  const runId = stringId(data.runId, `${event.type} runId`, fail)
  const run = source.get(runId)
  if (run !== undefined) {
    trace.set(runId, { ended: run.ended, members: new Map(run.members) })
  }
  return trace
}

/** Require the named run to exist and remain open. */
function openRun(trace: WorkflowTrace, runId: string, eventType: string, fail: InvariantFailure): RunTrace {
  const run = trace.get(runId)
  if (run === undefined) fail(`${eventType} has no matching tool-workflow/run-start for run ${runId}`)
  if (run.ended) fail(`${eventType} appears after tool-workflow/run-end for run ${runId}`)
  return run
}

/** Advance the workflow-record fold with one relevant Session event. */
function applyEvent(trace: WorkflowTrace, event: SessionEvent, fail: InvariantFailure): void {
  const data = recordOf(event, fail)
  const runId = stringId(data.runId, `${event.type} runId`, fail)

  switch (event.type) {
    case 'tool-workflow/run-start': {
      if (typeof data.name !== 'string' || data.name.length === 0) {
        fail('tool-workflow/run-start name must be a non-empty string')
      }
      if (trace.has(runId)) fail(`tool-workflow/run-start repeats run ${runId}`)
      trace.set(runId, { ended: false, members: new Map() })
      return
    }
    case 'tool-workflow/agent-start': {
      const run = openRun(trace, runId, event.type, fail)
      const seq = memberSeq(data.seq, fail)
      if (typeof data.label !== 'string') fail('tool-workflow/agent-start label must be a string')
      if (data.phase !== undefined && typeof data.phase !== 'string') {
        fail('tool-workflow/agent-start phase must be a string when present')
      }
      stringId(data.childId, 'tool-workflow/agent-start childId', fail)
      if (run.members.has(seq)) fail(`tool-workflow/agent-start repeats member seq ${seq} in run ${runId}`)
      run.members.set(seq, false)
      return
    }
    case 'tool-workflow/agent-end': {
      const run = openRun(trace, runId, event.type, fail)
      const seq = memberSeq(data.seq, fail)
      if (data.outcome !== 'completed' && data.outcome !== 'failed' && data.outcome !== 'cancelled') {
        fail(`tool-workflow/agent-end outcome ${String(data.outcome)} is invalid`)
      }
      const ended = run.members.get(seq)
      if (ended === undefined) fail(`tool-workflow/agent-end has no matching member seq ${seq} in run ${runId}`)
      if (ended) fail(`tool-workflow/agent-end repeats member seq ${seq} in run ${runId}`)
      run.members.set(seq, true)
      return
    }
    case 'tool-workflow/run-end': {
      const run = openRun(trace, runId, event.type, fail)
      if (data.stopReason !== 'completed' && data.stopReason !== 'cancelled' && data.stopReason !== 'error') {
        fail(`tool-workflow/run-end stopReason ${String(data.stopReason)} is invalid`)
      }
      const openMembers = [...run.members].filter(([, ended]) => !ended).map(([seq]) => seq)
      if (openMembers.length > 0) {
        fail(`tool-workflow/run-end leaves member seq ${openMembers.join(', ')} open in run ${runId}`)
      }
      run.ended = true
      run.members.clear()
      return
    }
    default:
      fail(`unknown tool-workflow event type ${event.type}`)
  }
}

/** Validate resident and prospective workflow records on the exact active Session.
 * @param invariants - selected Native diagnostics registry.
 * @param sessions - registry owning the active Sessions.
 * @returns release of the owner and append observers.
 */
export function registerInvariant(
  invariants: NativeInvariantRegistry,
  sessions: NativeActiveSessionOperations,
): Promise<() => Promise<void>> {
  return invariants.register(PACKAGE_NAME, (host, fail) => {
    const watched = new Map<NativeActiveSessionOwner, () => void>()
    const attach = (owner: NativeActiveSessionOwner): void => {
      if (watched.has(owner)) return
      const session = owner.session
      // oxlint-disable-next-line typescript/no-deprecated -- Seed from the resident log before observing appends.
      const events = session.snapshotEvents()
      let committed: WorkflowTrace = new Map()
      let committedLength = events.length
      for (const event of events) {
        if (isWorkflowRecordEvent(event)) applyEvent(committed, event, fail)
      }
      const staged = new WeakMap<SessionEvent, WorkflowTrace>()
      const unguard = session.onBeforeAppend((event, prior) => {
        if (!isWorkflowRecordEvent(event)) return
        let base = committed
        for (let index = prior.length - 1; index >= committedLength; index -= 1) {
          const candidate = prior[index]
          const previous = candidate === undefined ? undefined : staged.get(candidate)
          if (previous !== undefined) {
            base = previous
            break
          }
        }
        const trace = cloneTraceForEvent(base, event, fail)
        applyEvent(trace, event, fail)
        staged.set(event, trace)
      })
      const unobserve = session.onAppend((event) => {
        committed = staged.get(event) ?? committed
        committedLength = event.seq + 1
      })
      watched.set(owner, () => { unobserve(); unguard() })
    }
    host.own(() => {
      for (const release of watched.values()) release()
      watched.clear()
    })
    host.own(sessions.onAttached((owner) => { attach(owner) }))
    host.own(sessions.onDetached((owner) => { watched.get(owner)?.(); watched.delete(owner) }))
    for (const owner of sessions.owners()) attach(owner)
  })
}
