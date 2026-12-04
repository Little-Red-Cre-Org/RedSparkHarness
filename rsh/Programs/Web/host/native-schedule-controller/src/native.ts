/** Authenticated schedule catalog and management over the Native task scheduler. */
import { z } from 'zod'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-client-connection/native-host'
import type { NativeTaskSchedulerOperations } from '@redspark/rsh-task-scheduler/native'
import type { NativeWebSessionService } from '@redspark/rsh-native-web-session-controller/native'
import type { NativeScheduleFrame, NativeScheduledJob } from '@redspark/rsh-client-native-session/schedule-types'

const emptyRequest = z.strictObject({})
/** One plan identity for a pause, resume, or delete. */
const scheduleChange = z.strictObject({ id: z.string().min(1) })
const scheduleDraft = z.strictObject({
  title: z.string().trim().min(1).max(200), prompt: z.string().trim().min(1).max(32000),
  at: z.iso.datetime({ offset: true }), endAt: z.iso.datetime({ offset: true }).optional(),
  everySeconds: z.number().int().positive().optional(), calendar: z.enum(['daily', 'weekdays', 'weekly']).optional(),
  delivery: z.enum(['agent', 'reminder']).optional(),
  selection: z.strictObject({
    provider: z.string().min(1), model: z.string().min(1), reasoningEffort: z.string().min(1).optional(),
  }).optional(),
})
const createRequest = z.strictObject({ owner: z.string().min(1), draft: scheduleDraft })
const editRequest = z.strictObject({ id: z.string().min(1), revision: z.number().int().nonnegative(), draft: scheduleDraft })
const runRequest = z.strictObject({ id: z.string().min(1), runId: z.string().min(1) })
const scheduleEndpoints = new Set([
  'schedules/list', 'schedules/pause', 'schedules/resume', 'schedules/delete',
  'schedules/options', 'schedules/detail', 'schedules/create', 'schedules/edit', 'schedules/open-run',
])

function sameJob(left: NativeScheduledJob, right: NativeScheduledJob): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

class NativeScheduleFeed implements AsyncIterator<NativeScheduleFrame> {
  private readonly unsubscribe: () => void
  private jobs: readonly NativeScheduledJob[] = []
  private readonly queued: NativeScheduleFrame[] = []
  private initial = true
  private changed = false
  private stopped = false
  private wake: (() => void) | undefined
  constructor(
    private readonly project: () => Promise<readonly NativeScheduledJob[]>,
    private readonly signal: AbortSignal,
    onSchedulesChanged: (listener: () => void) => () => void,
  ) {
    this.unsubscribe = onSchedulesChanged(() => {
      this.changed = true
      this.wake?.()
      this.wake = undefined
    })
    signal.addEventListener('abort', this.close, { once: true })
    if (signal.aborted) this.close()
  }

  async next(): Promise<IteratorResult<NativeScheduleFrame>> {
    if (this.initial) {
      this.initial = false
      if (!this.stopped) this.jobs = await this.project()
      return this.stopped ? { done: true, value: undefined } : { done: false, value: { type: 'baseline', jobs: this.jobs } }
    }
    while (!this.stopped) {
      const queued = this.queued.shift()
      if (queued !== undefined) return { done: false, value: queued }
      if (!this.changed) {
        await new Promise<void>((resolve) => { this.wake = resolve })
        continue
      }
      this.changed = false
      this.queued.push(...this.diff(await this.project()))
    }
    return { done: true, value: undefined }
  }

  return(): Promise<IteratorResult<NativeScheduleFrame>> {
    this.close()
    return Promise.resolve({ done: true, value: undefined })
  }

  close = (): void => {
    if (this.stopped) return
    this.stopped = true
    this.unsubscribe()
    this.signal.removeEventListener('abort', this.close)
    this.wake?.()
    this.wake = undefined
  }

