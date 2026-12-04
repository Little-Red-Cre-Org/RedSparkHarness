import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { GoalId, type GoalSnapshotChangeMeta } from '../src/index.ts'
import { activeSessionInvariantFixture } from '../../../core/native-session-execution/tests/fixtures/active-session-invariants.ts'
import { registerInvariant } from '../src/invariant.ts'

const change: GoalSnapshotChangeMeta = {
  kind: 'goal/change',
  version: 1,
  operation: 'create',
  goal: {
    id: GoalId('goal-invariant'),
    revision: 1,
    objective: 'check the stream',
    phase: 'active',
    maxGoalRounds: 2,
  },
  roundsStarted: 0,
  createdAt: 1,
  updatedAt: 1,
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
})

async function mount(sessionFirst = false) {
  const fixture = await activeSessionInvariantFixture(registerInvariant)
  cleanups.push(fixture.close)
  if (!sessionFirst) await fixture.install()
  return { ...fixture, session: await fixture.create('goal-invariant-fixture') }
}

describe('goal stream invariants', () => {
  it('accepts canonical goal snapshots and sequential admitted rounds', async () => {
    const { session } = await mount()
    session.append('goal/change', change)
    session.append('turn/start', { turn: 1 })
    expect(() => {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'continue' }],
        source: { kind: 'goal', goalId: change.goal.id, revision: 1, round: 1 },
      }), { surfaceOp: 'append' })
    }).not.toThrow()
  })

  it('rejects a malformed goal change before committing it and keeps the fold reusable', async () => {
    const { session } = await mount()
    expect(() => {
      session.append('goal/change', { ...change, extra: true } as never)
    }).toThrow(expect.objectContaining({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-goal',
    }))
    expect(session.seq).toBe(0)
    expect(() => {
      session.append('goal/change', change)
    }).not.toThrow()
  })

  it('reconstructs an existing durable goal before checking later rounds', async () => {
    const { session, install } = await mount(true)
    session.append('goal/change', change)
    await install()
    session.append('turn/start', { turn: 1 })
    expect(() => {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'continue after load' }],
        source: { kind: 'goal', goalId: change.goal.id, revision: 1, round: 1 },
      }), { surfaceOp: 'append' })
    }).not.toThrow()
  })
})
