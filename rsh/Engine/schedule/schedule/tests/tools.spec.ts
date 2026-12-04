import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { createSchedule, deleteSchedule, listSchedules, type ScheduleCreateArgs, type ScheduleOperationOwner } from '../src/operations.ts'
import { runScheduleTransaction } from '../src/transaction.ts'

let sessionNumber = 0

async function harness(withPersistence = true) {
  const session = Session.create(SessionId(`schedule-operations-${++sessionNumber}`))
  const flushes = { count: 0, outcomes: [] as Array<'resolve' | 'reject' | Promise<'resolve' | 'reject'>> }
  const changes = { count: 0 }
  const owner: ScheduleOperationOwner = {
    key: session,
    inheritedEventCount: 0,
    isCurrent: () => true,
    async flush() {
      if (!withPersistence) throw new Error('no Session writer')
      flushes.count++
      if (await (flushes.outcomes.shift() ?? 'resolve') === 'reject') throw new Error('disk unavailable')
    },
    // Existing history read lets the tests supply invalid and unreadable logs.
    // oxlint-disable-next-line typescript/no-deprecated -- Test fixture injects exact committed history.
    async readEvents() { return session.snapshotEvents() },
    append(change) { session.append('schedule/change', change) },
    onDurableChange() { changes.count++ },
  }
  return { session, owner, flushes, changes }
}

function execute(
  test: Awaited<ReturnType<typeof harness>>,
  name: 'schedule_create' | 'schedule_list' | 'schedule_delete',
  args: ScheduleCreateArgs | { id: string } | Record<string, never>,
  signal = new AbortController().signal,
) {
  switch (name) {
    case 'schedule_create': return createSchedule(test.owner, args as ScheduleCreateArgs, signal)
    case 'schedule_list': return listSchedules(test.owner, signal)
    case 'schedule_delete': return deleteSchedule(test.owner, (args as { id: string }).id, signal)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-08-05T12:00:00.000Z'))
})
afterEach(() => { vi.useRealTimers() })

