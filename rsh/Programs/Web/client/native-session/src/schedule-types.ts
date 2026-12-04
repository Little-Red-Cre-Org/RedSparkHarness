/** Browser-safe schedule rows and change frames shared with the Native Host. */
import type { SessionId } from '@redspark/rsh-session/types'

/** One pending scheduled plan without its prompt or captured execution configuration. */
export interface NativeScheduledJob {
  readonly id: string
  readonly sessionId: SessionId
  readonly title: string
  readonly state: 'active' | 'paused' | 'failed' | 'completed'
  readonly schedule: string
  readonly timeZone: string
  readonly nextRunAt?: number
  readonly lastRunAt?: number
  readonly calendar?: 'daily' | 'weekdays' | 'weekly' | undefined
  readonly revision?: number | undefined
  readonly lastRunState?: NativeScheduleRun['state'] | undefined
  readonly delivery?: 'agent' | 'reminder' | undefined
  /**
   * Producer that owns the plan; omitted for durable rows written before the
   * field existed. A `goal` plan can only be resumed inside an explicit human
   * turn, so a list screen must not offer that control for one.
   */
  readonly kind?: 'goal' | 'scheduled' | undefined
  /**
   * Whether this connection can change the plan right now.
   *
   * Changing a plan needs its owning Session to be live: ownership is resolved
   * from the Host's active-owner registry, and a closed Session has no entry.
   * The Host therefore reports controllability rather than letting a caller
   * discover it by failing, so a list can hide a control it cannot honour.
   */
  readonly controllable: boolean
}

/** Explicit scheduling settings supplied by the task editor. */
export interface NativeScheduleDraft {
  readonly title: string
  readonly prompt: string
  readonly at: string
  readonly endAt?: string | undefined
  readonly everySeconds?: number | undefined
  readonly calendar?: 'daily' | 'weekdays' | 'weekly' | undefined
  readonly delivery?: 'agent' | 'reminder' | undefined
  readonly selection?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string | undefined } | undefined
}

/** One retained run, including its link to the result conversation. */
export interface NativeScheduleRun {
  readonly id: string
  readonly startedAt: number
  readonly finishedAt: number | null
  readonly state: 'running' | 'completed' | 'failed' | 'blocked' | 'interrupted'
  readonly sessionId: SessionId | null
  readonly detail: string
}

/** An exact task's settings and retained history. */
export interface NativeScheduleDetail {
  readonly draft: NativeScheduleDraft
  readonly revision: number
  readonly runs: readonly NativeScheduleRun[]
}

/** Workspace choices and scheduler options available to the task editor. */
export interface NativeScheduleOptions {
  readonly minEverySeconds: number
  readonly modelOverrides: boolean
  readonly owners: readonly { readonly id: SessionId; readonly workspace: string }[]
}

/** Full baseline or one committed change to the schedule list. */
export type NativeScheduleFrame =
  | { readonly type: 'baseline'; readonly jobs: readonly NativeScheduledJob[] }
  | { readonly type: 'upsert'; readonly job: NativeScheduledJob }
  | { readonly type: 'remove'; readonly id: string }
