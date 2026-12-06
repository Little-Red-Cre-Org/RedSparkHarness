import { describe, expect, it } from 'vitest'
import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@redspark/rsh-llm/native'
import type { TokenUsage } from '@redspark/rsh-llm/native'
import { AttachmentId } from '@redspark/rsh-attachment'
import { CompactionId } from '@redspark/rsh-compaction/native'
import { catalogTokenRates } from '@redspark/rsh-llm-pi-ai/native'
import { parseSessionEvent } from '@redspark/rsh-session/event-validation'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { RetryId } from '@redspark/rsh-llm-retry'
import { deriveContextPressure } from '@redspark/rsh-token-meter/native'
import { inspectNativeContext, nativeContextDetail } from '../src/context-insight.ts'

function sampleSession() {
  const session = Session.create(SessionId('context-inspection'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/context', { provider: 'mock', model: 'fixture', contextWindow: 8000 })
  const input = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'inspect me' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const assistant = session.append('assistant/message', {
    turn: 1, step: 1, stream: [],
    usage: { inputTokens: 70, outputTokens: 10, totalTokens: 100, cacheReadTokens: 20 },
    message: createAssistantMessage({
      source: { provider: 'mock', model: 'fixture' },
      content: [{ type: 'text', text: 'assistant contents in next prompt' }],
    }),
  }, { surfaceOp: 'append' })
  return { session, input, assistant }
}

describe('Native Context Insights', () => {
  it('uses official pressure and inspects the prompt that preceded one attempt', () => {
    const { session, assistant } = sampleSession()
    const events = session.snapshotEvents()
    const view = inspectNativeContext(events, 0, true)
    expect(view.summary).toMatchObject({
      pressure: deriveContextPressure(events).projectedTokens, capacity: 8000,
      totals: { input: 70, output: 10, total: 100, cacheRead: 20, unpriced: 1 },
    })
    expect(view.steps).toHaveLength(1)
    expect(view.purpose).toBe('inspect me')
    expect(view.steps[0]).toMatchObject({ seq: assistant.seq, composition: { answers: 0 } })
    expect(nativeContextDetail(events, { seq: assistant.seq }).items.map(item => item.text)).toEqual(['inspect me'])
    expect(nativeContextDetail(events, {}).items.map(item => item.text)).toEqual([
      'inspect me', 'assistant contents in next prompt',
    ])
    expect(() => nativeContextDetail(events, { seq: assistant.seq, cut: assistant.seq - 1 })).toThrow(/attempt cut changed/u)
  })

  it('pins prompt pages when a new event replaces text and expands without truncation', () => {
    const { session, input } = sampleSession()
    const text = '长'.repeat(3000)
    const replacement = session.append('user/message', createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'user' },
    }), { surfaceOp: { op: 'replace', startSeq: input.seq, endSeq: input.seq }, sourceEventSeqs: [input.seq] })
    const preview = nativeContextDetail(session.snapshotEvents(), {})
    const item = preview.items.find(entry => entry.sequence === replacement.seq)
    if (item === undefined || item.nextOffset === undefined) throw new Error('Missing a bounded text preview')
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'later' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const remainder = nativeContextDetail(session.snapshotEvents(), {
      cut: preview.cut, entry: item.entry, offset: item.nextOffset,
    })
    expect(item.text + (remainder.items[0]?.text ?? '')).toBe(text)
    expect(nativeContextDetail(session.snapshotEvents(), { cut: preview.cut }).items.some(e => e.text === 'later')).toBe(false)
    expect(() => nativeContextDetail(session.snapshotEvents(), { seq: input.seq })).toThrow(RangeError)
  })

  it('shows new input and completed reply against the previous provider request, ignoring a superseded partial outcome', () => {
    const session = Session.create(SessionId('context-evidence-cuts'))
    const source = { provider: 'mock', model: 'fixture' }
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('request/header', { reason: 'initial', header: { config: source } })
    const input = session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'text', text: 'An initial user question' },
    ] }), { surfaceOp: 'append' })
    const partial = session.append('assistant/attempt', { turn: 1, step: 1, stream: [] })
    const first = session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
      source, content: [{ type: 'reasoning', text: 'Internal evidence' }, { type: 'text', text: 'First completed reply' }],
    }) }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('step/start', { turn: 1, step: 2 })
    session.append('request/header', { reason: 'change', header: { config: source, tools: [
      { name: 'read', description: 'Read a stored file', parameters: { type: 'object' } },
    ] } })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'text', text: 'Hi' },
      { type: 'file', attachment: { attachmentId: AttachmentId('1'.repeat(64)), bytes: 100, name: 'brief.txt' } },
    ] }), { surfaceOp: { op: 'replace', startSeq: input.seq, endSeq: input.seq }, sourceEventSeqs: [input.seq] })
    const second = session.append('assistant/message', { turn: 1, step: 2, stream: [], message: createAssistantMessage({
      source, content: [{ type: 'tool-call', id: ToolCallId('read'), name: 'read', arguments: '{"file_path":"brief.txt"}' }],
    }) }, { surfaceOp: 'append' })
    const events = session.snapshotEvents()
    const partialEvidence = nativeContextDetail(events, { seq: partial.seq }).evidence
    expect(partialEvidence).toMatchObject({ reply: [], replyUnavailable: true })
    const firstEvidence = nativeContextDetail(events, { seq: first.seq }).evidence
    expect(firstEvidence).toMatchObject({ input: [{ category: 'user', text: 'An initial user question' }],
      reply: [{ category: 'answers', text: 'First completed reply' }],
    })
    expect(firstEvidence).not.toHaveProperty('changes')
    const next = nativeContextDetail(events, { seq: second.seq })
    expect(next.evidence?.input).toContainEqual({ category: 'user', text: 'Hi', attachments: undefined })
    expect(next.evidence?.input).toContainEqual({ category: 'user', text: '', attachments: [{ type: 'file', bytes: 100, name: 'brief.txt' }] })
    expect(next.evidence?.reply).toMatchObject([{ category: 'toolCalls', name: 'read' }])
    expect(next.evidence?.changes?.map(change => change.category)).toEqual(['tools', 'user', 'reasoning', 'answers'])
    expect(nativeContextDetail(events, { seq: second.seq, cursor: 1, cut: next.cut }).evidence).toBeUndefined()
  })

  it('bounds selected request previews and preserves image metadata inside a tool result', () => {
    const session = Session.create(SessionId('context-evidence-bounds'))
    session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('', 'test') }, { surfaceOp: 'append' })
    session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('Summarize the files', 'test') }, { surfaceOp: 'append' })
    const attachment = { attachmentId: AttachmentId('4'.repeat(64)), mediaType: 'image/png', bytes: 100, height: 2, width: 3 } as const
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId: ToolCallId('files'),
      content: Array.from({ length: 10 }, () => ({ type: 'image', attachment })), isError: false,
    }) }, { surfaceOp: 'append' })
    const text = 'shown '.repeat(100)
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'text', text }, ...Array.from({ length: 8 }, (_, index) => ({ type: 'text' as const, text: String(index) })),
    ] }), { surfaceOp: 'append' })
    const attempt = session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
      source: { provider: 'mock', model: 'fixture' },
      content: Array.from({ length: 8 }, (_, index) => ({ type: 'text', text: `Reply ${index}` })),
    }) }, { surfaceOp: 'append' })
    const detail = nativeContextDetail(session.snapshotEvents(), { seq: attempt.seq })
    expect(detail.evidence).toMatchObject({ inputClipped: true, replyClipped: true })
    expect(detail.evidence?.input).toHaveLength(6)
    expect(detail.evidence?.input[0]).toMatchObject({ category: 'user', clipped: true, text: text.slice(0, 320) })
    expect(detail.evidence?.reply).toHaveLength(6)
    expect(detail.items.find(item => item.category === 'toolResults')?.attachments).toHaveLength(6)
  })

  it('preserves item positions at multi-block and tool-schema page boundaries', () => {
    const session = Session.create(SessionId('context-item-boundaries'))
    const provider = 'mock'
    const model = 'fixture'
    session.append('request/header', { header: {
      config: { provider, model }, tools: [
        { name: 'one-tool', description: 'Read', parameters: { type: 'object' } },
        { name: 'other-tool', description: 'Write', parameters: { type: 'object' } },
      ],
    }, reason: 'initial' })
    const input = '长'.repeat(3000)
    session.append('user/message', createUserMessage({
      content: Array.from({ length: 25 }, (_, index) => ({ type: 'text', text: index === 24 ? input : String(index) })),
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const events = session.snapshotEvents()
    const first = nativeContextDetail(events, {})
    expect(first.items).toHaveLength(24)
    expect(first.cursor).toBe(24)
    const second = nativeContextDetail(events, { cursor: first.cursor, cut: first.cut })
    expect(second.items).toEqual([
      expect.objectContaining({ category: 'user', entry: 24, nextOffset: 2048 }),
      expect.objectContaining({ category: 'tools', entry: 25, name: 'one-tool' }),
      expect.objectContaining({ category: 'tools', entry: 26, name: 'other-tool' }),
    ])
    expect(second.cursor).toBeUndefined()
    const segment = nativeContextDetail(events, { cut: first.cut, entry: 24, offset: 2048 })
    expect(segment.items[0]?.text).toBe(input.slice(2048))
    expect(() => nativeContextDetail(events, { cut: first.cut, entry: 24, offset: 3000 })).toThrow(RangeError)
    expect(nativeContextDetail(events, { cursor: 27 }).items).toEqual([])
    expect(() => nativeContextDetail(events, { cursor: 28 })).toThrow(/cursor is unavailable/u)
    expect(() => nativeContextDetail(events, { entry: 27 })).toThrow(/item segment is unavailable/u)
    expect(() => nativeContextDetail(events, { cut: first.cut + 1 })).toThrow(/log cut is unavailable/u)
  })

  it('attributes settled usage and its composition to the attempt start day across UTC midnight', () => {
    const { session, assistant } = sampleSession()
    const midnight = Date.UTC(2026, 11, 4)
    session.append('step/end', { turn: 1, step: 1 })
    const events = session.snapshotEvents().map(event => ({ ...event, time: midnight + (event.seq < assistant.seq ? -1 : 1) }))
    const summary = inspectNativeContext(events, 0, true).summary
    expect(summary.days).toHaveLength(2)
    expect(summary.days[0]).toMatchObject({ day: midnight / 86_400_000 - 1, steps: 1, turns: 1, usage: { total: 100 } })
    expect(summary.days[0]?.composition.user).toBeGreaterThan(0)
    expect(summary.days[0]).toMatchObject({ activeMs: 1, cacheHit: { readTokens: 20, promptTokens: 90 } })
    expect(summary.days[1]).toMatchObject({ activeMs: 1 })
    expect(summary.days[1]?.cacheHit).toBeUndefined()
  })

  it('counts active time once per owned closed step and requires exact counters for a successful request', () => {
    const { session } = sampleSession()
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const child = session.append('turn/start', { turn: 2 })
    const start = session.append('step/start', { turn: 2, step: 1 })
    session.append('assistant/attempt', { turn: 2, step: 1, stream: [
      { type: 'chunk', time: 1, chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 } } },
    ] })
    session.append('llm/retry-started', { turn: 2, step: 1, retry: 1, retryId: RetryId('active-time-retry') })
    session.append('assistant/message', { turn: 2, step: 1, stream: [], usage: { inputTokens: 2, outputTokens: 1 },
      message: createAssistantMessage({ source: { provider: 'mock', model: 'fixture' }, content: [] }),
    }, { surfaceOp: 'append' })
    const end = session.append('step/end', { turn: 2, step: 1 })
    session.append('step/start', { turn: 2, step: 2 })
    const time = Date.UTC(2026, 11, 4)
    const events = session.snapshotEvents().map(event => ({ ...event,
      time: time + (event.seq < child.seq ? event.seq : 2_000 + (event.seq - start.seq) * (10 / (end.seq - start.seq))),
    }))
    const days = inspectNativeContext(events, child.seq, false).summary.days
    expect(days).toEqual([expect.objectContaining({ activeMs: 10, missingCacheHit: 1 })])
    expect(days[0]?.cacheHit).toBeUndefined()
  })

  it('keeps recorded step time unavailable after a backwards clock or a step left open at turn close', () => {
    const records = [
      { type: 'turn/start', time: 20, data: { turn: 1 } },
      { type: 'step/start', time: 25, data: { turn: 1, step: 1 } },
      { type: 'step/end', time: 21, data: { turn: 1, step: 1 } },
      { type: 'step/start', time: 22, data: { turn: 1, step: 2 } },
      { type: 'turn/end', time: 29, data: { turn: 1, reason: { kind: 'interrupted' } } },
    ].map((record, seq) => parseSessionEvent({ ...record, seq }, seq))
    const { days } = inspectNativeContext(records, 0, false).summary
    expect(days[0]).toMatchObject({ day: 0, turns: 1, steps: 2 })
    expect(days[0]?.activeMs).toBeUndefined()
  })

  it('retains inherited context and attributes chargeable usage only to this Session', () => {
    const { session, assistant } = sampleSession()
    const initial = inspectNativeContext(session.snapshotEvents(), assistant.seq + 1, false)
    expect(initial.summary.totals).toBeUndefined()
    expect(initial.summary.composition.answers).toBeGreaterThan(0)
    expect(initial.steps).toEqual([])
    expect(initial.activity).toEqual([])
  })

  it('counts a replaced same-step sample once and keeps explicit retry attempts', () => {
    const session = Session.create(SessionId('context-attempts'))
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const usage = { inputTokens: 8, outputTokens: 2, totalTokens: 10 }
    session.append('assistant/attempt', { turn: 1, step: 1, stream: [
      { type: 'chunk', time: 1, chunk: { type: 'usage', usage } },
    ] })
    session.append('assistant/attempt', { turn: 1, step: 1, stream: [
      { type: 'chunk', time: 2, chunk: { type: 'usage', usage: { ...usage, inputTokens: 9, totalTokens: 11 } } },
    ] })
    session.append('llm/retry-started', { turn: 1, step: 1, retry: 1, retryId: RetryId('context-retry') })
    session.append('assistant/message', { turn: 1, step: 1, stream: [], usage,
      message: createAssistantMessage({ source: { provider: 'mock', model: 'fixture' }, content: [] }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    const view = inspectNativeContext(session.snapshotEvents(), 0, true)
    expect(view.summary.totals?.total).toBe(21)
    expect(view.steps.map(step => step.attempt)).toEqual([1, 2])
  })

  it('drops superseded page rows and removes inherited charges across an attempt replacement', () => {
    const session = Session.create(SessionId('context-replaced-archived-attempt'))
    const usage = { inputTokens: 4, outputTokens: 1, totalTokens: 5 }
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('request/header', { reason: 'initial', header: {
      config: { provider: 'mock', model: 'fixture' }, tools: [{ name: 'fixture-tool', description: 'Example', parameters: { type: 'object' } }],
    } })
    session.append('assistant/attempt', { turn: 1, step: 1, stream: [{ type: 'chunk', time: 1, chunk: { type: 'usage', usage } }] })
    const settled = session.append('assistant/message', { turn: 1, step: 1, stream: [], usage,
      message: createAssistantMessage({ source: { provider: 'mock', model: 'fixture' }, content: [] }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    const events = session.snapshotEvents()
    const page = inspectNativeContext(events, 0, true, { stepsBefore: settled.seq })
    expect(page.steps).toEqual([])
    expect(page.summary.composition.tools).toBeGreaterThan(0)
    expect(inspectNativeContext(events, settled.seq, true).summary.totals?.total).toBe(5)
    expect(inspectNativeContext(events, settled.seq + 1, true).summary.totals).toBeUndefined()
  })

  it('groups archived usage without step markers while retaining only the most recent days', () => {
    const dayMs = 86_400_000
    const session = Session.create(SessionId('context-archive'))
    const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 }
    session.append('llm/retry-started', { turn: 1, step: 1, retry: 1, retryId: RetryId('legacy-retry') })
    for (let step = 1; step <= 57; step++) {
      session.append('assistant/message', { turn: 1, step, stream: [], usage,
        message: createAssistantMessage({ source: { provider: 'mock', model: 'fixture' }, content: [] }),
      }, { surfaceOp: 'append' })
    }
    const events = session.snapshotEvents().map((event, index) => ({ ...event, time: index * dayMs }))
    const view = inspectNativeContext(events, 0, true)
    expect(view.steps).toEqual([])
    expect(view.summary.days).toHaveLength(56)
    expect(view.summary.days[0]?.day).toBe(2)
    expect(view.summary.totals?.total).toBe(114)
    expect(nativeContextDetail(events, { seq: 57 }).evidence?.changes).toEqual([])
  })

  it('records a compaction retry and shows the exact replacement in its next prompt', () => {
    const session = Session.create(SessionId('context-compaction'))
    session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('system instructions', 'test') }, { surfaceOp: 'append' })
    const input = session.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Expanded task description' }],
    }), { surfaceOp: 'append' })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
    session.append('assistant/attempt', { turn: 1, step: 1, stream: [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage } }] })
    const compactionId = CompactionId('context-compaction')
    const range = { start: input.seq, end: input.seq }
    const compact = [{ type: 'text', text: 'Replacement summary' }] as const
    session.append('compaction/start', { compactionId, turn: 1 })
    session.append('compaction/summary', {
      compactionId, provider: 'mock', model: 'compact', summary: [...compact],
      shadowedRange: range, shadowedSeqs: [input.seq], shadowedTokenCount: 10, usage,
    })
    session.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [...compact],
    }), { surfaceOp: { op: 'replace', startSeq: input.seq, endSeq: input.seq }, sourceEventSeqs: [input.seq] })
    session.append('compaction/end', { compactionId, turn: 1 })
    const finished = session.append('assistant/message', { turn: 1, step: 1, stream: [], usage,
      message: createAssistantMessage({ source: { provider: 'mock', model: 'fixture' }, content: [
        { type: 'reasoning', text: 'reasoning' },
        { type: 'tool-call', id: ToolCallId('sample'), name: 'list_files', arguments: '{}' },
      ] }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    const events = session.snapshotEvents()
    const view = inspectNativeContext(events, 0, true)
    expect(view.steps.map(step => step.attempt)).toEqual([1, 2])
    expect(view.summary.totals?.total).toBe(45)
    expect(view.activity.find(event => event.kind === 'compaction')?.state).toBe('ok')
    expect(nativeContextDetail(events, { seq: finished.seq }).items.map(row => row.text)).toEqual([
      'system instructions', 'Replacement summary',
    ])
    expect(nativeContextDetail(events, {}).items.map(row => row.text)).toEqual([
      'system instructions', 'Replacement summary', 'reasoning', '{}',
    ])
  })

  it('reports a deliberately bounded activity ledger', () => {
    const session = Session.create(SessionId('context-ledger'))
    for (let index = 0; index < 10; index++) {
      session.append('tool/call', { turn: 1, step: 1, name: 'bash', callId: ToolCallId(`call-${index}`),
        arguments: JSON.stringify({ command: `task-${index} --version` }),
      })
    }
    const summary = inspectNativeContext(session.snapshotEvents(), 0, false).summary
    expect(summary.ledgersTruncated).toBe(true)
    expect(summary.days[0]).toMatchObject({ tools: 10, toolNames: [{ name: 'bash', count: 10 }] })
    expect(summary.days[0]?.programs).toHaveLength(8)
  })

  it('inspects attachment references and skips an empty system or assistant message', () => {
    const session = Session.create(SessionId('context-attachment-description'))
    const emptySystem = session.append('system/message', {
      turn: 1, step: 1, message: createSystemMessage('', 'test'),
    }, { surfaceOp: 'append' })
    const attachment = { attachmentId: AttachmentId('0'.repeat(64)), bytes: 100, name: 'example.png',
      mediaType: 'image/png', width: 4, height: 4,
    } as const
    session.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'image', attachment }],
    }), { surfaceOp: 'append' })
    session.append('assistant/message', { turn: 1, step: 1, stream: [],
      message: createAssistantMessage({ source: { provider: 'mock', model: 'fixture' }, content: [] }),
    }, { surfaceOp: 'append' })
    const page = nativeContextDetail(session.snapshotEvents(), {})
    expect(page.items).toHaveLength(1)
    expect(page.items[0]?.category).toBe('user')
    expect(page.items[0]).toMatchObject({ text: '', attachments: [
      { type: 'image', bytes: 100, name: 'example.png', mediaType: 'image/png', width: 4, height: 4 },
    ] })
    expect(page.items[0]?.attachments?.[0]).not.toHaveProperty('attachmentId')
    session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('Use attachment metadata', 'test') }, {
      surfaceOp: { op: 'replace', startSeq: emptySystem.seq, endSeq: emptySystem.seq }, sourceEventSeqs: [emptySystem.seq],
    })
    const summary = inspectNativeContext(session.snapshotEvents(), 0, true).summary
    expect(summary.composition.system).toBeGreaterThan(0)
    expect(summary.composition.user).toBe(page.items[0]?.tokens)
  })

  it('projects durable collaboration, tasks and injected skill evidence', () => {
    const teamId = 'team-fixture'
    const attachment = { attachmentId: AttachmentId('3'.repeat(64)), bytes: 100, name: 'example.png',
      mediaType: 'image/png', width: 4, height: 4,
    } as const
    const message = {
      id: 'message-1', senderId: 'parent', senderName: 'Planner', targetId: 'child',
      content: [{ type: 'text', text: 'Please inspect this change' }, { type: 'image', attachment }] as const,
    }
    const task = {
      id: 'task-1', revision: 1, subject: 'Verify results', description: 'Check the fixture', status: 'in_progress',
      ownerId: 'child', blockedBy: ['task-2'], writeScopes: [],
    }
    const injected = createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Review skill instructions' }],
    })
    const records = [
      { type: 'team/task', data: { version: 2, teamId, task } },
      { type: 'team/message/queued', data: { version: 2, teamId, message } },
      { type: 'team/message/delivered', data: { version: 2, teamId, messageId: message.id, targetId: 'child' } },
      { type: 'user/message', surfaceOp: 'append', data: {
        ...createUserMessage({ source: { kind: 'user' }, content: [...message.content] }),
        source: { kind: 'team-message', teamId, messageId: message.id, senderId: message.senderId, senderName: message.senderName },
      } },
      { type: 'user/message', surfaceOp: 'append', data: {
        ...injected, source: { kind: 'skill-invocation', form: 'instructions', name: 'review' },
      } },
      { type: 'team/message/queued', data: { version: 2, teamId,
        message: { ...message, id: 'attachment-only', content: [{ type: 'image', attachment }, { type: 'text' }] },
      } },
    ].map((record, seq) => parseSessionEvent({ ...record, seq, time: 1 }, seq))
    const view = inspectNativeContext(records, 0, true)
    expect(view.activity).toMatchObject([
      { kind: 'task', label: 'Verify results', taskStatus: 'in_progress', participant: 'child', dependencies: ['task-2'] },
      { kind: 'message', participant: 'Planner', target: 'child', text: 'Please inspect this change' },
      { kind: 'message', label: 'team/message/delivered' }, { kind: 'message', participant: 'Planner', text: 'Please inspect this change' },
      { kind: 'skill', label: 'skill-invocation' },
      { kind: 'message', participant: 'Planner', target: 'child' },
    ])
    expect(view.activity.at(-1)?.text).toBeUndefined()
    expect(view.summary.days[0]?.skills).toEqual([{ name: 'review', count: 1 }])
    expect(view.summary.composition.skills).toBeGreaterThan(0)
  })

  it('keeps the child task and its recorded relay separate from inherited and runtime instructions', () => {
    const senderSessionId = SessionId('child')
    const input = (text: string, extra?: string) => createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'text', text }, ...(extra === undefined ? [] : [{ type: 'text' as const, text: extra }]),
    ] })
    const records = [
      { type: 'user/message', surfaceOp: 'append', data: input('Inherited parent task') },
      { type: 'user/message', surfaceOp: 'append', data: input('Verify the left column', 'Runtime relay instructions') },
      { type: 'user/message', surfaceOp: 'append', data: {
        ...input('Agent child sent a message: ', 'The checks passed'), source: { kind: 'agent-message', form: 'relay', senderSessionId },
      } },
      { type: 'user/message', surfaceOp: 'append', data: {
        ...input('Settled child result'), source: { kind: 'subagent-settled', form: 'result', senderSessionId },
      } },
    ].map((record, seq) => parseSessionEvent({ ...record, seq, time: 1 }, seq))
    const view = inspectNativeContext(records, 1, true)
    expect(view.purpose).toBe('Verify the left column')
    expect(view.activity).toMatchObject([{ kind: 'message', senderSessionId, text: 'The checks passed' }, { kind: 'message', senderSessionId, text: 'Settled child result' }])
    expect(inspectNativeContext(records, 1, false).purpose).toBeUndefined()
  })

  it('projects only visible text from completed child work', () => {
    const session = Session.create(SessionId('fleet-child-output'))
    const source = { provider: 'mock', model: 'fixture' }
    const appendAnswer = (turn: number, text: string) => {
      session.append('assistant/message', { turn, step: 1, stream: [], message: createAssistantMessage({
        source, content: [{ type: 'reasoning', text: 'Private reasoning' }, { type: 'text', text }],
      }) }, { surfaceOp: 'append' })
    }
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    appendAnswer(1, 'Inherited parent result')
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const inheritedCount = session.snapshotEvents().length
    expect(inspectNativeContext(session.snapshotEvents(), inheritedCount, true).completedOutput).toBeUndefined()

    session.append('turn/start', { turn: 2 })
    session.append('step/start', { turn: 2, step: 1 })
    appendAnswer(2, 'Verified the changes')
    expect(inspectNativeContext(session.snapshotEvents(), inheritedCount, true).completedOutput).toBeUndefined()
    session.append('step/end', { turn: 2, step: 1 })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    expect(inspectNativeContext(session.snapshotEvents(), inheritedCount, true).completedOutput).toBe('Verified the changes')
    expect(inspectNativeContext(session.snapshotEvents(), inheritedCount, false).completedOutput).toBeUndefined()
  })

  it('attributes a returned tool result only when durable metadata identifies the child and completion', () => {
    const session = Session.create(SessionId('fleet-parent-tool-result'))
    const senderSessionId = SessionId('fleet-one-shot-child')
    for (const [call, meta] of [
      ['unknown', { kind: 'subagent', externalChildId: 'external', stopReason: 'completed' }],
      ['pending', { kind: 'subagent', childSessionId: senderSessionId, jobId: 'job' }],
      ['empty', { kind: 'subagent', childSessionId: senderSessionId, stopReason: 'completed' }],
      ['returned', { kind: 'subagent', childSessionId: senderSessionId, stopReason: 'completed' }],
    ] as const) {
      session.append('tool/result', { turn: 1, step: 1, meta, message: createToolResultMessage({
        callId: ToolCallId(call), content: call === 'empty' ? [] : [{ type: 'text', text: call }], isError: false,
      }) }, { surfaceOp: 'append' })
    }
    expect(inspectNativeContext(session.snapshotEvents(), 0, true).activity).toMatchObject([
      { kind: 'message', label: 'subagent-output', senderSessionId, text: 'returned' },
    ])
  })

  it('keeps incomplete coordination evidence local to the affected record', () => {
    const received = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Received directly' }] })
    const records = [
      { type: 'team/task', data: { version: 2, teamId: 'archive', task: { id: 'task-1' } } },
      { type: 'team/message/queued', data: { version: 2, teamId: 'archive', message: { id: 'message-1' } } },
      { type: 'subagent/descriptor', data: { version: 4, label: 3 } },
      { type: 'subagent/descriptor', data: { version: 4, mode: 'one-shot', provider: 'spawn' } },
      { type: 'subagent/catalog', data: { version: 0, mode: 'continuable', childId: 'local-child', childCreatedAt: 1, label: 'Review' } },
      { type: 'subagent/external-start', data: {
        version: 0, id: 'external-child', provider: 'fixture', remoteId: 'fixture-remote', label: 'External review',
        parentSessionId: 'root', parentEpoch: 'initial', rootSessionId: 'root', rootEpoch: 'initial', startedAt: 1,
      } },
      { type: 'subagent/external-end', data: {
        version: 0, id: 'external-child', provider: 'fixture', remoteId: 'fixture-remote', stopReason: 'completed', finishedAt: 1,
      } },
      { type: 'team/task', data: { version: 2, teamId: 'archive', task: {
        id: 'task-2', revision: 1, subject: 'Unassigned task', description: '', status: 'pending', blockedBy: [], writeScopes: [],
      } } },
      { type: 'user/message', surfaceOp: 'append', data: {
        ...received, source: { kind: 'team-message', teamId: 'archive', messageId: 'message-1', senderId: 'sender' },
      } },
      { type: 'user/message', surfaceOp: 'append', data: createUserMessage({
        source: { kind: 'plugin', plugin: 'profile', form: 'instructions' }, content: [{ type: 'text', text: 'Workspace rules' }],
      }) },
      { type: 'user/message', surfaceOp: 'append', data: {
        ...received, source: { kind: 'skill-invocation', form: 'instructions', name: '' },
      } },
    ].map((record, seq) => parseSessionEvent({ ...record, seq, time: 1 }, seq))
    const view = inspectNativeContext(records, 0, true)
    expect(view.activity).toMatchObject([
      { kind: 'agent', label: 'subagent/descriptor' }, { kind: 'agent', label: 'subagent/descriptor', text: 'one-shot' },
      { kind: 'agent', label: 'Review', target: 'local-child' },
      { kind: 'agent', label: 'External review', target: 'external-child' },
      { kind: 'agent', label: 'subagent/external-end', target: 'external-child', text: 'completed' },
      { kind: 'task', label: 'Unassigned task', taskStatus: 'pending' },
      { kind: 'message', text: 'Received directly' }, { kind: 'injection', label: 'plugin', text: 'Workspace rules' },
      { kind: 'skill', label: 'skill-invocation' },
    ])
    expect(view.activity.find(row => row.label === 'Unassigned task')?.participant).toBeUndefined()
    expect(view.activity.find(row => row.label === 'External review')?.text).toBeUndefined()
    expect(view.summary.days[0]?.skills).toEqual([])
  })

  it('joins recorded workflow members by run and member sequence across activity pages', () => {
    const records = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'step/start', data: { turn: 1, step: 1 } },
      { type: 'tool-workflow/run-start', data: { runId: 'review', name: 'Review changes' } },
      { type: 'tool-workflow/agent-start', data: { runId: 'review', seq: 1, label: 'Inspect parser', childId: 'child-a', phase: 'Scan' } },
      { type: 'tool-workflow/run-start', data: { runId: 'docs', name: 'Review docs' } },
      { type: 'tool-workflow/agent-start', data: { runId: 'docs', seq: 1, label: 'Inspect guide', childId: 'child-b' } },
      { type: 'tool-workflow/agent-end', data: { runId: 'review', seq: 1, outcome: 'failed' } },
      { type: 'tool-workflow/run-end', data: { runId: 'review', stopReason: 'error' } },
      { type: 'step/end', data: { turn: 1, step: 1 } },
    ].map((record, seq) => parseSessionEvent({ ...record, seq, time: seq }, seq))
    const view = inspectNativeContext(records, 0, true)
    expect(view.activity).toMatchObject([
      { kind: 'agent', label: 'Review changes', workflow: { runId: 'review', status: 'started' } },
      { kind: 'task', label: 'Inspect parser', target: 'child-a', delegated: true, workflow: { member: 1, phase: 'Scan', status: 'dispatched' } },
      { kind: 'agent', label: 'Review docs', workflow: { runId: 'docs', status: 'interrupted' } },
      { kind: 'task', label: 'Inspect guide', target: 'child-b', delegated: true, workflow: { member: 1, status: 'interrupted' } },
      { kind: 'task', label: 'Inspect parser', target: 'child-a', workflow: { runId: 'review', member: 1, phase: 'Scan', status: 'failed' } },
      { kind: 'agent', label: 'Review changes', workflow: { runId: 'review', status: 'failed' } },
    ])
    expect(inspectNativeContext(records, 0, true, { activityBefore: 6 }).activity).toEqual(view.activity.slice(0, 4))
    expect(inspectNativeContext(records.slice(0, 6), 0, true).activity[3]?.workflow?.status).toBe('dispatched')
    expect(inspectNativeContext(records, records.length, true).activity).toEqual([])
  })

  it('only interrupts workflow runs on the owning close and keeps independently stored settlements readable', () => {
    const records = [
      { type: 'turn/start', data: { turn: 3 } },
      { type: 'tool-workflow/run-start', data: { runId: 'owner', name: 'Workflow' } },
      { type: 'step/start', data: { turn: 3, step: 1 } },
      { type: 'step/end', data: { turn: 3, step: 1 } },
      { type: 'tool-workflow/agent-start', data: { runId: 'member-only', seq: 1, label: 'Archived task', childId: 'archived-child' } },
      { type: 'tool-workflow/agent-start', data: { runId: 'owner', seq: 1, label: 'Wait for outcome', childId: 'main-child' } },
      { type: 'tool-workflow/run-end', data: { runId: 'owner', stopReason: 'cancelled' } },
      { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
      { type: 'tool-workflow/agent-end', data: { runId: 'archived', seq: 2, outcome: 'completed' } },
      { type: 'tool-workflow/run-end', data: { runId: 'archived', stopReason: 'completed' } },
    ].map((record, seq) => parseSessionEvent({ ...record, seq, time: seq }, seq))
    const view = inspectNativeContext(records, 0, true)
    expect(view.activity).toMatchObject([
      { kind: 'agent', label: 'Workflow', workflow: { status: 'started' } },
      { kind: 'task', label: 'Archived task', target: 'archived-child', workflow: { status: 'interrupted' } },
      { kind: 'task', label: 'Wait for outcome', target: 'main-child', workflow: { status: 'interrupted' } },
      { kind: 'agent', label: 'Workflow', workflow: { status: 'cancelled' } },
      { kind: 'task', label: 'tool-workflow/agent-end', workflow: { member: 2, status: 'completed' } },
      { kind: 'agent', label: 'tool-workflow/run-end', workflow: { status: 'completed' } },
    ])
  })

  it('retains model-free pruning and failed or unreported compaction as separate evidence', () => {
    const session = Session.create(SessionId('context-prune'))
    const append = (text: string) => session.append('user/message', createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const first = append('An old paragraph')
    const retained = append('A newer paragraph')
    const compactionId = CompactionId('context-unreported')
    const rewrite = (target: typeof first, text: string) => session.append('user/message', createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'user' },
    }), { surfaceOp: { op: 'replace', startSeq: target.seq, endSeq: target.seq }, sourceEventSeqs: [target.seq] })
    session.append('compaction/prune', {
      shadowedRange: { start: first.seq, end: first.seq }, shadowedSeqs: [first.seq], shadowedTokenCount: 8,
    })
    rewrite(first, 'Pruned')
    session.append('compaction/start', { compactionId, turn: null })
    session.append('compaction/summary', {
      compactionId, summary: [{ type: 'text', text: 'Summarized' }],
      shadowedRange: { start: retained.seq, end: retained.seq }, shadowedSeqs: [retained.seq], shadowedTokenCount: 6,
      provider: 'mock', model: 'fixture', llmStreamCall: true, rawOutput: [{ type: 'text', text: 'Summarized' }],
    })
    rewrite(retained, 'Summarized')
    session.append('compaction/end', { compactionId, turn: null })
    const failure = CompactionId('context-failed')
    session.append('compaction/start', { compactionId: failure, turn: null })
    session.append('compaction/end', { compactionId: failure, turn: null, error: 'Provider declined the request' })
    const events = session.snapshotEvents()
    const view = inspectNativeContext(events, 0, true)
    expect(view.summary.missingUsage).toBe(1)
    expect(view.summary.totals).toBeUndefined()
    expect(view.activity).toMatchObject([
      { kind: 'pruning' }, { kind: 'compaction', state: 'ok' },
      { kind: 'compaction', state: 'failed', text: 'Provider declined the request' },
    ])
    expect(nativeContextDetail(events, {}).items.map(item => item.text)).toEqual(['Pruned', 'Summarized'])
    expect(inspectNativeContext(events, events.length, true).summary.missingUsage).toBe(0)
  })

  it('pages older requests and events by sequence without reemitting the boundary row', () => {
    const session = Session.create(SessionId('context-paging'))
    for (let step = 1; step <= 520; step++) {
      session.append('step/start', { turn: 1, step })
      session.append('request/context', { provider: 'mock', model: `fixture-${step}` })
      session.append('assistant/message', {
        turn: 1, step, stream: [], usage: { inputTokens: 8, outputTokens: 2, cacheReadTokens: 3 },
        message: createAssistantMessage({ source: { provider: 'mock', model: `fixture-${step}` }, content: [] }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step })
    }
    const events = session.snapshotEvents()
    const latest = inspectNativeContext(events, 0, true)
    const earlier = inspectNativeContext(events, 0, true, {
      stepsBefore: latest.olderSteps,
      activityBefore: latest.olderActivity,
    })
    expect(latest.steps).toHaveLength(256)
    expect(latest.activity).toHaveLength(256)
    expect(earlier.steps).toHaveLength(256)
    expect(earlier.steps[0]?.step).toBe(9)
    expect(earlier.steps.at(-1)?.step).toBe(264)
    const oldest = inspectNativeContext(events, 0, true, {
      stepsBefore: earlier.olderSteps,
      activityBefore: earlier.olderActivity,
    })
    expect(oldest.steps.map(step => step.step)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(oldest.activity.map(event => event.text)).toEqual(oldest.steps.map(step => `mock / fixture-${step.step}`))
    expect(oldest.olderSteps).toBeUndefined()
    expect(oldest.summary.totals).toMatchObject({ total: 6760, incomplete: 520 })
  })

  it('prices exact provider buckets and preserves reported zero and unknown usage', () => {
    const session = Session.create(SessionId('context-prices'))
    const provider = 'deepseek-official'
    const model = 'deepseek-v4-flash'
    const rates = catalogTokenRates(provider, 'deepseek-flash')
    if (rates === undefined) throw new Error('Fixture model needs a catalog price')
    const settle = (step: number, key: string, usage: TokenUsage): void => {
      session.append('step/start', { turn: 1, step })
      session.append('assistant/message', { turn: 1, step, stream: [], usage,
        message: createAssistantMessage({ source: { provider: key, model }, content: [] }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step })
    }
    settle(1, provider, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 7, cacheWriteTokens: 3 })
    settle(2, provider, { inputTokens: 0, outputTokens: 0, totalTokens: 0 })
    settle(3, provider, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 7 })
    settle(4, 'fixture-provider', { inputTokens: 10, outputTokens: 5, totalTokens: 15 })
    settle(5, provider, { inputTokens: 10, outputTokens: 5, totalTokens: 1 })
    const view = inspectNativeContext(session.snapshotEvents(), 0, true)
    const estimatedUsd = (10 * rates.input + 5 * rates.output + 7 * rates.cacheRead + 3 * rates.cacheWrite) / 1_000_000
    expect(view.steps.map(row => row.usage?.estimatedUsd)).toEqual([estimatedUsd, 0, undefined, undefined, undefined])
    expect(view.steps[1]?.usage).toMatchObject({ total: 0, cacheRead: 0, cacheWrite: 0, incomplete: 0 })
    expect(view.steps[2]?.usage).toMatchObject({ total: 22, incomplete: 1, unpriced: 1 })
    expect(view.summary).toMatchObject({ missingUsage: 1, totals: { total: 62, estimatedUsd, unpriced: 2 } })
  })

  it('prices newly cataloged requests without configured quotes and selects tiers from total prompt tokens', () => {
    const session = Session.create(SessionId('context-installed-models'))
    const samples = [
      { provider: 'openai', model: 'gpt-6.2-sol', input: 271_996, price: 0.5440048 },
      { provider: 'openai', model: 'gpt-6.2-sol', input: 271_997, price: 1.0880086 },
      { provider: 'azure', model: 'gpt-6.1-terra', input: 10, price: 0.0000164 },
      { provider: 'anthropic', model: 'claude-fable-5-2', input: 10, price: 0.0001306 },
      { provider: 'openrouter', model: 'moonshotai/kimi-k3.1-pro', input: 10, price: 0.00001187 },
      { provider: 'moonshotai', model: 'kimi-k3.1-pro', input: 10, price: 0.0000306 },
      { provider: 'openai', model: 'gpt-4.1-nano', input: 10, price: 0.000001475 },
      { provider: 'anthropic', model: 'claude-sonnet-4-5', input: 10, price: 0.00004965 },
      { provider: 'magpie', model: 'gpt-6.2-sol', input: 10, price: undefined },
    ]
    for (const [index, sample] of samples.entries()) {
      const step = index + 1
      session.append('step/start', { turn: 1, step })
      session.append('assistant/message', { turn: 1, step, stream: [],
        usage: { inputTokens: sample.input, outputTokens: 1, cacheReadTokens: 3, cacheWriteTokens: 1 },
        message: createAssistantMessage({ source: { provider: sample.provider, model: sample.model }, content: [] }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step })
    }
    const view = inspectNativeContext(session.snapshotEvents(), 0, true)
    expect(view.steps).toHaveLength(samples.length)
    for (const [index, sample] of samples.entries()) {
      const price = view.steps[index]?.usage?.estimatedUsd
      if (sample.price === undefined) expect(price).toBeUndefined()
      else expect(price).toBeCloseTo(sample.price, 12)
    }
    expect(view.summary.totals?.unpriced).toBe(1)
    const override = inspectNativeContext(session.snapshotEvents(), 0, true, {},
      provider => provider === 'openai' ? { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } : undefined)
    expect(override.steps[1]?.usage?.estimatedUsd).toBe(0.271998)
  })

  it('prices saved exact routes and leaves billed cache buckets without a quote unavailable', () => {
    const session = Session.create(SessionId('context-saved-prices'))
    const model = 'vendor/model'
    const gateway = 'my-gateway'
    const save = (step: number, provider: string, usage: TokenUsage): void => {
      session.append('step/start', { turn: 1, step })
      session.append('assistant/message', { turn: 1, step, stream: [], usage,
        message: createAssistantMessage({ source: { provider, model }, content: [] }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step })
    }
    save(1, gateway, { inputTokens: 20, outputTokens: 10, cacheReadTokens: 12, totalTokens: 42 })
    save(2, gateway, { inputTokens: 20, outputTokens: 10, cacheWriteTokens: 5, totalTokens: 35 })
    save(3, gateway, { inputTokens: 0, outputTokens: 0, totalTokens: 0 })
    save(4, 'other-gateway', { inputTokens: 20, outputTokens: 10, totalTokens: 30 })
    const events = session.snapshotEvents()
    const configured = (provider: string, id: string) =>
      provider === gateway && id === model ? { input: 2, output: 10, cacheRead: 0 } : undefined
    const view = inspectNativeContext(events, 0, true, {}, configured)
    expect(view.steps.map(step => step.usage?.estimatedUsd)).toEqual([0.00014, undefined, 0, undefined])
    expect(view.summary.totals).toMatchObject({ estimatedUsd: 0.00014, total: 107, unpriced: 2 })
    expect(view.summary.days[0]?.usage?.estimatedUsd).toBe(0.00014)
    expect(inspectNativeContext(events, 0, false, {}, configured).summary).toEqual(view.summary)
    expect(inspectNativeContext(events, 0, false).summary.totals).not.toHaveProperty('estimatedUsd')
  })

  it('infers missing cache splits only from exact totals and retains known prices beside unavailable ones', () => {
    const session = Session.create(SessionId('context-cache-rates'))
    const samples = [
      { provider: 'deepseek-official', model: 'deepseek-flash', usage: { cacheReadTokens: 1 } },
      { provider: 'deepseek-official', model: 'deepseek-flash', usage: { totalTokens: 20, cacheWriteTokens: 2 } },
      { provider: 'deepseek-official', model: 'deepseek-flash', usage: { totalTokens: 20, cacheReadTokens: 5 } },
      { provider: 'deepseek-official', model: 'deepseek-flash', usage: { totalTokens: 20 } },
      { provider: 'groq', model: 'qwen/qwen3.8-27b', usage: { totalTokens: 20 } },
    ]
    for (const [index, sample] of samples.entries()) {
      const step = index + 1
      session.append('step/start', { turn: 1, step })
      session.append('assistant/message', { turn: 1, step, stream: [],
        usage: { inputTokens: 10, outputTokens: 3, reasoningTokens: 2, ...sample.usage },
        message: createAssistantMessage({ source: { provider: sample.provider, model: sample.model }, content: [] }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step })
    }
    const view = inspectNativeContext(session.snapshotEvents(), 0, true)
    expect(view.steps[0]?.usage?.estimatedUsd).toBeUndefined()
    expect(view.steps[1]?.usage).toMatchObject({ cacheRead: 5, cacheWrite: 2, unpriced: 0 })
    expect(view.steps[2]?.usage).toMatchObject({ cacheRead: 5, cacheWrite: 2, unpriced: 0 })
    expect(view.steps[3]?.usage).toMatchObject({ total: 20, unpriced: 1 })
    expect(view.steps[3]?.usage?.estimatedUsd).toBeUndefined()
    expect(view.steps[4]?.usage?.estimatedUsd).toBeGreaterThan(0)
    expect(view.summary.totals).toMatchObject({ total: 94, reasoning: 10, unpriced: 2 })
    expect(view.summary.totals?.estimatedUsd).toBeGreaterThan(0)
  })

  it('counts paired and completed-only PTC commands once in both views', () => {
    const session = Session.create(SessionId('context-ptc-programs'))
    const root = ToolCallId('ptc')
    const start = { rootCallId: root, parentCallId: root, subCallId: ToolCallId('ptc:1'),
      name: 'bash', arguments: { command: 'git status' } }
    const paired = session.append('tool/ptc-dispatch-start', start)
    session.append('tool/ptc-dispatch', { ...start, isError: false,
      content: [{ type: 'text', text: 'status\n[timed out after 20ms]\n[exit code: 124]' }],
    })
    const historical = session.append('tool/ptc-dispatch', {
      ...start, subCallId: ToolCallId('ptc:2'), arguments: { command: 'ls' }, isError: false, content: [],
    })
    session.append('tool/call', { turn: 1, step: 1, callId: root, name: 'run_code',
      arguments: '{"code":"const files = await tools.glob({ pattern: \'*.md\' }); return files"}',
    })
    const events = session.snapshotEvents()
    const summary = inspectNativeContext(events, 0, false).summary
    const detail = inspectNativeContext(events, 0, true)
    expect(detail.summary).toEqual(summary)
    expect(summary.days).toEqual([expect.objectContaining({ tools: 3,
      toolNames: [{ name: 'bash', count: 2 }, { name: 'run_code', count: 1 }],
      programs: [{ name: 'git', count: 1 }, { name: 'ls', count: 1 }],
    })])
    expect(detail.activity).toEqual([
      expect.objectContaining({ seq: paired.seq, kind: 'command', state: 'timedOut', exitCode: 124 }),
      expect.objectContaining({ seq: historical.seq, kind: 'command', state: 'ok' }),
      expect.objectContaining({ label: 'run_code', kind: 'command', state: 'pending' }),
    ])
    const inherited = inspectNativeContext(events, paired.seq + 1, true)
    expect(inherited.summary.days[0]?.programs).toEqual([{ name: 'ls', count: 1 }])
    const inheritedCompletion = inspectNativeContext(events, historical.seq + 1, true)
    expect(inheritedCompletion.summary.days[0]?.programs).toEqual([])
    expect(inheritedCompletion.activity).toEqual([expect.objectContaining({ label: 'run_code' })])
  })

  it('pairs shell and filesystem evidence with the durable tool outcomes', () => {
    const { session } = sampleSession()
    const shell = ToolCallId('shell')
    const file = ToolCallId('file')
    const background = ToolCallId('background')
    const harmless = ToolCallId('harmless')
    session.append('tool/call', { turn: 1, step: 1, callId: shell, name: 'bash', arguments: '{"command":"ls -l"}' })
    session.append('tool/call', { turn: 1, step: 1, callId: file, name: 'write', arguments: '{"file_path":"example.md"}' })
    session.append('tool/call', { turn: 1, step: 1, callId: background, name: 'bash', arguments: '{"command":"sleep 5"}' })
    session.append('tool/call', { turn: 1, step: 1, callId: harmless, name: 'bash', arguments: '{"command":"echo json"}' })
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
      callId: background, content: [{ type: 'text', text: 'started background job example' }], isError: false,
    }) }, { surfaceOp: 'append' })
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
      callId: harmless, content: [{ type: 'text', text: '{"exitCode":2}' }], isError: false,
    }) }, { surfaceOp: 'append' })
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
      callId: shell, content: [{ type: 'text', text: 'failure\n[exit code: 2]' }], isError: false,
    }) }, { surfaceOp: 'append' })
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
      callId: file, content: [{ type: 'text', text: 'saved it' }], isError: false,
    }), meta: { diffs: [{ path: 'example.md', oldText: 'same\nbefore', newText: 'same\nafter\nadded' }] } }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    const result = inspectNativeContext(session.snapshotEvents(), 0, true)
    expect(result.activity).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'command', text: 'ls -l', state: 'failed', exitCode: 2 }),
      expect.objectContaining({ kind: 'command', text: 'sleep 5', state: 'background' }),
      expect.objectContaining({ kind: 'command', text: 'echo json', state: 'ok', exitCode: 0 }),
      expect.objectContaining({ kind: 'file', text: 'example.md', state: 'ok', addedLines: 2, removedLines: 1 }),
    ]))
    expect(result.summary.days.flatMap(day => day.programs)).toEqual([
      { name: 'echo', count: 1 }, { name: 'ls', count: 1 }, { name: 'sleep', count: 1 },
    ])
    expect(result.steps[0]?.toolMs).toBeGreaterThanOrEqual(0)
    expect(nativeContextDetail(session.snapshotEvents(), {}).items.some(item => item.category === 'toolResults'
      && item.text === 'saved it')).toBe(true)
  })

  it('keeps shell signals, failed commands and file evidence without previewable paths', () => {
    const session = Session.create(SessionId('context-tools-world'))
    const fixtures = [
      { name: 'pwsh', args: '{"command":"Get-Content"}', output: 'stopped\n[killed by signal: SIGTERM]', failed: false },
      { name: 'bash', args: '{partial JSON', output: 'Rejected tool arguments', failed: true },
      { name: 'run_code', args: '{"program":"await tools.read()"}', output: 'interpreter result', failed: false },
      { name: 'str_replace_editor', args: '{"command":"create","path":"new.txt"}', output: 'created', failed: false,
        meta: { diffs: [{ oldText: null, newText: 'new item' }] } },
      { name: 'read_file', args: '{"file_path":"/somewhere/outside.txt"}', output: 'read', failed: false, meta: { diffs: [] } },
      { name: 'glob', args: '{"pattern":"*.md"}', output: 'file', failed: false, meta: { diffs: 'bad metadata' } },
      { name: 'grep', args: '[]', output: 'Invalid directory', failed: true, meta: { diffs: [] } },
      { name: 'custom_tool', args: '{}', output: 'tool', failed: false },
    ]
    for (const [index, row] of fixtures.entries()) {
      const callId = ToolCallId(`tool-${index}`)
      session.append('tool/call', { turn: 1, step: 1, callId, name: row.name, arguments: row.args })
      session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId,
        content: [{ type: 'text', text: row.output }], isError: row.failed,
      }), ...row.meta === undefined ? {} : { meta: row.meta } }, { surfaceOp: 'append' })
    }
    const view = inspectNativeContext(session.snapshotEvents(), 0, true)
    expect(view.activity).toMatchObject([
      { label: 'pwsh', text: 'Get-Content', state: 'failed' },
      { label: 'bash', state: 'failed' }, { label: 'run_code', state: 'ok', text: 'await tools.read()' },
      { label: 'create', state: 'ok', addedLines: 1, removedLines: 0, filePath: 'new.txt' },
      { label: 'read_file', state: 'ok', text: '/somewhere/outside.txt' },
      { label: 'glob', state: 'ok', text: '*.md' }, { label: 'grep', state: 'failed' },
    ])
    expect(view.activity.find(row => row.label === 'read_file')?.filePath).toBeUndefined()
    expect(view.activity.find(row => row.label === 'read_file')?.addedLines).toBeUndefined()
    expect(view.summary.days[0]?.programs).toEqual([{ name: 'Get-Content', count: 1 }])
    const inherited = inspectNativeContext(session.snapshotEvents(), 3, true)
    expect(inherited.activity.some(row => row.label === 'pwsh' || row.label === 'bash')).toBe(false)
  })
})

it('ignores an errored child tool result', () => {
  const session = Session.create(SessionId('fleet-parent-tool-error'))
  session.append('tool/result', { turn: 1, step: 1, meta: { kind: 'subagent', childSessionId: SessionId('child'), stopReason: 'completed' },
    message: createToolResultMessage({ callId: ToolCallId('bad'), content: [{ type: 'text', text: 'nope' }], isError: true }) },
  { surfaceOp: 'append' })
  expect(inspectNativeContext(session.snapshotEvents(), 0, true).activity).toEqual([])
})