describe('Schedule operations', () => {
  it('rejects shape-known invalid create input before persistence', async () => {
    const test = await harness()
    expect(await execute(test, 'schedule_create', { prompt: ' ', after_seconds: 1 }))
      .toEqual({ code: 'invalid_prompt', message: 'prompt must be non-empty after trimming.' })
    expect(await execute(test, 'schedule_create', { prompt: 'x', after_seconds: 0 }))
      .toEqual({ code: 'invalid_rule', message: 'after_seconds must be a positive safe integer.' })
    expect(await execute(test, 'schedule_create', { prompt: 'x', after_seconds: 1.5 }))
      .toEqual({ code: 'invalid_rule', message: 'after_seconds must be a positive safe integer.' })
    expect(await execute(test, 'schedule_create', { prompt: 'x', after_seconds: 1, at: 'later' }))
      .toEqual({
        code: 'invalid_selector',
        message: 'schedule_create accepts exactly one of after_seconds, at, or every_seconds.',
      })
    expect(await execute(test, 'schedule_create', { prompt: 'x', every_seconds: 1.5 }))
      .toEqual({ code: 'invalid_rule', message: 'every_seconds must be a safe integer.' })
    expect(await execute(test, 'schedule_create', { prompt: 'x', every_seconds: 299 }))
      .toEqual({ code: 'frequency_too_high', message: 'every_seconds must be at least 300.' })
    expect(test.flushes.count).toBe(0)
    expect(test.session.snapshotEvents().filter(event => event.type === 'schedule/change')).toEqual([])
  })

  it('creates, lists, marks overdue, deletes, and never reuses an id', async () => {
    const test = await harness()
    expect(await execute(test, 'schedule_create', {
      prompt: '  check logs  ', after_seconds: 30,
    })).toEqual({
      id: 'schedule-1',
      kind: 'after',
      prompt: 'check logs',
      afterSeconds: 30,
      scheduledAt: '2026-08-05T12:00:30.000Z',
      state: 'scheduled',
      deliveryMode: 'session-local',
    })
    expect(test.flushes.count).toBe(2)
    expect(test.changes.count).toBe(2)

    vi.setSystemTime(new Date('2026-08-05T12:00:31.000Z'))
    expect(await execute(test, 'schedule_list', {})).toEqual([
      expect.objectContaining({ id: 'schedule-1', state: 'overdue' }),
    ])
    expect(test.flushes.count).toBe(3)
    expect(test.changes.count).toBe(3)

    expect(await execute(test, 'schedule_delete', { id: 'schedule-1' }))
      .toEqual({ id: 'schedule-1', deleted: true })
    expect(test.flushes.count).toBe(5)
    expect(test.changes.count).toBe(5)
    expect(await execute(test, 'schedule_delete', { id: 'schedule-1' }))
      .toEqual({ id: 'schedule-1', deleted: false, code: 'schedule_not_found' })
    expect(test.flushes.count).toBe(6)

    expect(await execute(test, 'schedule_create', { prompt: 'next', after_seconds: 1 }))
      .toMatchObject({ id: 'schedule-2' })
  })

  it('rejects an empty or padded delete id before persistence', async () => {
    const test = await harness()
    for (const id of ['', ' schedule-1']) {
      expect(await execute(test, 'schedule_delete', { id })).toEqual({
        code: 'invalid_rule',
        message: 'schedule_delete id must be non-empty without surrounding whitespace.',
      })
    }
    expect(test.flushes.count).toBe(0)
  })

  it('creates offset and explicit-zone at records without persisting their input interpretation', async () => {
    const test = await harness()
    expect(await execute(test, 'schedule_create', {
      prompt: 'join meeting', at: '2026-08-06T09:00:00+08:00',
    })).toEqual({
      id: 'schedule-1',
      kind: 'at',
      prompt: 'join meeting',
      scheduledAt: '2026-08-06T01:00:00.000Z',
      state: 'scheduled',
      deliveryMode: 'session-local',
    })
    expect(await execute(test, 'schedule_create', {
      prompt: 'local meeting',
      at: { date: '2026-08-07', time: '09:30:00', time_zone: 'Asia/Shanghai' },
    })).toMatchObject({
      id: 'schedule-2',
      kind: 'at',
      scheduledAt: '2026-08-07T01:30:00.000Z',
    })
    expect(await execute(test, 'schedule_list', {})).toEqual([
      expect.objectContaining({ id: 'schedule-1', kind: 'at' }),
      expect.objectContaining({ id: 'schedule-2', kind: 'at' }),
    ])
    const changes = test.session.snapshotEvents()
      .filter(event => event.type === 'schedule/change' && event.data.operation === 'create')
    expect(changes.map((change) => {
      if (change.type !== 'schedule/change' || change.data.operation !== 'create') {
        throw new Error('expected only Schedule create changes')
      }
      return change.data.schedule
    })).toEqual([
      {
        id: 'schedule-1',
        kind: 'at',
        prompt: 'join meeting',
        scheduledAt: '2026-08-06T01:00:00.000Z',
      },
      {
        id: 'schedule-2',
        kind: 'at',
        prompt: 'local meeting',
        scheduledAt: '2026-08-07T01:30:00.000Z',
      },
    ])
  })

  it('creates and lists a fixed-rate record', async () => {
    const test = await harness()
    expect(await execute(test, 'schedule_create', {
      prompt: '  check metrics  ', every_seconds: 300,
    })).toEqual({
      id: 'schedule-1',
      kind: 'every',
      prompt: 'check metrics',
      everySeconds: 300,
      scheduledAt: '2026-08-05T12:05:00.000Z',
      state: 'scheduled',
      deliveryMode: 'session-local',
    })
    vi.setSystemTime(new Date('2026-08-05T12:06:00.000Z'))
    expect(await execute(test, 'schedule_list', {})).toEqual([
      expect.objectContaining({
        id: 'schedule-1',
        kind: 'every',
        everySeconds: 300,
        state: 'overdue',
      }),
    ])
  })

  it('returns stable at validation errors after persistence preflight', async () => {
    const test = await harness()
    expect(await execute(test, 'schedule_create', {
      prompt: 'bad instant', at: '2026-08-06T09:00:00',
    })).toEqual({
      code: 'invalid_rule',
      message: 'at must use YYYY-MM-DDTHH:mm:ss with optional 1-3 digit fractional seconds and an explicit Z or numeric offset.',
    })
    expect(await execute(test, 'schedule_create', {
      prompt: 'bad zone', at: { date: '2026-08-06', time: '09:00:00', time_zone: 'CST' },
    })).toEqual({
      code: 'invalid_time_zone',
      message: 'time_zone must be UTC or a valid IANA Area/Location name.',
    })
    expect(await execute(test, 'schedule_create', {
      prompt: 'past', at: '2026-08-05T12:00:00Z',
    })).toEqual({
      code: 'not_future',
      message: 'The scheduled time must be strictly in the future.',
    })
    expect(test.flushes.count).toBe(3)
    expect(test.session.snapshotEvents().filter(event => event.type === 'schedule/change')).toEqual([])
  })

  it('returns a range error only after the create preflight', async () => {
    const test = await harness()
    expect(await execute(test, 'schedule_create', {
      prompt: 'far future', after_seconds: Number.MAX_SAFE_INTEGER,
    })).toEqual({
      code: 'time_out_of_range',
      message: 'The scheduled time must be representable as a four-digit-year RFC 3339 UTC instant.',
    })
    expect(test.flushes.count).toBe(1)
    expect(test.session.snapshotEvents().filter(event => event.type === 'schedule/change')).toEqual([])

    const internal = await harness()
    const now = vi.spyOn(Date, 'now').mockImplementationOnce(() => { throw new Error('clock unavailable') })
    expect(await execute(internal, 'schedule_create', { prompt: 'clock', after_seconds: 1 }))
      .toEqual({ code: 'internal_error', message: 'The schedule operation failed.' })
    now.mockRestore()
  })

  it('treats missing persistence as uncertainty rather than a successful no-op', async () => {
    const test = await harness(false)
    expect(await execute(test, 'schedule_list', {})).toEqual({
      code: 'persistence_uncertain',
      message: 'Schedule persistence is uncertain; retry with schedule_list before relying on this result.',
      operation: 'list',
    })
  })
})

