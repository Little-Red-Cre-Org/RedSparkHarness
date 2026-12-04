/** Session transaction, failure classification and idle-compaction durability. */
import { describe, expect, it, vi } from 'vitest'
import { CommandId } from '@redspark/rsh-commands/brand'
import { CompactionId, isCompactCheckpointSource, ManualCompactionError, type CompactionResult } from '@redspark/rsh-compaction/native'
import { createAssistantMessage, createMessage, createSystemMessage, createToolResultMessage, createUserMessage, ToolCallId, type ContentBlock, type TokenUsage } from '@redspark/rsh-llm/native'
import { Session, SessionId, type SessionEvent, SessionSeq } from '@redspark/rsh-session/native'
import { ReplayTokenMeter } from '../../../llm/token-meter/src/meter-core.ts'
import { compactIdleSurface, compactTurnRegion } from '../src/policy.ts'
import type { SummarizationInput, SummaryResult } from '../src/summarizer.ts'

const MODEL = 'mock'
const SIGNAL = new AbortController().signal
const PROMPT = 'older conversation history '.repeat(60)

/** A summarizer under test control: it can block, fail, or mutate mid-call. */
class GatedSummary {
  summary: ContentBlock[] = [{ type: 'text', text: 'checkpoint' }]
  rawOutput: ContentBlock[] | undefined
  usage: TokenUsage | undefined
  error: unknown
  gate: Promise<undefined> | undefined
  duringSummary: (() => void) | undefined
  calls: SummarizationInput[] = []

  async summarize(input: SummarizationInput): Promise<SummaryResult> {
    this.calls.push(input)
    this.duringSummary?.()
    if (this.gate !== undefined) await this.gate
    if (this.error !== undefined) throw this.error
    return {
      summary: this.summary,
      ...this.rawOutput === undefined ? {} : { rawOutput: this.rawOutput },
      provider: 'summary-provider',
      model: 'summary-model',
      ...this.usage === undefined ? {} : { usage: this.usage },
    }
  }
}

/** Await one classified manual-compaction rejection. */
async function rejection(operation: Promise<unknown> | (() => Promise<unknown>)): Promise<ManualCompactionError> {
  let caught: unknown
  try {
    const value = await (typeof operation === 'function' ? operation() : operation)
    throw new Error(`expected a rejection, resolved with ${String(value)}`)
  } catch (error: unknown) {
    caught = error
  }
  if (!(caught instanceof ManualCompactionError)) {
    throw new Error(`expected a ManualCompactionError, got ${String(caught)}`)
  }
  return caught
}

/** The Error a classified failure wraps. */
function causeOf(error: ManualCompactionError): Error {
  const { cause } = error
  if (!(cause instanceof Error)) throw new Error(`expected an Error cause, got ${String(cause)}`)
  return cause
}

function deferred(): { promise: Promise<undefined>; resolve: () => void } {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  return { promise, resolve: () => { resolve(undefined) } }
}

