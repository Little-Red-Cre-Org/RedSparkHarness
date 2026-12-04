/** Durable title projection and checkpoint compatibility in the Native registry. */
import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage } from '@redspark/rsh-llm/native'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@redspark/rsh-session/native'
import type { SessionSeq as SessionSeqType } from '@redspark/rsh-session/native'
import { NativeSessionProjectionRegistry } from '@redspark/rsh-session-projection/native'
import { registerSessionTitleProjections } from '../src/projections.ts'

const disposers: (() => void)[] = []
afterEach(() => { for (const dispose of disposers.splice(0).reverse()) dispose() })

function harness(installed: boolean) {
  const projections = new NativeSessionProjectionRegistry()
  const session = Session.create(SessionId('titled'))
  projections.created(session)
  disposers.push(() => { projections.dispose() }, session.onAppend((event) =>{  projections.driveEvent(session, event) }))
  const install = () => {
    const dispose = registerSessionTitleProjections(projections)
    disposers.push(dispose)
    return dispose
  }
  if (installed) install()
  return { projections, session, install }
}

function appendTitle(session: Session, title: string): SessionSeqType {
  return session.append('session/title', {
    title, messageSeqs: [], source: { kind: 'user' },
  }).seq
}

describe('title projection unit', () => {
  it('serves null before the first title event', () => {
    const { projections, session } = harness(true)
    const snapshot = projections.snapshot(session)
    expect(snapshot.values.title).toBeNull()
    expect(projections.checkpoint(session).title).toEqual({ ver: 1, seq: -1, val: null })
  })

  it('serves the latest title last-wins and notifies the change feed with the causing seq', () => {
    const { projections, session } = harness(true)
    const changes: { key: string; value: unknown; seq: SessionSeqType }[] = []
    projections.onChanged((_session, key, value, seq) => {
      changes.push({ key, value, seq })
    })
    const firstSeq = appendTitle(session, 'First title')
    const secondSeq = appendTitle(session, 'Second title')
    session.append('turn/start', { turn: 1 })
    expect(changes).toEqual([
      { key: 'title', value: 'First title', seq: firstSeq },
      { key: 'title', value: 'Second title', seq: secondSeq },
    ])
    const snapshot = projections.snapshot(session)
    expect(snapshot.values.title).toBe('Second title')
    expect(snapshot.asOfSeq).toBe(session.seq - 1)
  })

  it('reads the version-1 string checkpoint format used by existing title caches', () => {
    const { projections } = harness(true)

    expect(projections.viewCheckpoint({
      title: { ver: 1, seq: SessionSeq(8), val: 'Cached title' },
    })).toEqual({ title: 'Cached title' })
  })

  it('folds titles already in the log when the service mounts late (lazy cell build)', () => {
    const { projections, session, install } = harness(false)
    appendTitle(session, 'Pre-mount title')
    install()
    expect(projections.snapshot(session).values.title).toBe('Pre-mount title')
  })

  it('has no title key without the title service, and drops it when the service unloads (HMR safety)', () => {
    const { projections, session, install } = harness(false)
    expect('title' in projections.snapshot(session).values).toBe(false)
    const remove = install()
    appendTitle(session, 'Ephemeral')
    expect(projections.snapshot(session).values.title).toBe('Ephemeral')
    remove()
    expect('title' in projections.snapshot(session).values).toBe(false)
  })

  it('keeps thousands of title inputs as a bounded aggregate and checkpoints it', () => {
    const { projections, session, install } = harness(false)
    session.append('turn/start', { turn: 1 })
    for (let index = 0; index < 5_000; index++) {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: `message ${String(index)}` }],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })
    }
    install()

    const state = projections.stateOf(session, 'titleInput')
    expect(state?.count).toBe(5_000)
    expect(state?.first?.text).toBe('message 0')
    expect(state?.lastSeq).toBe(session.seq - 1)
    expect(projections.checkpoint(session).titleInput).toBeDefined()
  })

  it('rejects a version-matching checkpoint with inconsistent title input counters', () => {
    const { projections, session } = harness(true)
    const checkpoint = projections.checkpoint(session)
    const row = checkpoint.titleInput
    expect(row).toBeDefined()
    const invalidStates = [
      { first: null, count: 1, lastSeq: null },
      { first: { seq: 1, text: 'first' }, count: 1, lastSeq: null },
      { first: { seq: 1, text: 'first' }, count: 0, lastSeq: 1 },
      { first: { seq: 2, text: 'first' }, count: 1, lastSeq: 1 },
    ]
    for (const state of invalidStates) {
      const malformed = {
        ...checkpoint,
        titleInput: { ...row!, val: state },
      }
      expect(() => projections.restore(
        malformed, [], SessionLogOffset(0), session.header, session.inheritedEventCount,
      ))
        .toThrow(/title input state must pair its count with first and last message seqs/)
    }

    expect(() => projections.restore({
      ...checkpoint,
      titleInput: {
        ...row!,
        val: { first: { seq: 1, text: 'first' }, count: 1, lastSeq: 1 },
      },
    }, [], SessionLogOffset(0), session.header, session.inheritedEventCount)).not.toThrow()
  })
})
