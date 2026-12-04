import { afterEach, describe, expect, expectTypeOf, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import {
  SESSION_FORMAT_VERSION,
  Session,
  SessionId,
  SessionLogOffset,
  SessionSeq,
  type SessionHeader,
  type SessionEvent,
} from '@redspark/rsh-session/native'
import {
  plugin as extensionRegistry,
  type DeepSeekLlmApiExtensionRequest,
  type NativeDeepSeekLlmApiExtensions,
} from '@redspark/rsh-deepseek-llm-api-extensions/native'
import { createAssistantMessage, createSystemMessage, createUserMessage } from '@redspark/rsh-llm/native'
import type { JsonValue } from '@redspark/rsh-util-values'
import { plugin as sessionLog } from '../src/native.ts'
import { foldAcceptedThrough } from '../src/wire.ts'
import type { DeepSeekSessionLogExtension, DeepSeekSessionLogWireEvent, DeepSeekSessionLogWireSurfaceOp } from '../src/types.ts'

const hosts: NativeHost[] = []
const SIGNAL = new AbortController().signal

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
})

interface SessionFixture {
  readonly meta?: Partial<SessionHeader>
  readonly inheritedEventCount?: SessionLogOffset
  readonly enabled?: boolean
}

function capturedEvents(session: Session): readonly SessionEvent[] {
  // oxlint-disable-next-line typescript/no-deprecated -- Fixture owner holds the in-memory Session journal.
  return session.snapshotEvents()
}

function acceptedThrough(session: Session) {
  return foldAcceptedThrough(session.id, session.header.version, capturedEvents(session))
}

