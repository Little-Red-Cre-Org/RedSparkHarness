/** Projection folds and their Native registry observations of committed Session events. */

import { describe, expect, expectTypeOf, it } from 'vitest'
import { createAssistantMessage, createUserMessage } from '@redspark/rsh-llm/native'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@redspark/rsh-session/native'
import type { SessionEvent } from '@redspark/rsh-session/native'
import { NativeSessionProjectionRegistry } from '@redspark/rsh-session-projection/native'
import { turnOutlineProjectionDefinition } from '@redspark/rsh-session-turn-outline'
import type { TurnOutlineEntry, TurnOutlineState } from '@redspark/rsh-session-turn-outline/types'

function harness(registered: boolean): { registry: NativeSessionProjectionRegistry; session: Session } {
  const registry = new NativeSessionProjectionRegistry()
  const session = Session.create(SessionId('session-turn-outline-projection'))
  registry.created(session)
  session.onAppend((event) =>{  registry.driveEvent(session, event) })
  if (registered) registry.register(turnOutlineProjectionDefinition)
  return { registry, session }
}

/** Append one human prompt; returns its seq. */
function appendPrompt(session: Session, text: string): SessionSeq {
  return session.append('user/message', createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' }).seq
}

/** Append one assembled assistant message with a single text block. */
function appendAssistant(session: Session, turn: number, step: number, text: string): void {
  session.append('assistant/message', {
    stream: [],
    turn,
    step,
    message: createAssistantMessage({
      content: [{ type: 'text', text }],
      source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    }),
  }, { surfaceOp: 'append' })
}

function endTurn(session: Session, turn: number): SessionSeq {
  return session.append('turn/end', { turn, reason: { kind: 'completed' } }).seq
}

function outlineOf(registry: NativeSessionProjectionRegistry, session: Session): readonly TurnOutlineEntry[] {
  return registry.snapshot(session).values.turnOutline as readonly TurnOutlineEntry[]
}

describe('turn outline projection unit', () => {
  it('exposes the turn boundary as a branded event identity', () => {
    expectTypeOf<TurnOutlineEntry['seq']>().toEqualTypeOf<ReturnType<typeof SessionSeq>>()
  })

  it('serves an empty outline before any turn starts', () => {
    const { registry, session } = harness(true)
    expect(outlineOf(registry, session)).toEqual([])
    expect(registry.checkpoint(session).turnOutline)
      .toEqual({ ver: 2, seq: -1, val: { turns: [], draft: '' } })
  })

  it('folds each turn with its boundary seq, first prompt, and turn-end response', () => {
    const { registry, session } = harness(true)
    const firstBoundary = session.append('turn/start', { turn: 1 }).seq
    appendPrompt(session, 'hello world')
    appendPrompt(session, 'a later steer must not replace the prompt')
    appendAssistant(session, 1, 1, 'first draft answer')
    appendAssistant(session, 1, 2, 'final answer of turn one')
    endTurn(session, 1)
    const secondBoundary = session.append('turn/start', { turn: 2 }).seq
    appendPrompt(session, 'second prompt')
    expect(outlineOf(registry, session)).toEqual([
      { turn: 1, seq: firstBoundary, prompt: 'hello world', response: 'final answer of turn one' },
      { turn: 2, seq: secondBoundary, prompt: 'second prompt', response: '' },
    ])
  })

  it('keeps the response empty while its turn is still open (draft only commits at turn/end)', () => {
    const { registry, session } = harness(true)
    session.append('turn/start', { turn: 1 })
    appendPrompt(session, 'prompt')
    appendAssistant(session, 1, 1, 'streamed but unsettled')
    expect(outlineOf(registry, session)[0]?.response).toBe('')
    expect(registry.stateOf(session, 'turnOutline')?.draft).toBe('streamed but unsettled')
    endTurn(session, 1)
    expect(outlineOf(registry, session)[0]?.response).toBe('streamed but unsettled')
  })

  it('reads a bounded slice of one oversized text block instead of the whole payload', () => {
    const { registry, session } = harness(true)
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `giant ${'g'.repeat(500_000)}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    appendAssistant(session, 1, 1, `answer ${'a'.repeat(500_000)}`)
    endTurn(session, 1)
    const entry = outlineOf(registry, session)[0]
    expect(entry?.prompt).toMatch(/^giant g+…$/)
    expect(entry?.prompt).toHaveLength(50)
    expect(entry?.response).toMatch(/^answer a+…$/)
    expect(entry?.response).toHaveLength(120)
  })

  it('collapses whitespace and caps previews at their card budgets with an ellipsis', () => {
    const { registry, session } = harness(true)
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [
        { type: 'text', text: `  spaced\n\nprompt\t${'p'.repeat(80)}` },
        { type: 'text', text: 'never reached past the budget' },
      ],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    appendAssistant(session, 1, 1, `answer ${'r'.repeat(200)}`)
    endTurn(session, 1)
    const entry = outlineOf(registry, session)[0]
    expect(entry?.prompt).toMatch(/^spaced prompt p+…$/)
    expect(entry?.prompt).toHaveLength(50)
    expect(entry?.response).toMatch(/^answer r+…$/)
    expect(entry?.response).toHaveLength(120)
  })

  it('ignores non-human user/message sources and pre-turn prompts', () => {
    const { registry, session } = harness(true)
    appendPrompt(session, 'queued before any turn')
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'injected context' }],
      source: { kind: 'plugin', plugin: 'test-injector', form: 'relay' },
    }), { surfaceOp: 'append' })
    expect(outlineOf(registry, session)).toEqual([
      { turn: 1, seq: 1, prompt: '', response: '' },
    ])
  })

  it('pushes at most three times per turn: boundary, prompt, and settled response', () => {
    const { registry, session } = harness(true)
    const changes: { seq: SessionSeq; last: TurnOutlineEntry | undefined }[] = []
    registry.onChanged((_session, key, value, seq) => {
      if (key !== 'turnOutline') return
      changes.push({ seq, last: (value as readonly TurnOutlineEntry[]).at(-1) })
    })
    const boundarySeq = session.append('turn/start', { turn: 1 }).seq
    session.append('step/start', { turn: 1, step: 1 })
    const promptSeq = appendPrompt(session, 'hello')
    appendPrompt(session, 'second human message in the same turn')
    appendAssistant(session, 1, 1, 'draft one')
    appendAssistant(session, 1, 2, 'draft two')
    session.append('step/end', { turn: 1, step: 2 })
    const endSeq = endTurn(session, 1)
    expect(changes.map(change => change.seq)).toEqual([boundarySeq, promptSeq, endSeq])
    expect(changes.at(-1)?.last?.response).toBe('draft two')
  })

  it('keeps quiet on a draftless turn end and an empty in-turn prompt', () => {
    const { registry, session } = harness(true)
    session.append('turn/start', { turn: 1 })
    // Whitespace-only prompt text normalizes to nothing: the entry stays unlabeled.
    appendPrompt(session, ' \t  ')
    endTurn(session, 1)
    expect(outlineOf(registry, session)).toEqual([{ turn: 1, seq: 0, prompt: '', response: '' }])
  })

  it('bounds preview reading and keeps repeated or empty drafts quiet (fabricated envelopes)', () => {
    const def = turnOutlineProjectionDefinition
    const assistant = (blocks: readonly unknown[]): SessionEvent => ({
      type: 'assistant/message',
      seq: SessionSeq(9),
      time: 0,
      data: { message: { content: blocks } },
    }) as unknown as SessionEvent
    const base: TurnOutlineState = { turns: [{ turn: 1, seq: SessionSeq(0), prompt: 'p', response: '' }], draft: '' }
    // Non-text blocks are skipped; whitespace-heavy short blocks cross the raw
    // reading bound early, so the collapsed (short) draft still marks the
    // unread remainder with an ellipsis.
    const airy = Array.from({ length: 40 }, (_, index) => ({ type: 'text', text: `w${String(index)}${' '.repeat(20)}` }))
    const buffered = def.apply(base, assistant([{ type: 'tool-call' }, ...airy]))
    expect(buffered.draft.startsWith('w0 w1 ')).toBe(true)
    expect(buffered.draft.endsWith('…')).toBe(true)
    expect(buffered.draft.length).toBeLessThan(120)
    // The same draft again, or a text-free message, changes nothing.
    expect(def.apply(buffered, assistant([{ type: 'tool-call' }, ...airy]))).toBe(buffered)
    expect(def.apply(buffered, assistant([{ type: 'text', text: '   ' }]))).toBe(buffered)
    // A draft with no entry to commit into clears itself at the boundary…
    const end = {
      type: 'turn/end',
      seq: SessionSeq(11),
      time: 0,
      data: { turn: 1, reason: { kind: 'completed' } },
    } as unknown as SessionEvent
    expect(def.apply({ turns: [], draft: 'orphan' }, end)).toEqual({ turns: [], draft: '' })
    // …and a re-settled identical response keeps the entries' identity.
    const settled: TurnOutlineState = { turns: [{ turn: 1, seq: SessionSeq(0), prompt: 'p', response: 'done' }], draft: 'done' }
    const recommitted = def.apply(settled, end)
    expect(recommitted.turns).toBe(settled.turns)
    expect(recommitted.draft).toBe('')
  })

  it('skips a boundary that does not advance the turn number (fabricated envelope)', () => {
    const state: TurnOutlineState = { turns: [{ turn: 2, seq: SessionSeq(5), prompt: 'kept', response: '' }], draft: '' }
    const regressive = {
      type: 'turn/start',
      seq: SessionSeq(9),
      time: 0,
      data: { turn: 2 },
    } as unknown as SessionEvent
    expect(turnOutlineProjectionDefinition.apply(state, regressive)).toBe(state)
  })

  it('folds turns already in the log when the fold registers after events', () => {
    const { registry, session } = harness(false)
    session.append('turn/start', { turn: 1 })
    appendPrompt(session, 'pre-mount prompt')
    registry.register(turnOutlineProjectionDefinition)
    expect(outlineOf(registry, session)).toEqual([{ turn: 1, seq: 0, prompt: 'pre-mount prompt', response: '' }])
  })

  it('has no key before registration or after disposal', () => {
    const { registry, session } = harness(false)
    expect('turnOutline' in registry.snapshot(session).values).toBe(false)
    const unregister = registry.register(turnOutlineProjectionDefinition)
    session.append('turn/start', { turn: 1 })
    expect('turnOutline' in registry.snapshot(session).values).toBe(true)
    unregister()
    expect('turnOutline' in registry.snapshot(session).values).toBe(false)
  })

  it('rejects a persisted checkpoint whose turns are not strictly increasing', () => {
    const { registry, session } = harness(true)
    const checkpoint = registry.checkpoint(session)
    const row = checkpoint.turnOutline
    expect(row).toBeDefined()
    expect(() => registry.restore({
      ...checkpoint,
      turnOutline: {
        ...row!,
        val: {
          turns: [
            { turn: 2, seq: 1, prompt: '', response: '' },
            { turn: 2, seq: 4, prompt: '', response: '' },
          ],
          draft: '',
        },
      },
    }, [], SessionLogOffset(0), session.header, session.inheritedEventCount)).toThrow(/strictly increasing/)
    expect(() => registry.restore({
      ...checkpoint,
      turnOutline: {
        ...row!,
        val: {
          turns: [
            { turn: 1, seq: 1, prompt: 'ok', response: 'done' },
            { turn: 2, seq: 4, prompt: '', response: '' },
          ],
          draft: '',
        },
      },
    }, [], SessionLogOffset(0), session.header, session.inheritedEventCount)).not.toThrow()
  })
})
