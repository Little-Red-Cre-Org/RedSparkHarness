/** Native compaction diagnostics over active Session owners. */
import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeActiveSessionRegistry, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { Session, SessionId, SessionSeq, type SessionEvent } from '@redspark/rsh-session/native'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { CompactionId, compactCheckpointSource } from '@redspark/rsh-compaction/native'
import { CommandId } from '@redspark/rsh-commands/brand'
import { plugin as invariantsPlugin } from '@redspark/rsh-invariants/native'
import { registerInvariant } from '../src/invariant.ts'

const hosts: NativeHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

async function setup(install = true) {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const activeSessions = new NativeActiveSessionRegistry(agents)
  let register: (() => Promise<void>) | undefined
  const probe: NativePlugin = {
    apiVersion: 1, name: 'compaction-invariant-probe', targets: ['host'], requires: ['invariants'], provides: [],
    resolve: () => (context) => {
      register = async () => { context.own(await registerInvariant(context.require('invariants'), activeSessions)) }
      context.own(async () => { await activeSessions.dispose(); await agents.dispose() })
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: invariantsPlugin, scope, config: { enabled: true } },
    { plugin: probe, scope, config: undefined },
  ], 'host'))
  await host.start()
  hosts.push(host)
  if (register === undefined) throw new Error('missing compaction diagnostic registry')
  if (install) await register()
  let nextId = 0
  const releases = new Map<Session, () => Promise<void>>()
  return {
    install: register,
    async create(id = SessionId(`compaction-trace-${++nextId}`), options?: { seed: readonly SessionEvent[] }) {
      const session = Session.create(id, options?.seed)
      const agent = { id: NativeAgentId(id), scope }
      agents.register(agent)
      releases.set(session, await activeSessions.register({ agent, session, writerAvailable: true } as NativeActiveSessionOwner))
      return session
    },
    async detach(session: Session) {
      await releases.get(session)?.()
      releases.delete(session)
    },
  }
}

const TEST_COMPACTION_ID = CompactionId('test-compaction')
const NEXT_COMPACTION_ID = CompactionId('next-test-compaction')
const TEST_COMMAND_ID = CommandId('test-command')
const NEXT_COMMAND_ID = CommandId('next-test-command')

const summary = (session: Session, overrides: Record<string, unknown> = {}) => {
  const appendMessage = (text: string) => session.append(
    'user/message',
    createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
    { surfaceOp: 'append' },
  )
  const first = appendMessage('first')
  const second = appendMessage('second')
  const third = appendMessage('third')
  const shadowedSeqs: [SessionSeq, SessionSeq, SessionSeq] = [first.seq, second.seq, third.seq]
  return {
    compactionId: TEST_COMPACTION_ID,
    summary: [{ type: 'text' as const, text: 'short' }],
    shadowedRange: { start: first.seq, end: third.seq },
    shadowedSeqs,
    shadowedTokenCount: 12,
    provider: 'mock',
    model: 'mock',
    ...overrides,
  }
}

function startTurn(session: Session, turn = 1): void {
  session.append('turn/start', { turn })
}