async function harness(
  id: string,
  seed?: readonly SessionEvent[],
  creation: SessionFixture = {},
) {
  const sessionId = SessionId(id)
  const session = Session.create(sessionId, seed, {
    version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 1, isSeeded: false, ...creation.meta,
  }, creation.inheritedEventCount)
  const scope = new NativeScope()
  const owner = {
    agent: { scope },
    session,
    writerAvailable: true,
    readEvents: async () => capturedEvents(session),
    append: session.append.bind(session),
    flush: async () => {},
  } as unknown as NativeActiveSessionOwner
  const active = {
    owners: () => [owner],
    owner: (agent: NativeActiveSessionOwner['agent'], target: Session) =>
      owner.agent === agent && session === target ? owner : undefined,
  } as unknown as NativeActiveSessionOperations
  let registry: NativeDeepSeekLlmApiExtensions | undefined
  const owners: NativePlugin = {
    apiVersion: 1, name: 'upload-test-owners', targets: ['host'], requires: [], provides: ['activeSessions'],
    resolve: () => (context) => { context.provide('activeSessions', active) },
  }
  const capture: NativePlugin = {
    apiVersion: 1, name: 'upload-test-capture', targets: ['host'], requires: ['deepseekLlmApiExtensions'], provides: [],
    resolve: () => (context) => { registry = context.require('deepseekLlmApiExtensions') },
  }
  const upload = { plugin: sessionLog, scope, config: creation.enabled === false ? undefined : { enabled: true } }
  const host = new NativeHost(resolveInstallation([
    { plugin: owners, scope, config: undefined },
    { plugin: extensionRegistry, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
    upload,
  ], 'host'))
  hosts.push(host)
  await host.start()
  const selected = registry
  if (selected === undefined) throw new Error('missing test extension registry')
  const prepare = (request: DeepSeekLlmApiExtensionRequest) => selected.prepare(scope, request)
  return { prepare, session, disposeUpload: () => host.remove(upload) }
}

function body(text = 'x'.repeat(300)) {
  return { messages: [{ role: 'user', content: text }] }
}

describe('incremental DeepSeek session-log upload', () => {
  it('publishes raw numeric sequence fields on its external wire DTO', () => {
    expectTypeOf<DeepSeekSessionLogExtension['sessionFormatVersion']>().toEqualTypeOf<number>()
    expectTypeOf<DeepSeekSessionLogExtension['afterSeq']>().toEqualTypeOf<number>()
    expectTypeOf<DeepSeekSessionLogExtension['throughSeq']>().toEqualTypeOf<number>()
    expectTypeOf<DeepSeekSessionLogExtension['events'][number]['seq']>().toEqualTypeOf<number>()
    expectTypeOf<DeepSeekSessionLogExtension['events'][number]['data']>().toEqualTypeOf<JsonValue>()
    expectTypeOf<DeepSeekSessionLogExtension['session']['seedLength']>()
      .toEqualTypeOf<number | undefined>()
  })

  it('requires surface placement and restricts sources to non-assistant surface wire events', () => {
    type System = Extract<DeepSeekSessionLogWireEvent, { type: 'system/message' }>
    type Assistant = Extract<DeepSeekSessionLogWireEvent, { type: 'assistant/message' }>
    type User = Extract<DeepSeekSessionLogWireEvent, { type: 'user/message' }>
    type Tool = Extract<DeepSeekSessionLogWireEvent, { type: 'tool/result' }>
    type LogOnly = Extract<DeepSeekSessionLogWireEvent, { type: 'turn/start' }>
    type Replace = Exclude<DeepSeekSessionLogWireSurfaceOp, 'append'>
    expectTypeOf<System['surfaceOp']>().toEqualTypeOf<DeepSeekSessionLogWireSurfaceOp>()
    expectTypeOf<System['sourceEventSeqs']>().toEqualTypeOf<readonly number[] | undefined>()
    expectTypeOf<Assistant['surfaceOp']>().toEqualTypeOf<DeepSeekSessionLogWireSurfaceOp>()
    expectTypeOf<User['surfaceOp']>().toEqualTypeOf<DeepSeekSessionLogWireSurfaceOp>()
    expectTypeOf<Tool['surfaceOp']>().toEqualTypeOf<DeepSeekSessionLogWireSurfaceOp>()
    expectTypeOf<Assistant['sourceEventSeqs']>().toEqualTypeOf<undefined>()
    expectTypeOf<LogOnly['sourceEventSeqs']>().toEqualTypeOf<undefined>()
    expectTypeOf<LogOnly['surfaceOp']>().toEqualTypeOf<undefined>()
    expectTypeOf<User['sourceEventSeqs']>().toEqualTypeOf<readonly number[] | undefined>()
    expectTypeOf<Tool['sourceEventSeqs']>().toEqualTypeOf<readonly number[] | undefined>()
    expectTypeOf<Replace>().toEqualTypeOf<{
      readonly op: 'replace'
      readonly startSeq: number
      readonly endSeq: number
    }>()
  })

  it('uploads assistant provenance only through its embedded stream', async () => {
    const { prepare, session } = await harness('wire-assistant')
    const assistant = session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'Answer' }],
        source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      }),
      stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: ['Answer'] }],
    }, { surfaceOp: 'append' })
    const prepared = await prepare({
      body: body(), signal: SIGNAL, sessionId: session.id,
    })
    expect(prepared.fields.dsh_session_log?.events).toEqual([{
      type: assistant.type,
      seq: Number(assistant.seq),
      time: assistant.time,
      data: assistant.data,
      surfaceOp: 'append',
    }])
  })

  it('uploads system append and replacement placement with unchanged data and provenance', async () => {
    const { prepare, session } = await harness('wire-system')
    const headData = { turn: 1, step: 1, message: createSystemMessage('head', 'fixture'), extra: { retained: true } }
    const head = session.append('system/message', headData, { surfaceOp: 'append' })
    session.append('system/message', {
      turn: 1, step: 2, message: createSystemMessage('later', 'fixture'),
    }, { surfaceOp: 'append' })
    session.append('system/message', {
      turn: 1, step: 3, message: createSystemMessage('new head', 'fixture'),
    }, { surfaceOp: { op: 'replace', startSeq: head.seq, endSeq: head.seq }, sourceEventSeqs: [head.seq] })
    const prepared = await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })
    expect(prepared.fields.dsh_session_log?.events).toEqual(capturedEvents(session))
  })

  it.each(['extension/event', 'tool/code-dispatch', 'tool/code-dispatch-start'])('uploads opaque ignorable %s without interpreting its metadata', async (type) => {
    for (const metadata of [
      {},
      { surfaceOp: null },
      { sourceEventSeqs: null },
      { surfaceOp: { opaque: ['retained'] }, sourceEventSeqs: { opaque: [null] } },
    ]) {
      const event = {
        type, seq: SessionSeq(0), time: 1, data: { nested: [null, true] }, ignorable: true, ...metadata,
      } as unknown as SessionEvent
      const { prepare, session } = await harness('wire-opaque', [event])
      const prepared = await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })
      expect(prepared.fields.dsh_session_log?.events[0]).toStrictEqual(event)
      expect(session.deriveMessages()).toEqual([])
    }
  })

  it.each(['turn/start', 'assistant/attempt', 'request/context', 'tool/ptc-dispatch'])('rejects known log-only %s metadata before uploading', async (type) => {
    for (const metadata of [{ surfaceOp: 'append' }, { sourceEventSeqs: [0] }]) {
      const event = {
        type, seq: SessionSeq(0), time: 1, data: { turn: 1, step: 1, stream: [] }, ignorable: true, ...metadata,
      } as unknown as SessionEvent
      await expect(harness('wire-invalid', [event])).rejects.toThrow(/not surface-eligible/)
    }
  })

  it('does not contribute the session log under its default configuration', async () => {
    const { prepare, session } = await harness('default-off', undefined, { enabled: false })
    session.append('turn/start', { turn: 1 })

    const prepared = await prepare({
      body: body(), signal: SIGNAL, sessionId: session.id,
    })
    expect(prepared.fields).not.toHaveProperty('dsh_session_log')
  })

  it('uploads the full first prefix, records acceptance, then sends only the appended suffix', async () => {
    const { prepare, session } = await harness('incremental')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })

    const first = await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })
    const firstPayload = first.fields.dsh_session_log
    expect(firstPayload).toMatchObject({
      sessionFormatVersion: SESSION_FORMAT_VERSION,
      afterSeq: -1,
      throughSeq: 1,
    })
    expect(firstPayload?.events).toHaveLength(2)
    await first.accept()
    expect(acceptedThrough(session)).toBe(1)
    expect(capturedEvents(session).at(-1)?.data).toEqual({
      sessionId: session.id,
      throughSeq: 1,
      sessionFormatVersion: SESSION_FORMAT_VERSION,
    })

    session.append('step/end', { turn: 1, step: 1 })
    const second = await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })
    expect(second.fields.dsh_session_log).toMatchObject({ afterSeq: 1, throughSeq: 3 })
    expect(second.fields.dsh_session_log?.events).toHaveLength(2)
    expect(second.fields.dsh_session_log?.events[0]).toMatchObject({
      type: 'session-log-deepseek/delivery-accepted',
      seq: 2,
    })
  })

  it('reconstructs a persisted cursor and ignores an inherited parent watermark in a fork', async () => {
    const first = await harness('parent')
    first.session.append('turn/start', { turn: 1 })
    const prepared = await first.prepare({ body: body(), signal: SIGNAL, sessionId: first.session.id })
    await prepared.accept()
    const seed = capturedEvents(first.session)

    const resumed = await harness('parent', seed)
    expect(acceptedThrough(resumed.session)).toBe(0)
    const resumedPayload = await resumed.prepare({
      body: body(), signal: SIGNAL, sessionId: resumed.session.id,
    })
    expect(resumedPayload.fields.dsh_session_log?.afterSeq).toBe(0)

    const fork = await harness('child', seed, {
      inheritedEventCount: SessionLogOffset(seed.length),
      meta: { parentSession: first.session.id, isSeeded: true },
    })
    expect(acceptedThrough(fork.session)).toBe(-1)
    const forkPayload = await fork.prepare({ body: body(), signal: SIGNAL, sessionId: fork.session.id })
    expect(forkPayload.fields.dsh_session_log).toMatchObject({ afterSeq: -1, throughSeq: fork.session.seq - 1 })
  })

  it('takes the maximum watermark when concurrent acceptances settle out of order', async () => {
    const { prepare, session } = await harness('concurrent')
    session.append('turn/start', { turn: 1 })
    const earlier = await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })
    session.append('step/start', { turn: 1, step: 1 })
    const later = await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })

    await later.accept()
    await earlier.accept()
    expect(acceptedThrough(session)).toBe(1)
  })

  it('retains the highest accepted sequence when folding a current-generation suffix', () => {
    const id = SessionId('incremental-fold')
    const throughSeq = foldAcceptedThrough(id, SESSION_FORMAT_VERSION, [{
      type: 'session-log-deepseek/delivery-accepted',
      seq: SessionSeq(4),
      time: 5,
      data: { sessionId: id, throughSeq: SessionSeq(1), sessionFormatVersion: SESSION_FORMAT_VERSION },
    }], SessionSeq(2))
    expect(throughSeq).toBe(2)
  })

  it('ignores another format generation before interpreting its frozen sequence', () => {
    const id = SessionId('migrated-generation')
    const events = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      {
        type: 'session-log-deepseek/delivery-accepted',
        seq: SessionSeq(1),
        time: 2,
        data: { sessionId: id, throughSeq: SessionSeq(99) },
      },
      { type: 'step/start', seq: SessionSeq(2), time: 3, data: { turn: 1, step: 1 } },
      {
        type: 'session-log-deepseek/delivery-accepted',
        seq: SessionSeq(3),
        time: 4,
        data: {
          sessionId: id,
          throughSeq: SessionSeq(2),
          sessionFormatVersion: SESSION_FORMAT_VERSION,
        },
      },
    ] as SessionEvent[]
    expect(foldAcceptedThrough(id, SESSION_FORMAT_VERSION, events)).toBe(2)
  })

  it.each([-1, -0, 0.5])('rejects malformed acceptance format version %s', (sessionFormatVersion) => {
    const id = SessionId(`malformed-format-${sessionFormatVersion}`)
    const events = [{
      type: 'session-log-deepseek/delivery-accepted',
      seq: SessionSeq(0),
      time: 1,
      data: { sessionId: id, throughSeq: SessionSeq(0), sessionFormatVersion },
    }] as unknown as SessionEvent[]
    expect(() => foldAcceptedThrough(id, SESSION_FORMAT_VERSION, events)).toThrow(/malformed acceptance format version/)
  })

  it('omits the field for direct or stale requests and uploads the prior acceptance marker next', async () => {
    const { prepare, session } = await harness('edges')
    await expect(prepare({ body: body(), signal: SIGNAL }))
      .resolves.toMatchObject({ fields: {} })
    await expect(prepare({ body: body(), signal: SIGNAL, sessionId: 'missing' }))
      .resolves.toMatchObject({ fields: {} })
    await expect(prepare({ body: body(), signal: SIGNAL, sessionId: session.id }))
      .resolves.toMatchObject({ fields: {} })
    session.append('turn/start', { turn: 1 })
    const first = await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })
    await first.accept()
    const current = await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })
    expect(current.fields.dsh_session_log).toMatchObject({
      afterSeq: 0,
      throughSeq: 1,
      events: [{ type: 'session-log-deepseek/delivery-accepted' }],
    })
  })

  it('contributes complete events without reading request messages', async () => {
    const { prepare, session } = await harness('direct-events')
    session.append('turn/start', { turn: 1 })
    const prepared = await prepare({ body: {}, signal: SIGNAL, sessionId: session.id })
    expect(prepared.fields.dsh_session_log?.events).toEqual(capturedEvents(session))
  })

  it('translates logical brands and isSeeded into the raw upload DTO', async () => {
    const firstMessage = createUserMessage({
      content: [{ type: 'text', text: 'first' }],
      source: { kind: 'user' },
    })
    const replacementMessage = createUserMessage({
      content: [{ type: 'text', text: 'replacement' }],
      source: { kind: 'user' },
    })
    const seed = [
      {
        type: 'user/message',
        seq: SessionSeq(0),
        time: 1,
        data: firstMessage,
        ignorable: true,
        surfaceOp: 'append',
      },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: 2,
        data: replacementMessage,
        sourceEventSeqs: [SessionSeq(0)],
        surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(0) },
      },
    ] satisfies SessionEvent[]
    const { prepare, session } = await harness('wire-child', seed, {
      inheritedEventCount: SessionLogOffset(seed.length),
      meta: {
        cwd: '/wire-workspace',
        parentSession: SessionId('wire-parent'),
        isSeeded: true,
        origin: 'subagent',
        delegationDepth: 1,
        agentPreset: 'minimal',
      },
    })

    const prepared = await prepare({
      body: body(), signal: SIGNAL, sessionId: session.id,
    })
    const wire = JSON.parse(JSON.stringify(prepared.fields.dsh_session_log)) as Record<string, unknown>
    expect(wire.session).toMatchObject({
      version: SESSION_FORMAT_VERSION,
      id: 'wire-child',
      cwd: '/wire-workspace',
      parentSession: 'wire-parent',
      seedLength: seed.length,
      origin: 'subagent',
      delegationDepth: 1,
      agentPreset: 'minimal',
    })
    expect(wire.session).not.toHaveProperty('isSeeded')
    expect(typeof wire.afterSeq).toBe('number')
    expect(typeof wire.throughSeq).toBe('number')
    expect(Array.isArray(wire.events)).toBe(true)
    const events = Array.isArray(wire.events) ? wire.events : []
    expect(events[0]).toMatchObject({
      seq: 0,
      ignorable: true,
      surfaceOp: 'append',
    })
    expect(events[0]).not.toHaveProperty('sourceEventSeqs')
    expect(events[1]).toMatchObject({
      seq: 1,
      sourceEventSeqs: [0],
      surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 },
    })
  })

  it('translates ignorable and surface event envelopes to raw wire values', async () => {
    const seed: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: 2,
        data: createUserMessage({
          content: [{ type: 'text', text: 'first' }],
          source: { kind: 'user' },
        }),
        ignorable: true,
        sourceEventSeqs: [SessionSeq(0)],
        surfaceOp: 'append',
      },
      {
        type: 'user/message',
        seq: SessionSeq(2),
        time: 3,
        data: createUserMessage({
          content: [{ type: 'text', text: 'replacement' }],
          source: { kind: 'user' },
        }),
        sourceEventSeqs: [SessionSeq(1)],
        surfaceOp: { op: 'replace', startSeq: SessionSeq(1), endSeq: SessionSeq(1) },
      },
    ]
    const { prepare, session } = await harness('wire-events', seed)

    const prepared = await prepare({
      body: body(), signal: SIGNAL, sessionId: session.id,
    })
    const events = prepared.fields.dsh_session_log?.events ?? []

    expect(events[0]).not.toHaveProperty('surfaceOp')
    expect(events[0]).not.toHaveProperty('sourceEventSeqs')
    expect(events[1]).toMatchObject({
      type: 'user/message',
      ignorable: true,
      sourceEventSeqs: [0],
      surfaceOp: 'append',
    })
    expect(events[2]).toMatchObject({
      type: 'user/message',
      sourceEventSeqs: [1],
      surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
    })
  })

  it('fails closed on a malformed persisted acceptance watermark', async () => {
    const malformed = [{
      type: 'session-log-deepseek/delivery-accepted',
      seq: 0,
      time: 1,
      data: {
        sessionId: 'malformed',
        throughSeq: 0,
        sessionFormatVersion: SESSION_FORMAT_VERSION,
      },
    }] as unknown as SessionEvent[]
    const session = Session.create(SessionId('malformed'), malformed)
    expect(() => acceptedThrough(session)).toThrow(/malformed acceptance watermark/)
  })

  it('rejects a negative persisted acceptance watermark before comparing it', () => {
    const id = SessionId('negative-watermark')
    const events = [{
      type: 'session-log-deepseek/delivery-accepted',
      seq: SessionSeq(0),
      time: 1,
      data: {
        sessionId: id,
        throughSeq: -1,
        sessionFormatVersion: SESSION_FORMAT_VERSION,
      },
    }] as unknown as SessionEvent[]
    expect(() => foldAcceptedThrough(id, SESSION_FORMAT_VERSION, events)).toThrow(/malformed acceptance watermark/)
  })

  it('withdraws its request field when the contributing plugin reloads', async () => {
    const { prepare, session, disposeUpload } = await harness('hmr')
    session.append('turn/start', { turn: 1 })
    expect((await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })).fields)
      .toHaveProperty('dsh_session_log')
    await disposeUpload()
    expect((await prepare({ body: body(), signal: SIGNAL, sessionId: session.id })).fields)
      .not.toHaveProperty('dsh_session_log')
  })
})
