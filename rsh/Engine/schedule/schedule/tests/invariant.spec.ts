import { afterEach, describe, expect, it } from 'vitest'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@redspark/rsh-session/native'
import { activeSessionInvariantFixture } from '../../../core/native-session-execution/tests/fixtures/active-session-invariants.ts'
import { registerInvariant } from '../src/invariant.ts'
import { ScheduleId } from '../src/domain.ts'
import type { ScheduleChange } from '../src/types.ts'

const close: Array<() => Promise<void>> = []
afterEach(async () => { for (const stop of close.splice(0)) await stop() })

const badHistory = { type: 'schedule/change', seq: SessionSeq(0), time: 1,
  data: { version: 9, operation: 'delete', id: 'parent' },
} as unknown as SessionEvent

function create(id: string): ScheduleChange {
  return {
    version: 1,
    operation: 'create',
    schedule: { id: ScheduleId(id), kind: 'after', prompt: 'check logs', afterSeconds: 1, scheduledAt: '2026-08-05T12:00:01.000Z' },
  }
}

async function start() {
  const fixture = await activeSessionInvariantFixture(registerInvariant)
  close.push(fixture.close)
  return fixture
}

describe('Schedule package invariant', () => {
  it('rejects invalid transitions and admits a batch with dependent valid transitions', async () => {
    const fixture = await start()
    await fixture.install()
    const session = await fixture.create('schedule-invariant')
    const id = ScheduleId('schedule-1')
    const dispatch = { version: 1, operation: 'dispatch', id } as const
    expect(() => session.append('schedule/change', dispatch)).toThrow(expect.objectContaining({ code: 'INVARIANT' }))
    session.appendBatch([{ type: 'schedule/change', data: create(id) }, { type: 'schedule/change', data: dispatch }])
    expect(session.seq).toBe(2)
  })

  it('requires a decision time for fixed-rate dispatch', async () => {
    const fixture = await start()
    await fixture.install()
    const session = await fixture.create('schedule-every-invariant')
    const id = ScheduleId('schedule-every')
    session.append('schedule/change', { version: 1, operation: 'create', schedule: {
      kind: 'every', id, prompt: 'check metrics', everySeconds: 300, scheduledAt: '2026-08-05T12:05:00.000Z',
    } })
    const dispatch = { version: 1, operation: 'dispatch', id } as const
    expect(() => session.append('schedule/change', dispatch)).toThrow(expect.objectContaining({ code: 'INVARIANT' }))
    session.append('schedule/change', { ...dispatch, acceptedAt: '2026-08-05T12:17:34.000Z' })
    expect(session.seq).toBe(2)
  })

  it('rejects malformed owned history already attached at installation', async () => {
    const fixture = await start()
    await fixture.attach(Session.create(SessionId('invalid-history'), [badHistory]))
    await expect(fixture.install()).rejects.toMatchObject({ code: 'INVARIANT' })
  })

  it('rejects malformed owned history during attachment', async () => {
    const fixture = await start()
    await fixture.install()
    await expect(fixture.attach(Session.create(SessionId('invalid-history'), [badHistory])))
      .rejects.toMatchObject({ errors: [expect.objectContaining({ code: 'INVARIANT' })] })
  })

  it('uses the inherited count of the attached fork before validating owned changes', async () => {
    const fixture = await start()
    const id = SessionId('schedule-fork')
    const child = Session.create(id, [badHistory], {
      version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: true, parentSession: SessionId('parent'),
    }, SessionLogOffset(1))
    await fixture.attach(child)
    const release = await fixture.install()
    child.append('schedule/change', create('child'))
    expect(child.seq).toBe(3)
    await release()
  })
})