/** A closed-tail session with compactable exchanges and no live agent. */
function closedConversation(turns = 2, lastTurnNumber = turns): Session {
  const session = Session.create(SessionId(`closed-${turns}-${lastTurnNumber}`))
  for (let index = 1; index <= turns; index += 1) {
    const turn = index === turns ? lastTurnNumber : index
    session.append('turn/start', { turn })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `${PROMPT} ${turn}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (index === 1) {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'initial',
      })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: `answer ${turn}` }],
        source: { provider: MODEL, model: MODEL },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  return session
}

function fixture() {
  const meter = new ReplayTokenMeter({ imageRequestPricing: () => undefined })
  const summary = new GatedSummary()
  const dependencies = { meter, summarize: (input: SummarizationInput) => summary.summarize(input) }
  const flush = vi.fn(async () => {})
  return {
    meter,
    summary,
    flush,
    compactNow: (session: Session, signal: AbortSignal, commandId?: CommandId) =>
      compactIdleSurface(dependencies, { session, append: session.append.bind(session) }, undefined, flush, signal, commandId),
    compactRegion: (start: SessionSeq, end: SessionSeq, session: Session, signal?: AbortSignal) =>
      compactTurnRegion(dependencies, { session, append: session.append.bind(session) }, start, end, undefined, signal),
  }
}

const SYSTEM_PROMPT_PLUGIN = '@redspark/rsh-system-prompt'

/**
 * Closed two-message turns followed by one open turn for durable compaction events.
 * A `system` text puts a `system/message` at surface node 0 before turn 1's user message.
 */
function conversation(turns = 4, text = 'fixture '.repeat(40).trim(), system?: string): Session {
  const session = Session.create(SessionId(`conversation-${turns}`))
  for (let turn = 1; turn <= turns; turn += 1) {
    session.append('turn/start', { turn })
    if (turn === 1 && system !== undefined) {
      session.append('system/message', {
        turn,
        step: 1,
        message: createSystemMessage(system, SYSTEM_PROMPT_PLUGIN),
      }, { surfaceOp: 'append' })
    }
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `${text} user ${turn}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'initial',
      })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: `${text} assistant ${turn}` }],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', {
    turn: turns + 1,
  })
  return session
}

function toolConversation(): Session {
  const session = Session.create(SessionId('tools'))
  for (let turn = 1; turn <= 3; turn += 1) {
    const callId = ToolCallId(`call-${turn}`)
    session.append('turn/start', { turn })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `request ${turn} `.repeat(300) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'initial',
      })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [
          { type: 'text', text: `calling ${turn} `.repeat(300) },
          { type: 'tool-call', id: callId, name: 'read', arguments: '{}' },
        ],
        source: {
          kind: 'model',
          ...{ provider: MODEL, model: MODEL },
        },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn, step: 1, callId, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn,
      step: 1,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: `result ${turn} `.repeat(300) }],
        isError: false,
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', { turn: 4 })
  return session
}

function compactEvents(session: Session): SessionEvent[] {
  return session.snapshotEvents().filter(event => event.type.startsWith('compaction/'))
}

