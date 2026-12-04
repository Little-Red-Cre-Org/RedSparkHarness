import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { GoalId, type GoalSnapshotChangeMeta, type GoalView } from '@redspark/rsh-goal/native'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { activeSessionInvariantFixture } from '../../../core/native-session-execution/tests/fixtures/active-session-invariants.ts'
import { registerInvariant } from '../src/invariant.ts'
import { renderGoalRoundPrompt } from '../src/index.ts'

const change: GoalSnapshotChangeMeta = {
  kind: 'goal/change',
  version: 1,
  operation: 'create',
  goal: {
    id: GoalId('goal-round-driver-invariant'),
    revision: 1,
    objective: 'verify every continuation prompt',
    phase: 'active',
    maxGoalRounds: 2,
  },
  roundsStarted: 0,
  createdAt: 1,
  updatedAt: 1,
}

function view(roundsStarted: number): GoalView {
  return { ...change.goal, roundsStarted, createdAt: 1, updatedAt: 1, activation: 'armed' }
}

function appendChange(session: Session): void {
  session.append('goal/change', change)
}

function appendRound(session: Session, turn: number, content = renderGoalRoundPrompt(view(turn - 2), turn - 1)): void {
  const source = { kind: 'goal', goalId: change.goal.id, revision: 1, round: turn - 1 } as const
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    content, source,
  }), { surfaceOp: 'append' })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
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

describe('goal-round-driver prompt invariants', () => {
  it('reconstructs existing rounds and accepts the next canonical prompt', async () => {
    const { install, session } = await mount(true)
    appendChange(session)
    appendRound(session, 2)

    await install()

    expect(() => { appendRound(session, 3) }).not.toThrow()

    const userSource = { kind: 'user' } as const
    session.append('turn/start', { turn: 4 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'ordinary human message' }],
      source: userSource,
    }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })

    const stateSource = {
      kind: 'goal', goalId: change.goal.id, revision: change.goal.revision, round: 0,
    } as never
    session.append('turn/start', { turn: 5 })
    expect(() => {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'round zero is not a driver continuation' }],
        source: stateSource,
      }), { surfaceOp: 'append' })
    }).not.toThrow()
  })

  it('rejects a continuation whose content differs from the package renderer', async () => {
    const { session } = await mount()
    appendChange(session)

    expect(() => {
      appendRound(session, 2, [{ type: 'text', text: 'counterfeit continuation' }])
    }).toThrow(expect.objectContaining({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-goal-round-driver',
    }))
  })

  it('rejects a goal round without a reconstructable active goal', async () => {
    const { session } = await mount()
    const source = { kind: 'goal', goalId: change.goal.id, revision: 1, round: 1 } as const
    session.append('turn/start', { turn: 1 })

    expect(() => {
      session.append('user/message', createUserMessage({
        content: renderGoalRoundPrompt(view(0), 1),
        source,
      }), { surfaceOp: 'append' })
    }).toThrow(expect.objectContaining({
      packageName: '@redspark/rsh-goal-round-driver',
    }))
  })

  it('attributes an invalid durable prefix during late loading', async () => {
    const { install, session } = await mount(true)
    session.append('goal/change', { ...change, extra: true } as never)
    appendRound(session, 2)
    await expect(install()).rejects.toMatchObject({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-goal-round-driver',
    })
  })

  it('rejects a counterfeit round when attaching a restored Session', async () => {
    const { attach } = await mount()
    const restored = Session.create(SessionId('restored-counterfeit'))
    appendChange(restored)
    appendRound(restored, 2, [{ type: 'text', text: 'counterfeit continuation' }])
    await expect(attach(restored)).rejects.toMatchObject({
      errors: [expect.objectContaining({ code: 'INVARIANT', packageName: '@redspark/rsh-goal-round-driver' })],
    })
  })

  it('removes the append guard when diagnostic registration is released', async () => {
    const { session, install } = await mount(true)
    appendChange(session)
    const release = await install()
    await release()
    expect(() => { appendRound(session, 2, [{ type: 'text', text: 'counterfeit continuation' }]) }).not.toThrow()
  })


  it('checks a round against the Goal creation in the same atomic append', async () => {
    const { session } = await mount()
    const source = { kind: 'goal', goalId: change.goal.id, revision: 1, round: 1 } as const
    const canonical = createUserMessage({ content: renderGoalRoundPrompt(view(0), 1), source })
    const counterfeit = createUserMessage({ content: [{ type: 'text', text: 'counterfeit continuation' }], source })
    const bundle = (message: typeof canonical) => [
      { type: 'goal/change', data: change },
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: message, opts: { surfaceOp: 'append' } },
    ] as const
    expect(() => session.appendBatch(bundle(counterfeit))).toThrow(/does not match the package-owned continuation prompt/)
    expect(session.seq).toBe(0)
    expect(session.appendBatch(bundle(canonical)).map(event => event.type)).toEqual([
      'goal/change', 'turn/start', 'user/message',
    ])
  })

})