  private diff(current: readonly NativeScheduledJob[]): NativeScheduleFrame[] {
    const previousById = new Map(this.jobs.map(job => [job.id, job]))
    const currentById = new Map(current.map(job => [job.id, job]))
    const frames: NativeScheduleFrame[] = []
    for (const job of current) {
      const previous = previousById.get(job.id)
      if (previous === undefined || !sameJob(previous, job)) frames.push({ type: 'upsert', job })
    }
    for (const job of this.jobs) if (!currentById.has(job.id)) frames.push({ type: 'remove', id: job.id })
    this.jobs = current
    return frames
  }
}

class NativeScheduleController {
  constructor(private readonly scheduler: NativeTaskSchedulerOperations,
    private readonly sessions: Pick<NativeWebSessionService, 'scheduledTaskOwners' | 'withInteractiveRoot' | 'linkScheduledReceipt'>,
    private readonly lifetime: AbortSignal) {}

  private async project(signal: AbortSignal): Promise<readonly NativeScheduledJob[]> {
    const plans = this.scheduler.listSchedules()
    if (plans.length === 0) return []
    const ids = new Set(plans.map(plan => plan.sessionId))
    const owners = new Set((await this.sessions.scheduledTaskOwners(signal, ids)).map(owner => owner.id))
    return plans.map(view => ({
      ...view,
      controllable: owners.has(view.sessionId),
    }))
  }

  async handle(endpoint: string, payload: unknown, signal: AbortSignal) {
    try {
      signal.throwIfAborted()
      if (endpoint === 'schedules/list') {
        emptyRequest.parse(payload)
        return { ok: true as const, value: await this.project(signal) }
      }
      if (endpoint === 'schedules/options' || endpoint === 'schedules/detail'
        || endpoint === 'schedules/create' || endpoint === 'schedules/edit'
        || endpoint === 'schedules/open-run') return await this.manage(endpoint, payload, signal)
      const change = scheduleChange.parse(payload)
      return await this.change(endpoint, change.id, signal)
    } catch {
      signal.throwIfAborted()
      return { ok: false as const, error: {
        code: 'native/schedules', message: 'Schedule request failed.', details: {},
      } }
    }
  }

  private async manage(endpoint: string, payload: unknown, signal: AbortSignal) {
    try {
      if (endpoint === 'schedules/options') {
        emptyRequest.parse(payload)
        const owners = await this.sessions.scheduledTaskOwners(signal)
        return { ok: true as const, value: { ...this.scheduler.managementOptions(), owners } }
      }
      if (endpoint === 'schedules/create') {
        const request = createRequest.parse(payload)
        const candidate = (await this.sessions.scheduledTaskOwners(signal)).find(owner => owner.id === request.owner)
        if (candidate === undefined) throw new Error('Choose an available workspace conversation before creating a task.')
        const task = await this.sessions.withInteractiveRoot(candidate.id,
          (owner, accepted) => this.scheduler.saveManaged(owner, request.draft, undefined, accepted), signal)
        return { ok: true as const, value: { id: task.id } }
      }
      const edit = endpoint === 'schedules/edit' ? editRequest.parse(payload) : undefined
      const openRun = endpoint === 'schedules/open-run' ? runRequest.parse(payload) : undefined
      const { id } = edit ?? openRun ?? scheduleChange.parse(payload)
      const plan = this.scheduler.listSchedules().find(candidate => candidate.id === id)
      if (plan === undefined) throw new Error('Task no longer exists.')
      return await this.sessions.withInteractiveRoot(plan.sessionId, async (owner, accepted) => {
        const task = this.scheduler.list(owner).find(candidate => candidate.id === id)
        if (task === undefined) throw new Error('Task no longer exists.')
        if (edit !== undefined) {
          const saved = await this.scheduler.saveManaged(owner, edit.draft, { id: task.id, revision: edit.revision }, accepted)
          return { ok: true as const, value: { id: saved.id } }
        }
        if (openRun !== undefined) {
          const run = this.scheduler.history(owner, task.id).find(receipt => receipt.id === openRun.runId)
          if (run === undefined || run.state === 'running' || run.sessionId === null) {
            throw new Error('The scheduled run conversation is unavailable.')
          }
          const sessionId = run.sessionId as typeof plan.sessionId
          await this.sessions.linkScheduledReceipt(owner, sessionId, accepted)
          return { ok: true as const, value: { sessionId } }
        }
        const { title, prompt, at, endAt, everySeconds, calendar, delivery, selection } = task
        const runs = this.scheduler.history(owner, task.id).map(run => ({
          id: run.id, startedAt: run.startedAt, finishedAt: run.finishedAt, state: run.state, detail: run.detail,
          sessionId: run.sessionId,
        }))
        const draft = { title, prompt, at, endAt, everySeconds, calendar, delivery: delivery ?? plan.delivery, selection }
        return { ok: true as const, value: { draft, revision: task.revision ?? 0, runs } }
      }, signal)
    } catch (error) {
      signal.throwIfAborted()
      return { ok: false as const, error: { code: 'native/schedules',
        message: error instanceof z.ZodError ? 'Check the task name, instructions, and timing.'
          : error instanceof Error ? error.message : 'Schedule request failed.', details: {} } }
    }
  }