describe('compactNow transaction and failure classification', () => {
  it('returns null without writing a bracket for history that cannot be compacted', async () => {
    const { compactNow, summary } = fixture()
    const session = Session.create(SessionId('empty'))

    expect(await compactNow(session, SIGNAL)).toBeNull()
    expect(summary.calls).toHaveLength(0)
    expect(compactEvents(session)).toEqual([])
  })

  it('commits a standalone bracket without consuming a turn number and checkpoints durability', async () => {
    const { compactNow, flush } = fixture()
    const session = closedConversation(2, 7)
    const commandId = CommandId('manual-compact-command')

    const result = await compactNow(session, SIGNAL, commandId)

    expect(result).not.toBeNull()
    expect(result?.sourceCommandId).toBe(commandId)
    expect(flush).toHaveBeenCalledOnce()
    expect(session.snapshotEvents().filter(event => event.type === 'turn/start').at(-1)?.data.turn).toBe(7)
    const start = session.snapshotEvents().findLast(event => event.type === 'compaction/start')
    const summaryEvent = session.snapshotEvents().findLast(event => event.type === 'compaction/summary')
    const checkpoint = session.snapshotEvents().findLast(
      (event): event is SessionEvent<'user/message'> => event.type === 'user/message'
        && isCompactCheckpointSource(event.data.source),
    )
    const end = session.snapshotEvents().findLast(event => event.type === 'compaction/end')
    const correlated = { compactionId: result?.compactionId, sourceCommandId: commandId }
    expect(start?.data).toEqual({ ...correlated, turn: null })
    expect(summaryEvent?.data.sourceCommandId).toBe(commandId)
    expect(checkpoint?.data.source).toMatchObject(correlated)
    expect(end?.data).toEqual({ ...correlated, turn: null })
  })

  it('reports a live unmatched bracket as busy without summarizing', async () => {
    const { compactNow, summary } = fixture()
    const session = closedConversation(2)
    session.append('compaction/start', {
      compactionId: CompactionId('live-manual-compaction'),
      turn: null,
    })

    const error = await rejection(() => compactNow(session, SIGNAL))
    expect(error.code).toBe('busy')
    expect(error.message).toContain('compaction lock is already active')
    expect(summary.calls).toHaveLength(0)
  })

  it('ignores an unmatched bracket inherited before a later end-seed marker', async () => {
    const { compactNow, summary } = fixture()
    const original = closedConversation(2)
    original.append('compaction/start', {
      compactionId: CompactionId('stale-manual-compaction'),
      turn: null,
    })
    const reloaded = Session.create(SessionId('stale-orphan'), original.snapshotEvents())
    const boundary = reloaded.snapshotEvents().findLast(event => event.type === 'session/end-seed')
    const orphan = reloaded.snapshotEvents().find(event => event.type === 'compaction/start')

    expect(boundary?.seq).toBeGreaterThan(orphan?.seq ?? Number.MAX_SAFE_INTEGER)
    await expect(compactNow(reloaded, SIGNAL)).resolves.not.toBeNull()
    expect(summary.calls).toHaveLength(1)
  })

  it('scans a stale orphan independently of later repaired turn state', async () => {
    const { compactNow, summary } = fixture()
    const original = closedConversation(2)
    original.append('compaction/start', {
      compactionId: CompactionId('reloaded-manual-compaction'),
      turn: null,
    })
    original.append('turn/start', { turn: 3 })
    original.append('turn/end', { turn: 3, reason: { kind: 'interrupted' } })
    const reloaded = Session.create(SessionId('reloaded-orphan'), original.snapshotEvents())

    await expect(compactNow(reloaded, SIGNAL)).resolves.not.toBeNull()
    expect(summary.calls).toHaveLength(1)
  })

  it('refuses an open turn in the log', async () => {
    const { compactNow } = fixture()
    const session = closedConversation(2)
    session.append('turn/start', { turn: 3 })

    const error = await rejection(compactNow(session, SIGNAL))
    expect(error.code).toBe('busy')
    expect(error.message).toContain('already has an open turn')
  })

  it('rejects a selected span replaced during summarization and records an error close', async () => {
    const { compactNow, summary, flush } = fixture()
    const session = closedConversation(2)
    summary.duringSummary = () => {
      const [head] = session.surface.nodes
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'competing replacement' }],
        source: { kind: 'plugin', plugin: 'rival' },
      }), {
        surfaceOp: { op: 'replace', startSeq: head!, endSeq: head! },
        sourceEventSeqs: [head!],
      })
    }

    expect((await rejection(compactNow(session, SIGNAL))).code).toBe('changed')
    expect(flush).toHaveBeenCalledOnce()
    expect(compactEvents(session).map(event => event.type)).toEqual(['compaction/start', 'compaction/end'])
  })

  it('rejects a selected span whose middle node was replaced during summarization', async () => {
    const { compactNow, summary } = fixture()
    const session = closedConversation(3)
    summary.duringSummary = () => {
      const middle = session.surface.nodes[1]
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'rewritten middle node' }],
        source: { kind: 'plugin', plugin: 'rival' },
      }), {
        surfaceOp: { op: 'replace', startSeq: middle!, endSeq: middle! },
        sourceEventSeqs: [middle!],
      })
    }

    const error = await rejection(compactNow(session, SIGNAL))
    expect(error.code).toBe('changed')
    expect(causeOf(error).message).toContain('span changed during summarization')
  })

  it('revalidates the selected span after the summarizer continuation settles', async () => {
    const { compactNow, summary, flush } = fixture()
    const session = closedConversation(2)
    const gate = deferred()
    summary.gate = gate.promise
    const head = session.surface.nodes[0]!
    const generation = session.surface.replaceGeneration

    const running = compactNow(session, SIGNAL)
    await Promise.resolve()
    expect(summary.calls).toHaveLength(1)

    gate.resolve()
    queueMicrotask(() => {
      queueMicrotask(() => {
        session.append('user/message', createUserMessage({
          content: [{ type: 'text', text: 'late competing replacement' }],
          source: { kind: 'plugin', plugin: 'rival' },
        }), {
          surfaceOp: { op: 'replace', startSeq: head, endSeq: head },
          sourceEventSeqs: [head],
        })
      })
    })

    const error = await rejection(running)
    expect(error.code).toBe('changed')
    expect(causeOf(error).message).toContain('selected span')
    expect(flush).toHaveBeenCalledOnce()
    expect(session.surface.replaceGeneration).toBe(generation + 1)
    expect(session.surface.nodes).not.toContain(head)
    expect(compactEvents(session).map(event => event.type)).toEqual(['compaction/start', 'compaction/end'])
    expect(session.snapshotEvents().some(event => event.type === 'user/message'
      && isCompactCheckpointSource(event.data.source))).toBe(false)
  })

  it('classifies a failing compaction/end as commit failure and leaves one orphan', async () => {
    const { compactNow, summary, flush } = fixture()
    const session = closedConversation(2)
    const append = session.append.bind(session)
    vi.spyOn(session, 'append').mockImplementation(((type: string, ...rest: never[]) => {
      if (type === 'compaction/end') throw new Error('boundary rejected')
      return (append as (...args: never[]) => unknown)(type as never, ...rest)
    }) as never)

    const error = await rejection(compactNow(session, SIGNAL))
    expect(error.code).toBe('commit')
    expect(causeOf(error).message).toBe('boundary rejected')
    vi.restoreAllMocks()
    expect(flush).not.toHaveBeenCalled()
    expect(session.snapshotEvents().findLast(event => event.type.startsWith('compaction/'))?.type)
      .toBe('compaction/summary')
    expect(compactEvents(session).filter(event => event.type === 'compaction/start')).toHaveLength(1)

    const calls = summary.calls.length
    expect((await rejection(compactNow(session, SIGNAL))).code).toBe('busy')
    expect(summary.calls).toHaveLength(calls)
  })

  it('keeps a failed error-close as the commit failure and does not flush', async () => {
    const { compactNow, summary, flush } = fixture()
    const session = closedConversation(2)
    summary.error = new Error('summary rejected')
    const append = session.append.bind(session)
    vi.spyOn(session, 'append').mockImplementation(((type: string, ...rest: never[]) => {
      if (type === 'compaction/end') throw new Error('error boundary rejected')
      return (append as (...args: never[]) => unknown)(type as never, ...rest)
    }) as never)

    const error = await rejection(compactNow(session, SIGNAL))
    vi.restoreAllMocks()
    expect(error.code).toBe('commit')
    expect(causeOf(error).message).toBe('error boundary rejected')
    expect(flush).not.toHaveBeenCalled()
    expect(compactEvents(session).map(event => event.type)).toEqual(['compaction/start'])
  })

  it('rejects a selected span whose pricing changed during summarization', async () => {
    const { compactNow, summary, meter } = fixture()
    const session = closedConversation(2)
    const original = meter.measure.bind(meter)
    summary.duringSummary = () => {
      vi.spyOn(meter, 'measure').mockImplementationOnce((target) => {
        const measurement = original(target)
        return {
          ...measurement,
          nodes: measurement.nodes.map((node, index) =>
            index === 0 ? { ...node, tokens: node.tokens + 1 } : node),
        }
      })
    }

    expect((await rejection(compactNow(session, SIGNAL))).code).toBe('changed')
    vi.restoreAllMocks()
  })

  it('closes the transaction after a commit-body failure', async () => {
    const { compactNow } = fixture()
    const session = closedConversation(2)
    const append = session.append.bind(session)
    vi.spyOn(session, 'append').mockImplementation(((type: string, ...rest: never[]) => {
      if (type === 'compaction/summary') throw new Error('summary record rejected')
      return (append as (...args: never[]) => unknown)(type as never, ...rest)
    }) as never)

    const error = await rejection(compactNow(session, SIGNAL))
    vi.restoreAllMocks()
    expect(error.code).toBe('commit')
    const end = session.snapshotEvents().findLast(event => event.type === 'compaction/end')
    expect(end?.type === 'compaction/end' && end.data.error).toContain('summary record rejected')
    expect(end?.type === 'compaction/end' && end.data.turn).toBeNull()
  })

  it('keeps a commit failure when the durability checkpoint also fails', async () => {
    const { compactNow, flush } = fixture()
    const session = closedConversation(2)
    const append = session.append.bind(session)
    vi.spyOn(session, 'append').mockImplementation(((type: string, ...rest: never[]) => {
      if (type === 'compaction/summary') throw new Error('summary record rejected')
      return (append as (...args: never[]) => unknown)(type as never, ...rest)
    }) as never)
    flush.mockRejectedValueOnce(new Error('disk full'))

    const error = await rejection(compactNow(session, SIGNAL))
    expect(error.code).toBe('commit')
    expect(causeOf(error).message).toBe('summary record rejected')
    vi.restoreAllMocks()
  })

  it('compacts a session with no durable turn boundary without creating one', async () => {
    const { compactNow } = fixture()
    const session = Session.create(SessionId('turnless'))
    for (const text of [PROMPT, 'recent tail']) {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })
    }

    const result = await compactNow(session, SIGNAL)

    expect(result).not.toBeNull()
    expect(session.snapshotEvents().some(event => event.type === 'turn/start')).toBe(false)
    expect(session.snapshotEvents().find(event => event.type === 'compaction/start')?.data)
      .toEqual({ compactionId: result?.compactionId, turn: null })
  })

  it('classifies a durability failure after the standalone bracket committed', async () => {
    const { compactNow, flush } = fixture()
    const session = closedConversation(2)
    flush.mockRejectedValueOnce(new Error('disk full'))

    expect((await rejection(compactNow(session, SIGNAL))).code).toBe('persistence')
    vi.restoreAllMocks()
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
    const start = session.snapshotEvents().findLast(event => event.type === 'compaction/start')
    const end = session.snapshotEvents().findLast(event => event.type === 'compaction/end')
    expect(end?.data).toEqual({ compactionId: start?.data.compactionId, turn: null })
  })

  it('preserves the exact cancellation reason when the summarizer also rejects', async () => {
    const { compactNow, summary, flush } = fixture()
    const controller = new AbortController()
    const reason = new Error('cancelled by the caller')
    const session = closedConversation(2)
    summary.duringSummary = () => { controller.abort(reason) }
    summary.error = new Error('summarizer aborted')

    await expect(compactNow(session, controller.signal)).rejects.toBe(reason)
    expect(flush).toHaveBeenCalledOnce()
    const events = compactEvents(session)
    expect(events.map(event => event.type)).toEqual(['compaction/start', 'compaction/end'])
    expect(events[1]?.type === 'compaction/end' && events[1].data.error)
      .toContain('summarizer aborted')
  })

  it('aborts before committing when cancellation lands after summarization', async () => {
    const { compactNow, summary } = fixture()
    const controller = new AbortController()
    const reason = new Error('cancelled by the caller')
    const session = closedConversation(2)
    summary.duringSummary = () => { controller.abort(reason) }

    await expect(compactNow(session, controller.signal)).rejects.toBe(reason)
    expect(compactEvents(session).map(event => event.type)).toEqual(['compaction/start', 'compaction/end'])
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

  it('waits for the durability checkpoint before propagating cancellation', async () => {
    const { compactNow, flush } = fixture()
    const controller = new AbortController()
    const reason = new Error('cancelled during flush')
    const flushGate = Promise.withResolvers<undefined>()
    flush.mockReturnValueOnce(flushGate.promise)
    const session = closedConversation(2)

    const running = compactNow(session, controller.signal)
    let settled = false
    void running.then(
      () => { settled = true },
      () => { settled = true },
    )
    await vi.waitFor(() => {
      expect(flush).toHaveBeenCalledOnce()
    })
    controller.abort(reason)
    await Promise.resolve()
    expect(settled).toBe(false)

    flushGate.resolve(undefined)
    await expect(running).rejects.toBe(reason)
  })

  it('preserves raw output and usage in the manual summary event', async () => {
    const { compactNow, summary } = fixture()
    const session = closedConversation(2)
    summary.rawOutput = [
      { type: 'text', text: 'checkpoint' },
      { type: 'reasoning', text: 'hidden reasoning' },
    ]
    summary.usage = { inputTokens: 40, outputTokens: 5 }

    await compactNow(session, SIGNAL)

    const recorded = session.snapshotEvents().find(event => event.type === 'compaction/summary')
    expect(recorded?.type === 'compaction/summary' && recorded.data.rawOutput).toEqual(summary.rawOutput)
    expect(recorded?.type === 'compaction/summary' && recorded.data.usage).toEqual(summary.usage)
  })

  it('makes duration derivable from the opening and closing marker times', async () => {
    const { compactNow, summary } = fixture()
    const session = closedConversation(2)
    summary.gate = new Promise<undefined>((resolve) => {
      setTimeout(() => { resolve(undefined) }, 5)
    })

    await compactNow(session, SIGNAL)

    const start = session.snapshotEvents().findLast(event => event.type === 'compaction/start')
    const end = session.snapshotEvents().findLast(event => event.type === 'compaction/end')
    expect(start).toBeDefined()
    expect(end).toBeDefined()
    expect(end!.time - start!.time).toBeGreaterThan(0)
  })

  it('excludes concurrent automatic and manual compaction of one session', async () => {
    const { compactNow, compactRegion, summary } = fixture()
    const session = closedConversation(3)
    const gate = deferred()
    summary.gate = gate.promise

    const manual = compactNow(session, SIGNAL)
    await Promise.resolve()
    const nodes = session.surface.nodes
    await expect(compactRegion(
      nodes[0]!,
      nodes[1]!,
      session,
    )).rejects.toThrow('compaction lock is already active')

    gate.resolve()
    summary.gate = undefined
    const result: CompactionResult | null = await manual
    expect(result).not.toBeNull()
  })

  it('excludes a manual request while an explicit region compaction runs', async () => {
    const { compactNow, compactRegion, summary } = fixture()
    const session = closedConversation(3)
    session.append('turn/start', { turn: 4 })
    const gate = deferred()
    summary.gate = gate.promise
    const nodes = session.surface.nodes
    const region = compactRegion(nodes[0]!, nodes[1]!, session)
    await Promise.resolve()

    expect((await rejection(compactNow(session, SIGNAL))).code).toBe('busy')

    gate.resolve()
    summary.gate = undefined
    await expect(region).resolves.toMatchObject({ shadowedSeqs: nodes.slice(0, 2) })
  })
})

