/** Parent-owned workflow activity projected from durable run and member records. */
import type { SessionEvent } from '@redspark/rsh-session/types'
import type {} from '@redspark/rsh-tool-workflow/types'
import type { NativeContextActivity } from '@redspark/rsh-client-native-session/list-types'

type Workflow = NonNullable<NativeContextActivity['workflow']>
type Member = { readonly data: SessionEvent<'tool-workflow/agent-start'>['data']; readonly workflow: Workflow }
type Owner = { readonly turn: number; readonly step?: number }
type Run = { readonly owner: Owner | undefined; readonly workflow?: Workflow; readonly members: Map<number, Member> }

/** Retains workflow identities across the boundaries of a paged activity read. */
export class ContextWorkflow {
  readonly #runs = new Map<SessionEvent<'tool-workflow/run-start'>['data']['runId'], Run>()
  #owner: Owner | undefined

  #interrupt(run: Run): void {
    if (run.workflow !== undefined) run.workflow.status = 'interrupted'
    for (const member of run.members.values()) member.workflow.status = 'interrupted'
  }

  /**
   * Observe one parent-owned event in ascending Session order.
   * @param event - a durable Session record.
   * @param textLimit - maximum textual preview length, in code units.
   * @returns a workflow activity row when the record describes a run or its member.
   */
  observe(event: SessionEvent, textLimit: number): NativeContextActivity | undefined {
    switch (event.type) {
      case 'turn/start':
        this.#owner = { turn: event.data.turn }
        return undefined
      case 'step/start':
        this.#owner = { turn: event.data.turn, step: event.data.step }
        return undefined
      case 'step/end':
      case 'turn/end': {
        const matches = (owner: Owner | undefined): boolean => owner?.turn === event.data.turn
          && (event.type === 'turn/end' || owner.step === event.data.step)
        if (matches(this.#owner)) this.#owner = event.type === 'step/end' ? { turn: event.data.turn } : undefined
        for (const [runId, run] of this.#runs) {
          if (matches(run.owner)) {
            this.#interrupt(run)
            this.#runs.delete(runId)
          }
        }
        return undefined
      }
      case 'tool-workflow/run-start': {
        const { runId } = event.data
        const name = event.data.name.slice(0, textLimit)
        const workflow: Workflow = { runId, name, status: 'started' }
        this.#runs.set(runId, { owner: this.#owner, workflow, members: new Map() })
        return { seq: event.seq, time: event.time, kind: 'agent', label: name, workflow }
      }
      case 'tool-workflow/agent-start': {
        const { runId, seq, label, childId, phase } = event.data
        const run = this.#runs.get(runId) ?? { owner: this.#owner, members: new Map<number, Member>() }
        const workflow: Workflow = { runId, name: run.workflow?.name, member: seq, phase: phase?.slice(0, textLimit), status: 'dispatched' }
        run.members.set(seq, { data: event.data, workflow })
        this.#runs.set(runId, run)
        return { seq: event.seq, time: event.time, kind: 'task', label: label.slice(0, textLimit), target: childId, delegated: true, workflow }
      }
      case 'tool-workflow/agent-end': {
        const { runId, seq, outcome } = event.data
        const run = this.#runs.get(runId)
        const member = run?.members.get(seq)
        run?.members.delete(seq)
        return { seq: event.seq, time: event.time, kind: 'task', label: member?.data.label.slice(0, textLimit) ?? event.type,
          target: member?.data.childId,
          workflow: { runId, name: run?.workflow?.name, member: seq, phase: member?.workflow.phase, status: outcome } }
      }
      case 'tool-workflow/run-end': {
        const { runId, stopReason } = event.data
        const run = this.#runs.get(runId)
        const name = run?.workflow?.name
        for (const member of run?.members.values() ?? []) member.workflow.status = 'interrupted'
        this.#runs.delete(runId)
        return { seq: event.seq, time: event.time, kind: 'agent', label: name ?? event.type,
          workflow: { runId, name, status: stopReason === 'error' ? 'failed' : stopReason } }
      }
      default:
        // Other event owners provide their own diagnostic rows.
        return undefined
    }
  }
}