  /**
   * Apply one pause/resume/delete through the scheduler's own state machine.
   *
   * The durability rules live in the store (frozen remaining delay on pause,
   * end-window refusal on resume), so this must not re-implement them. It only
   * resolves which active owner may perform the change.
   *
   * Deleting an already-absent plan is reported as success: a second click on a
   * row that is already gone has achieved what the user asked for, and turning
   * that into an error surfaces a scary failure for a no-op.
   */
  private async change(endpoint: string, id: string, signal: AbortSignal) {
    const action = endpoint === 'schedules/pause' ? 'paused'
      : endpoint === 'schedules/resume' ? 'active' : 'deleted'
    const target = this.scheduler.listSchedules().find(view => view.id === id)
    if (target === undefined && action === 'deleted') {
      return { ok: true as const, value: await this.project(signal) }
    }
    if (target === undefined) {
      return { ok: false as const, error: {
        code: 'native/schedules', message: 'That scheduled plan no longer exists.', details: {},
      } }
    }
    try {
      await this.sessions.withInteractiveRoot(target.sessionId,
        (owner, accepted) => this.scheduler.change(owner, id as Parameters<typeof this.scheduler.change>[1], action, accepted), signal)
      return { ok: true as const, value: await this.project(signal) }
    } catch (error) {
      signal.throwIfAborted()
      // A goal plan can only be resumed from inside an explicit human turn, and
      // a resumed window can overrun its end time. Both are real refusals, so
      // the message is surfaced rather than flattened.
      return { ok: false as const, error: {
        code: 'native/schedules',
        message: error instanceof Error ? error.message : 'Schedule request failed.',
        details: {},
      } }
    }
  }

  async follow(request: Request): Promise<Response> {
    try { emptyRequest.parse(await request.json()) }
    catch { return new Response(null, { status: 400 }) }
    const signal = AbortSignal.any([request.signal, this.lifetime])
    const iterator = new NativeScheduleFeed(() => this.project(signal), signal,
      listener => this.scheduler.onSchedulesChanged(listener))
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await iterator.next()
          if (next.done) controller.close()
          else controller.enqueue(encoder.encode(`data: ${JSON.stringify(next.value)}\n\n`))
        } catch (error) {
          iterator.close()
          controller.error(error)
        }
      },
      cancel() { void iterator.return() },
    }, { highWaterMark: 0 })
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
  }
}

/** Native Web schedule endpoint Consumer over the existing scheduler and Connection. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-native-schedule-controller',
  targets: ['host'],
  requires: ['hostConnection', 'taskScheduler', 'nativeWebSession'],
  optional: [],
  provides: [],
  resolve() {
    return (context) => {
      const controller = new NativeScheduleController(context.require('taskScheduler'), context.require('nativeWebSession'), context.signal)
      context.own(context.require('hostConnection').rpc.intercept('/api', endpoint => scheduleEndpoints.has(endpoint),
        (endpoint, payload, signal) => controller.handle(endpoint, payload, signal)))
      context.own(context.require('hostConnection').fetch.register({ path: '/api/schedules/follow', methods: ['POST'],
        requestBody: 'buffered', fetch: request => controller.follow(request) }))
    }
  },
}