describe('compaction region transaction', () => {
  it('lands a framed, replayable checkpoint with exact source seqs and token price', async () => {
    const state = fixture()
    state.summary.rawOutput = [
      { type: 'reasoning', text: 'private compact thought' },
      ...state.summary.summary,
    ]
    state.summary.usage = { inputTokens: 40, outputTokens: 5 }
    const session = conversation(3)
    const before = [...session.surface.nodes]
    const result = await state.compactRegion(
      before[0]!,
      before[3]!,
      session,
      SIGNAL,
    )

    expect(result.shadowedSeqs).toEqual(before.slice(0, 4))
    expect(result.shadowedTokenCount).toBeGreaterThan(0)
    expect(JSON.stringify(state.summary.calls[0])).toContain('fixture user 1')
    const summary = session.snapshotEvents().findLast(event => event.type === 'compaction/summary')
    expect(summary?.data).toMatchObject({
      shadowedSeqs: result.shadowedSeqs,
      shadowedTokenCount: result.shadowedTokenCount,
      provider: 'summary-provider',
      model: 'summary-model',
      rawOutput: state.summary.rawOutput,
      usage: state.summary.usage,
    })
    expect(summary?.data).not.toHaveProperty('llmStreamCall')
    const head = session.deriveMessages()[0]!
    expect(head.content[0]?.type).toBe('text')
    expect(head.content[0]?.type === 'text' ? head.content[0].text : '').toContain('<compacted-summary>')
    expect(head.content.at(-1)).toEqual({ type: 'text', text: '</compacted-summary>' })

    const replay = Session.create(SessionId('replay'), session.snapshotEvents())
    expect(replay.deriveMessages()).toEqual(session.deriveMessages())
  })

  it('replays the system head and latest routed tools so the summarizer reuses the cache', async () => {
    const state = fixture()
    const session = conversation(3, undefined, 'CONVERSATION SYSTEM')
    const tools = [{ name: 'do_thing', description: 'd', parameters: { type: 'object' } }]
    session.append('request/header', {
      header: { config: { provider: MODEL, model: MODEL }, tools },
      reason: 'resume',
    })
    const nodes = session.surface.nodes
    const prefix = session.deriveMessages().slice(0, 3)
    await state.compactRegion(nodes[1]!, nodes[2]!, session, SIGNAL)

    const input = state.summary.calls[0]
    expect(input).toEqual({ messages: prefix, tools })
  })

  it('omits the summarizer system prompt for an empty system head or a system-less surface', async () => {
    const state = fixture()
    const emptyHead = conversation(3, undefined, '')
    const emptyNodes = emptyHead.surface.nodes
    expect(emptyHead.eventAt(emptyNodes[0]!)?.type).toBe('system/message')
    await state.compactRegion(emptyNodes[1]!, emptyNodes[2]!, emptyHead, SIGNAL)
    expect(state.summary.calls[0]!.messages[0]).toMatchObject({ role: 'user' })
    expect(state.summary.calls[0]!.messages.some(message => message.role === 'system')).toBe(false)
    expect(emptyHead.surface.nodes[0]).toBe(emptyNodes[0])

    const headless = conversation(3)
    const nodes = headless.surface.nodes
    await state.compactRegion(nodes[0]!, nodes[1]!, headless, SIGNAL)
    expect(state.summary.calls[1]!.messages.some(message => message.role === 'system')).toBe(false)
    expect(state.summary.calls[1]!.messages[0]).toMatchObject({ role: 'user' })
  })

  it('surfaces the session rejection of a range that covers the system head', async () => {
    const state = fixture()
    const session = conversation(3, undefined, 'PROTECTED SYSTEM')
    const nodes = [...session.surface.nodes]
    await expect(state.compactRegion(nodes[0]!, nodes[3]!, session, SIGNAL))
      .rejects.toThrow(/node 0 holds the system prompt/)

    expect(session.surface.nodes).toEqual(nodes)
    const end = session.snapshotEvents().findLast(event => event.type === 'compaction/end')
    expect(end?.type === 'compaction/end' && end.data.error).toBeDefined()
  })

  it.each([
    ['start missing', 9_001, undefined, /start seq 9001 not found/],
    ['end missing', undefined, 9_002, /end seq 9002 not found/],
  ])('rejects %s', async (_label, startOverride, endOverride, pattern) => {
    const state = fixture()
    const session = conversation(2)
    const nodes = session.surface.nodes
    await expect(state.compactRegion(
      startOverride === undefined ? nodes[0]! : SessionSeq(startOverride),
      endOverride === undefined ? nodes[1]! : SessionSeq(endOverride),
      session,
    )).rejects.toThrow(pattern)
  })

  it('rejects reversed and tool-unbalanced positional boundaries', async () => {
    const state = fixture()
    const plain = conversation(2)
    const nodes = plain.surface.nodes
    await expect(state.compactRegion(
      nodes[2]!,
      nodes[1]!,
      plain,
    )).rejects.toThrow(/is after end/)

    const tools = toolConversation()
    const toolNodes = tools.surface.nodes
    await expect(state.compactRegion(
      toolNodes[2]!,
      toolNodes[4]!,
      tools,
    )).rejects.toThrow(/start seq .* not a balanced boundary/)
    await expect(state.compactRegion(
      toolNodes[0]!,
      toolNodes[1]!,
      tools,
    )).rejects.toThrow(/end seq .* not a balanced boundary/)
  })

  it('requires an open turn and an idle compaction bracket', async () => {
    const state = fixture()
    const closed = conversation(1)
    closed.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const nodes = closed.surface.nodes
    await expect(state.compactRegion(
      nodes[0]!,
      nodes[1]!,
      closed,
    )).rejects.toThrow(/no open turn/)

    const locked = conversation(1)
    locked.append('compaction/start', {
      compactionId: CompactionId('locked-compaction'),
      turn: 2,
    })
    const lockedNodes = locked.surface.nodes
    await expect(state.compactRegion(
      lockedNodes[0]!,
      lockedNodes[1]!,
      locked,
    )).rejects.toThrow(/already in progress/)
  })

  it('rejects a session with no turn boundary at all', async () => {
    const state = fixture()
    const session = Session.create(SessionId('turnless'))
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'orphan' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const node = session.surface.nodes[0]!

    await expect(state.compactRegion(
      node,
      node,
      session,
    )).rejects.toThrow(/no open turn/)
  })

  it('records summarizer failures without mutating the surface', async () => {
    const state = fixture()
    state.summary.error = new Error('summary unavailable')
    const session = conversation(2)
    const before = session.surface.nodes

    await expect(state.compactRegion(
      before[0]!,
      before[2]!,
      session,
    )).rejects.toThrow('summary unavailable')
    expect(session.surface.nodes).toEqual(before)
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/end')?.data)
      .toMatchObject({ error: 'summary unavailable' })
  })

  it('stringifies non-Error failures in the durable end bracket', async () => {
    const state = fixture()
    state.summary.error = 'plain failure'
    const session = conversation(2)
    const nodes = session.surface.nodes
    await expect(state.compactRegion(
      nodes[0]!,
      nodes[2]!,
      session,
    )).rejects.toBe('plain failure')
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/end')?.data)
      .toMatchObject({ error: 'plain failure' })
  })

  it('tolerates concurrent log-only appends while the selected surface is stable', async () => {
    const state = fixture()
    const session = conversation(2)
    state.summary.duringSummary = () => {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'change',
      })
    }
    const nodes = session.surface.nodes

    await expect(state.compactRegion(
      nodes[0]!,
      nodes[2]!,
      session,
    )).resolves.toMatchObject({ shadowedSeqs: nodes.slice(0, 3) })
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(true)
  })

  it('rejects concurrent surface appends before committing the replacement', async () => {
    const state = fixture()
    const session = conversation(2)
    state.summary.duringSummary = () => {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'concurrent surface mutation' }],
        source: { kind: 'plugin', plugin: 'test' },
      }), { surfaceOp: 'append' })
    }
    const nodes = session.surface.nodes

    await expect(state.compactRegion(
      nodes[0]!,
      nodes[2]!,
      session,
    )).rejects.toThrow(/session surface changed/)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

  it('rejects a non-shrinking framed summary under the conversation meter', async () => {
    const state = fixture()
    state.summary.summary = Array.from({ length: 100 }, (_, index) => ({
      type: 'text',
      text: `verbose ${index}`,
    }))
    const session = conversation(2)
    const nodes = session.surface.nodes

    await expect(state.compactRegion(
      nodes[0]!,
      nodes[2]!,
      session,
    )).rejects.toThrow(/summary is not smaller/)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/summary')).toBe(false)
  })

})