describe('compaction invariants', () => {
  it('accepts successful and failed compaction lifecycles', async () => {
    const state = await setup()
    const success = await state.create()
    startTurn(success)
    success.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    const summaryData = summary(success)
    success.append('compaction/summary', summaryData)
    success.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'checkpoint' }],
      source: compactCheckpointSource(TEST_COMPACTION_ID),
    }), {
      surfaceOp: {
        op: 'replace',
        startSeq: summaryData.shadowedRange.start,
        endSeq: summaryData.shadowedRange.end,
      },
      sourceEventSeqs: summaryData.shadowedSeqs,
    })
    success.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: 1 })

    const failed = await state.create()
    startTurn(failed, 2)
    failed.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 2 })
    failed.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: 2, error: 'provider failed' })
  })

  it('rejects shadow identities outside the exact earlier surface span', async () => {
    const state = await setup()
    const session = await state.create()
    const turn = session.append('turn/start', { turn: 1 })
    session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    const valid = summary(session)
    const current = SessionSeq(session.seq)
    expect(() => session.append('compaction/summary', {
      ...valid,
      shadowedRange: { start: current, end: current },
      shadowedSeqs: [current],
    })).toThrow(/must name an earlier current surface span/)
    expect(() => session.append('compaction/summary', {
      ...valid,
      shadowedRange: { start: turn.seq, end: turn.seq },
      shadowedSeqs: [turn.seq],
    })).toThrow(/must name an earlier current surface span/)
    expect(() => session.append('compaction/summary', {
      ...valid,
      shadowedSeqs: [valid.shadowedSeqs[0], valid.shadowedSeqs[2]],
    })).toThrow(/must list every node in the current surface span/)
    expect(() => session.append('compaction/summary', {
      ...valid,
      shadowedRange: { start: valid.shadowedSeqs[2], end: valid.shadowedSeqs[0] },
      shadowedSeqs: [valid.shadowedSeqs[2], valid.shadowedSeqs[0]],
    })).toThrow(/must name an earlier current surface span/)
    expect(() => session.append('compaction/summary', {
      ...valid,
      shadowedSeqs: [valid.shadowedSeqs[0], valid.shadowedSeqs[2], valid.shadowedSeqs[2]],
    })).toThrow(/must list every node in the current surface span/)
  })

  it('validates a model-free prune against the current surface', async () => {
    const state = await setup()
    const session = await state.create()
    const shadow = summary(session)
    expect(() => session.append('compaction/prune', {
      shadowedRange: shadow.shadowedRange,
      shadowedSeqs: shadow.shadowedSeqs,
      shadowedTokenCount: shadow.shadowedTokenCount,
    })).not.toThrow()
  })

  it('accepts standalone successful and failed compaction lifecycles between turns', async () => {
    const state = await setup()
    const success = await state.create()
    success.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null })
    success.append('compaction/summary', summary(success))
    success.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: null })

    const failed = await state.create()
    failed.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null })
    failed.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: null, error: 'provider failed' })
  })

  it('clears an inherited open compaction trace at end-seed during replay', async () => {
    const state = await setup(false)
    const source = Session.create(SessionId('stale-compaction-source'))
    source.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null })
    const replayed = await state.create(SessionId('stale-compaction-replay'), {
      seed: source.snapshotEvents(),
    })
    expect(replayed.snapshotEvents().map(event => event.type))
      .toEqual(['compaction/start', 'session/end-seed'])

    await state.install()

    expect(() => {
      replayed.append('compaction/start', { compactionId: NEXT_COMPACTION_ID, turn: null })
      replayed.append('compaction/end', { compactionId: NEXT_COMPACTION_ID, turn: null, error: 'new attempt failed' })
    }).not.toThrow()
  })

  it('allows repair turn boundaries after end-seed clears a seeded numbered orphan', async () => {
    const state = await setup(false)
    const source = Session.create(SessionId('stale-numbered-compaction-source'))
    startTurn(source)
    source.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    const replayed = await state.create(SessionId('stale-numbered-compaction-replay'), {
      seed: source.snapshotEvents(),
    })
    expect(replayed.snapshotEvents().map(event => event.type))
      .toEqual(['turn/start', 'compaction/start', 'session/end-seed'])

    await state.install()

    expect(() => replayed.append(
      'turn/end',
      { turn: 1, reason: { kind: 'interrupted' } },
    )).not.toThrow()
  })

  it('accepts inherited repair boundaries before the end-seed that clears a standalone orphan', async () => {
    const state = await setup(false)
    const source = Session.create(SessionId('stale-repaired-compaction-source'))
    source.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null })
    startTurn(source)
    source.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
    const replayed = await state.create(SessionId('stale-repaired-compaction-replay'), {
      seed: source.snapshotEvents(),
    })
    expect(replayed.snapshotEvents().map(event => event.type)).toEqual([
      'compaction/start',
      'turn/start',
      'turn/end',
      'session/end-seed',
    ])

    await expect(state.install().then(() => undefined)).resolves.toBeUndefined()

    expect(() => {
      startTurn(replayed, 2)
      replayed.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    }).not.toThrow()
  })

  it('rejects a closed standalone bracket that contains a turn before end-seed', async () => {
    const state = await setup(false)
    const source = Session.create(SessionId('closed-nested-compaction-source'))
    source.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null })
    startTurn(source)
    source.append('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
    source.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: null, error: 'failed after crossing turn' })
    const replayed = await state.create(SessionId('closed-nested-compaction-replay'), {
      seed: source.snapshotEvents(),
    })
    expect(replayed.snapshotEvents().at(-1)?.type).toBe('session/end-seed')

    await expect(state.install().then(() => undefined))
      .rejects.toThrow(/turn\/start cannot cross an open standalone compaction/)
  })

  it('rebuilds an open trace when the companion loads after the session', async () => {
    const state = await setup(false)
    const session = await state.create()
    session.append('turn/start', { turn: 1 })
    session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    await state.install()
    expect(() => session.append('compaction/end', {
      compactionId: TEST_COMPACTION_ID,
      turn: 1,
      error: 'resume failed',
    })).not.toThrow()
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  })

  it('forgets a rejected candidate and removes checks when the owner detaches', async () => {
    const state = await setup()
    const session = await state.create()
    const reject = session.onBeforeAppend((event) => {
      if (event.type === 'compaction/start') throw new Error('later guard veto')
    })
    expect(() => session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null }))
      .toThrow('later guard veto')
    reject()
    session.append('compaction/start', { compactionId: NEXT_COMPACTION_ID, turn: null })
    expect(() =>{  startTurn(session) }).toThrow(/cannot cross an open standalone compaction/)
    await state.detach(session)
    expect(() =>{  startTurn(session) }).not.toThrow()
  })

  it('rejects compaction outside or for a different open turn', async () => {
    const state = await setup()
    const session = await state.create()
    expect(() => session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 }))
      .toThrow(/outside any open turn/)
    startTurn(session)
    expect(() => session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 2 }))
      .toThrow(/but open turn is 1/)
  })

  it('rejects a standalone bracket while a turn is open and a numbered bracket between turns', async () => {
    const state = await setup()
    const open = await state.create()
    startTurn(open)
    expect(() => open.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null }))
      .toThrow(/standalone but turn 1 is open/)

    const idle = await state.create()
    expect(() => idle.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 }))
      .toThrow(/outside any open turn/)
  })

  it('attributes a nested standalone start to the standalone owner', async () => {
    const state = await setup()
    const session = await state.create()
    session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null })
    expect(() => session.append('compaction/start', { compactionId: NEXT_COMPACTION_ID, turn: null }))
      .toThrow(/standalone compaction is still compacting/)
  })

  it('rejects an unenclosed compaction event when replaying an existing session', async () => {
    const state = await setup(false)
    const session = await state.create()
    startTurn(session)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    await expect(state.install().then(() => undefined)).rejects.toThrow(/outside any open turn/)
  })

  it('rejects turn boundaries that cross live standalone or numbered compaction brackets', async () => {
    const state = await setup()
    const standalone = await state.create()
    standalone.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: null })
    expect(() => { startTurn(standalone) })
      .toThrow(/turn\/start cannot cross an open standalone compaction/)
    standalone.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: null, error: 'cancelled' })
    expect(() => {
      startTurn(standalone)
      standalone.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    }).not.toThrow()

    const numbered = await state.create()
    startTurn(numbered)
    numbered.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    expect(() => numbered.append(
      'turn/end',
      { turn: 1, reason: { kind: 'completed' } },
    )).toThrow(/turn\/end cannot cross an open compaction for turn 1/)
    numbered.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: 1, error: 'cancelled' })
    expect(() => numbered.append(
      'turn/end',
      { turn: 1, reason: { kind: 'completed' } },
    )).not.toThrow()
  })

  it('rejects a replacement checkpoint for another compaction transaction', async () => {
    const state = await setup()
    const session = await state.create()
    const original = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'original' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    startTurn(session)
    session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    session.append('compaction/summary', summary(session))

    expect(() => session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'checkpoint' }],
      source: compactCheckpointSource(NEXT_COMPACTION_ID),
    }), {
      surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
      sourceEventSeqs: [original.seq],
    })).toThrow(/compaction checkpoint id .* does not match compaction\/start id/)
  })

  it('requires checkpoint provenance to name an open transaction', async () => {
    const state = await setup()
    const withoutStart = await state.create()
    const original = withoutStart.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'original' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(() => withoutStart.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'checkpoint' }],
      source: compactCheckpointSource(TEST_COMPACTION_ID),
    }), {
      surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
      sourceEventSeqs: [original.seq],
    })).toThrow(/no matching compaction\/start/)

    const emptyCommand = await state.create()
    const replaced = emptyCommand.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'original' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    startTurn(emptyCommand)
    emptyCommand.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    expect(() => emptyCommand.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'checkpoint' }],
      source: compactCheckpointSource(TEST_COMPACTION_ID, CommandId('')),
    }), {
      surfaceOp: { op: 'replace', startSeq: replaced.seq, endSeq: replaced.seq },
      sourceEventSeqs: [replaced.seq],
    })).toThrow(/checkpoint sourceCommandId must be a non-empty string/)
  })

  it.each([
    ['empty start id', (session: Session) => {
      session.append('compaction/start', { compactionId: CompactionId(''), turn: 1 })
    }, /compaction\/start compactionId must be a non-empty string/],
    ['empty start source command id', (session: Session) => {
      session.append('compaction/start', {
        compactionId: TEST_COMPACTION_ID,
        sourceCommandId: CommandId(''),
        turn: 1,
      })
    }, /compaction\/start sourceCommandId must be a non-empty string/],
    ['summary without start', (session: Session) => {
      session.append('compaction/summary', summary(session))
    }, /no matching compaction\/start/],
    ['nested start', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/start', { compactionId: NEXT_COMPACTION_ID, turn: 2 })
    }, /still compacting/],
    ['repeated summary', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/summary', summary(session))
      session.append('compaction/summary', summary(session))
    }, /repeated within one compaction/],
    ['summary for another compaction', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/summary', summary(session, { compactionId: NEXT_COMPACTION_ID }))
    }, /compaction\/summary id .* does not match compaction\/start id/],
    ['summary for another source command', (session: Session) => {
      session.append('compaction/start', {
        compactionId: TEST_COMPACTION_ID,
        sourceCommandId: TEST_COMMAND_ID,
        turn: 1,
      })
      session.append('compaction/summary', summary(session, { sourceCommandId: NEXT_COMMAND_ID }))
    }, /compaction\/summary sourceCommandId .* does not match compaction\/start sourceCommandId/],
    ['empty shadow set', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/summary', summary(session, { shadowedSeqs: [] }))
    }, /shadowedSeqs must be non-empty/],
    ['wrong endpoints', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/summary', summary(session, { shadowedRange: { start: 1, end: 4 } }))
    }, /shadowedRange must match/],
    ['non-numeric shadow seq', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/summary', summary(session, {
        shadowedRange: { start: 'bad', end: 'bad' }, shadowedSeqs: ['bad'],
      }))
    }, /non-negative safe integer event seq/],
    ['negative shadow seq', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/summary', summary(session, {
        shadowedRange: { start: -1, end: -1 }, shadowedSeqs: [-1],
      }))
    }, /non-negative safe integer event seq/],
    ['invalid token count', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/summary', summary(session, { shadowedTokenCount: -1 }))
    }, /non-negative safe integer/],
    ['end without start', (session: Session) => {
      session.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: 1, error: 'failed' })
    }, /no matching compaction\/start/],
    ['wrong end turn', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: 2, error: 'failed' })
    }, /does not match/],
    ['end for another compaction', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/end', { compactionId: NEXT_COMPACTION_ID, turn: 1, error: 'failed' })
    }, /compaction\/end id .* does not match compaction\/start id/],
    ['end missing the source command', (session: Session) => {
      session.append('compaction/start', {
        compactionId: TEST_COMPACTION_ID,
        sourceCommandId: TEST_COMMAND_ID,
        turn: 1,
      })
      session.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: 1, error: 'failed' })
    }, /compaction\/end sourceCommandId .* does not match compaction\/start sourceCommandId/],
    ['empty end source command id', (session: Session) => {
      session.append('compaction/start', {
        compactionId: TEST_COMPACTION_ID,
        sourceCommandId: TEST_COMMAND_ID,
        turn: 1,
      })
      session.append('compaction/end', {
        compactionId: TEST_COMPACTION_ID,
        sourceCommandId: CommandId(''),
        turn: 1,
        error: 'failed',
      })
    }, /compaction\/end sourceCommandId must be a non-empty string/],
    ['success without summary', (session: Session) => {
      session.append('compaction/start', { compactionId: TEST_COMPACTION_ID, turn: 1 })
      session.append('compaction/end', { compactionId: TEST_COMPACTION_ID, turn: 1 })
    }, /requires one compaction\/summary/],
  ])('rejects %s', async (_name, action, message) => {
    const state = await setup()
    const session = await state.create()
    startTurn(session)
    expect(() => { action(session) }).toThrow(message)
  })
})