describe('Schedule persistence failure boundaries', () => {
  it('does not fold an unconfirmed corrupt live suffix before preflight succeeds', async () => {
    const test = await harness()
    Object.defineProperty(test.session, 'snapshotEvents', {
      configurable: true,
      value: () => [{
        type: 'schedule/change',
        seq: 0,
        time: Date.now(),
        data: { version: 2, operation: 'create', schedule: {} },
      }],
    })
    test.flushes.outcomes.push('reject', 'resolve')
    expect(await execute(test, 'schedule_list', {})).toMatchObject({
      code: 'persistence_uncertain', operation: 'list',
    })
    expect(await execute(test, 'schedule_list', {})).toEqual({
      code: 'corrupt_schedule_log', message: 'The session schedule log is corrupt.',
    })
  })

  it('reports a create barrier rejection with the known appended id and recovers on list preflight', async () => {
    const test = await harness()
    test.flushes.outcomes.push('resolve', 'reject', 'resolve')
    expect(await execute(test, 'schedule_create', { prompt: 'persist me', after_seconds: 10 }))
      .toEqual({
        code: 'persistence_uncertain',
        message: 'Schedule persistence is uncertain; retry with schedule_list before relying on this result.',
        operation: 'create',
        id: 'schedule-1',
      })
    expect(test.changes.count).toBe(1)
    expect(await execute(test, 'schedule_list', {})).toEqual([
      expect.objectContaining({ id: 'schedule-1' }),
    ])
    expect(test.changes.count).toBe(2)
  })

  it('serializes concurrent management transactions across both persistence barriers', async () => {
    const test = await harness()
    let releaseCreatePreflight: (() => void) | undefined
    const createPreflight = new Promise<'resolve'>((resolve) => {
      releaseCreatePreflight = () => { resolve('resolve') }
    })
    test.flushes.outcomes.push(createPreflight, 'reject', 'resolve')

    const creating = execute(test, 'schedule_create', { prompt: 'persist me', after_seconds: 10 })
    await vi.waitFor(() => { expect(test.flushes.count).toBe(1) })
    const listing = execute(test, 'schedule_list', {})
    await Promise.resolve()
    expect(test.flushes.count).toBe(1)

    if (releaseCreatePreflight === undefined) throw new Error('missing create preflight release')
    releaseCreatePreflight()
    expect(await creating).toMatchObject({
      code: 'persistence_uncertain', operation: 'create', id: 'schedule-1',
    })
    expect(await listing).toEqual([
      expect.objectContaining({ id: 'schedule-1', prompt: 'persist me' }),
    ])
    expect(test.flushes.count).toBe(3)
  })

  it('does not persist a create cancelled while it waits in the Schedule FIFO', async () => {
    const test = await harness()
    let releaseOwner: (() => void) | undefined
    let markOwnerStarted: (() => void) | undefined
    const ownerStarted = new Promise<void>((resolve) => {
      markOwnerStarted = resolve
    })
    const owner = runScheduleTransaction(test.owner.key, async () => {
      markOwnerStarted?.()
      await new Promise<void>((resolve) => { releaseOwner = resolve })
    })
    await ownerStarted

    const controller = new AbortController()
    const creating = execute(test, 'schedule_create', {
      prompt: 'cancelled before its turn', after_seconds: 1,
    }, controller.signal)
    await Promise.resolve()
    controller.abort()
    if (releaseOwner === undefined) throw new Error('missing owner transaction release')
    releaseOwner()
    await owner

    await expect(creating).resolves.toMatchObject({ code: 'internal_error' })
    expect(test.flushes.count).toBe(0)
    expect(test.session.snapshotEvents().filter(event => event.type === 'schedule/change')).toEqual([])
  })

  it('does not persist a create cancelled during its first preflight', async () => {
    const test = await harness()
    let releaseCreate: (() => void) | undefined
    const blockedCreate = new Promise<'resolve'>((resolve) => {
      releaseCreate = () => { resolve('resolve') }
    })
    test.flushes.outcomes.push(blockedCreate)
    const controller = new AbortController()
    const creating = execute(test, 'schedule_create', {
      prompt: 'cancelled during preflight', after_seconds: 1,
    }, controller.signal)
    await vi.waitFor(() => { expect(test.flushes.count).toBe(1) })
    controller.abort()
    if (releaseCreate === undefined) throw new Error('missing create preflight release')
    releaseCreate()

    await expect(creating).resolves.toMatchObject({ code: 'internal_error' })
    expect(test.flushes.count).toBe(1)
    expect(test.session.snapshotEvents().filter(event => event.type === 'schedule/change')).toEqual([])
  })

  it('does not persist a delete cancelled during its first preflight', async () => {
    const test = await harness()
    await execute(test, 'schedule_create', { prompt: 'keep me', after_seconds: 60 })
    let releaseDelete: (() => void) | undefined
    const blockedDelete = new Promise<'resolve'>((resolve) => {
      releaseDelete = () => { resolve('resolve') }
    })
    test.flushes.outcomes.push(blockedDelete)
    const controller = new AbortController()
    const deleting = execute(test, 'schedule_delete', { id: 'schedule-1' }, controller.signal)
    await vi.waitFor(() => { expect(test.flushes.count).toBe(3) })
    controller.abort()
    if (releaseDelete === undefined) throw new Error('missing delete preflight release')
    releaseDelete()

    await expect(deleting).resolves.toMatchObject({ code: 'internal_error' })
    expect(test.flushes.count).toBe(3)
    expect(test.session.snapshotEvents().filter(event => event.type === 'schedule/change'))
      .toHaveLength(1)
    expect(await execute(test, 'schedule_list', {}))
      .toEqual([expect.objectContaining({ id: 'schedule-1' })])
  })

  it('returns uncertainty before create or delete reads when their preflight rejects', async () => {
    const createTest = await harness()
    createTest.flushes.outcomes.push('reject')
    expect(await execute(createTest, 'schedule_create', { prompt: 'later', after_seconds: 1 }))
      .toMatchObject({ code: 'persistence_uncertain', operation: 'create' })
    expect(createTest.session.snapshotEvents().filter(event => event.type === 'schedule/change')).toEqual([])

    const deleteTest = await harness()
    await execute(deleteTest, 'schedule_create', { prompt: 'keep', after_seconds: 1 })
    deleteTest.flushes.outcomes.push('reject')
    expect(await execute(deleteTest, 'schedule_delete', { id: 'schedule-1' }))
      .toMatchObject({ code: 'persistence_uncertain', operation: 'delete', id: 'schedule-1' })
    expect(deleteTest.session.snapshotEvents().at(-1)?.data).toMatchObject({ operation: 'create' })
  })

  it('maps corrupt and unreadable folds for create, list, and delete', async () => {
    const corrupt = await harness()
    Object.defineProperty(corrupt.session, 'snapshotEvents', {
      configurable: true,
      value: () => [{
        type: 'schedule/change', seq: 0, time: Date.now(),
        data: { version: 9, operation: 'delete', id: 'schedule-1' },
      }],
    })
    expect(await execute(corrupt, 'schedule_create', { prompt: 'x', after_seconds: 1 }))
      .toMatchObject({ code: 'corrupt_schedule_log' })
    expect(await execute(corrupt, 'schedule_delete', { id: 'schedule-1' }))
      .toMatchObject({ code: 'corrupt_schedule_log' })

    const unreadable = await harness()
    Object.defineProperty(unreadable.session, 'snapshotEvents', {
      configurable: true,
      value: () => { throw 'unreadable log' },
    })
    expect(await execute(unreadable, 'schedule_list', {}))
      .toEqual({ code: 'internal_error', message: 'The schedule operation failed.' })
  })

  it('reports a delete barrier rejection and lets the next preflight clarify the terminal record', async () => {
    const test = await harness()
    await execute(test, 'schedule_create', { prompt: 'delete me', after_seconds: 10 })
    test.flushes.outcomes.push('resolve', 'reject', 'resolve')
    expect(await execute(test, 'schedule_delete', { id: 'schedule-1' })).toMatchObject({
      code: 'persistence_uncertain', operation: 'delete', id: 'schedule-1',
    })
    expect(await execute(test, 'schedule_list', {})).toEqual([])
  })

  it('contains a create append failure after a successful preflight', async () => {
    const test = await harness()
    const stop = test.session.onBeforeAppend(() => { throw new Error('append denied') })
    try {
      expect(await execute(test, 'schedule_create', { prompt: 'x', after_seconds: 1 }))
        .toEqual({ code: 'internal_error', message: 'The schedule operation failed.' })
    } finally { stop() }
  })

  it('contains a delete append failure after a successful preflight', async () => {
    const test = await harness()
    await execute(test, 'schedule_create', { prompt: 'x', after_seconds: 1 })
    const stop = test.session.onBeforeAppend((event) => {
      if (event.type === 'schedule/change' && event.data.operation === 'delete') throw new Error('append denied')
    })
    expect(await execute(test, 'schedule_delete', { id: 'schedule-1' }))
      .toEqual({ code: 'internal_error', message: 'The schedule operation failed.' })
    stop()
  })
})
