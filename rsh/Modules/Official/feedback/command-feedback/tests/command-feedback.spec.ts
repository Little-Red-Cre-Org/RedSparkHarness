import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as commandsPlugin, type NativeCommandOperations } from '@redspark/rsh-commands/native'
import { NativeActiveSessionRegistry, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { Session, SessionId, type SessionEvent } from '@redspark/rsh-session/native'
import { deriveEventMessage, foldSurface } from '@redspark/rsh-session/surface'
import * as commandFeedback from '../src/index.ts'
import type { FeedbackRecord } from '../src/types.ts'
import type { NativeSessionFeedbackOperations } from '../src/native-definition.ts'

const { USER_ID, getOrCreateAnonymousUserId } = vi.hoisted(() => {
  const USER_ID = '01234567-89ab-4cde-8f01-23456789abcd'
  return { USER_ID, getOrCreateAnonymousUserId: vi.fn(() => USER_ID) }
})

vi.mock('@redspark/rsh-anonymous-user-id', () => ({
  getOrCreateAnonymousUserId,
}))

beforeEach(() => getOrCreateAnonymousUserId.mockClear())

const hosts: NativeHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

function eventsOf(session: Session): readonly SessionEvent[] {
  // oxlint-disable-next-line typescript/no-deprecated -- A test owner reads its in-memory journal before flushing.
  return session.snapshotEvents()
}

async function harness() {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const active = new NativeActiveSessionRegistry(agents)
  const agent = { id: NativeAgentId('command-feedback'), scope }
  const session = Session.create(SessionId('command-feedback'))
  let durable: readonly SessionEvent[] = []
  let flushFailure: Error | undefined
  const owner = {
    agent, session, invocation: 'root', writerAvailable: true, inheritedEventCount: session.inheritedEventCount,
    append: session.append.bind(session),
    async flush() {
      if (flushFailure !== undefined) throw flushFailure
      durable = eventsOf(session)
    },
    async readCommittedEvents(count?: number) { return durable.slice(0, count) },
  } as unknown as NativeActiveSessionOwner
  agents.register(agent)
  await active.register(owner)
  let commands: NativeCommandOperations | undefined
  let sessionFeedback: NativeSessionFeedbackOperations | undefined
  const authorities: NativePlugin = {
    apiVersion: 1, name: 'feedback-command-test-authorities', targets: ['host'],
    requires: [], provides: ['agents', 'activeSessions'],
    resolve: () => (context) => {
      context.provide('agents', agents)
      context.provide('activeSessions', active)
      context.own(async () => { await active.dispose(); await agents.dispose() })
    },
  }
  const capture: NativePlugin = {
    apiVersion: 1, name: 'feedback-command-test-capture', targets: ['host'],
    requires: ['commands', 'sessionFeedback'], provides: [],
    resolve: () => (context) => {
      commands = context.require('commands')
      sessionFeedback = context.require('sessionFeedback')
    },
  }
  const contribution = { plugin: commandFeedback.plugin, scope, config: undefined }
  const host = new NativeHost(resolveInstallation([
    { plugin: authorities, scope, config: undefined },
    { plugin: commandsPlugin, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
    contribution,
  ], 'host'))
  hosts.push(host)
  await host.start()
  const registry = commands
  if (registry === undefined || sessionFeedback === undefined) throw new Error('missing Native feedback services')
  return {
    agent, session, owner, commands: registry, sessionFeedback,
    durableEvents: () => durable,
    setFlushFailure(error: Error) { flushFailure = error },
    dispatch(suffix = '', signal = new AbortController().signal) {
      return registry.dispatch({ agent, session, line: `/feedback${suffix}`, attachments: [], signal })
    },
    remove: () => host.remove(contribution),
  }
}

type Harness = Awaited<ReturnType<typeof harness>>

async function run(test: Harness, suffix = '') {
  const settled = await test.dispatch(suffix)
  if (settled === undefined) throw new Error('feedback command was not registered')
  return settled.result
}

/** Authoritative feedback payloads in log order. */
function feedbackRecords(session: Session): FeedbackRecord[] {
  return eventsOf(session)
    .filter(event => event.type === 'feedback/record')
    .map(event => event.data)
}

/** The text of each authoritative feedback payload in log order. */
function feedbackTexts(session: Session): (string | undefined)[] {
  return feedbackRecords(session).map(record => record.text)
}

describe('@redspark/rsh-command-feedback registration', () => {
  it('registers the Native command and releases it when the installation ends', async () => {
    const test = await harness()
    expect(test.commands.list(test.agent.scope)).toContainEqual({
      definitionId: '@redspark/rsh-command-feedback',
      name: 'feedback',
      description: 'Record feedback about this session',
      input: { hint: '<text>' },
    })

    await test.remove()
    expect(test.commands.list(test.agent.scope)).toEqual([])
  })
})

describe('sessionFeedback service', () => {
  it('records a remark on the live Session without command bookkeeping', async () => {
    const test = await harness()
    await expect(test.sessionFeedback.record(test.owner, {
      text: '  the diff view is unreadable ', category: 'product-interaction',
    })).resolves.toEqual({ ok: true, value: { recorded: true } })
    await expect(test.sessionFeedback.record(test.owner, {}))
      .resolves.toEqual({ ok: true, value: { recorded: true } })
    expect(eventsOf(test.session).map(event => event.type)).toEqual(['feedback/record', 'feedback/record'])
    expect(feedbackRecords(test.session)).toEqual([
      { text: 'the diff view is unreadable', category: 'product-interaction' },
      {},
    ])
    expect(getOrCreateAnonymousUserId).not.toHaveBeenCalled()
  })

  it('reports session-not-found for a Session no live owner carries', async () => {
    const test = await harness()
    const copy = { ...test.owner }
    await expect(test.sessionFeedback.record(copy, { text: 'lost' }))
      .resolves.toEqual({ ok: false, error: { code: 'session-not-found', sessionId: test.session.id } })
    expect(eventsOf(test.session)).toEqual([])
  })

  it('reports a failed writer flush without acknowledging feedback', async () => {
    const test = await harness()
    const failure = new Error('feedback disk unavailable')
    test.setFlushFailure(failure)
    await expect(test.sessionFeedback.record(test.owner, { text: 'retry later' })).rejects.toBe(failure)
    expect(test.durableEvents()).toEqual([])
  })
})

describe('/feedback human command', () => {
  it('acknowledges feedback and records its payload exactly once in the domain event', async () => {
    const test = await harness()
    await expect(run(test, ' the diff view is unreadable')).resolves.toEqual({
      kind: 'success',
      text: `Feedback recorded for session ${test.session.id}\nAnonymous user: ${USER_ID}.`,
    })
    expect(feedbackTexts(test.session)).toEqual(['the diff view is unreadable'])
    const commandRun = eventsOf(test.session).find(event => event.type === 'command/run')
    expect(commandRun?.type === 'command/run' && Object.hasOwn(commandRun.data, 'args')).toBe(false)
    expect(JSON.stringify(eventsOf(test.session)).match(/the diff view is unreadable/gu)).toHaveLength(1)
  })

  it('exports a command-independent feedback producer', async () => {
    const test = await harness()
    await test.sessionFeedback.record(test.owner, { text: '  recorded outside a command  ' })
    await test.sessionFeedback.record(test.owner, { text: ' \n\t ', category: 'service-stability' })
    await test.sessionFeedback.record(test.owner, {})
    expect(eventsOf(test.session).map(event => event.type))
      .toEqual(['feedback/record', 'feedback/record', 'feedback/record'])
    // Blank text is recorded as absent; an entry with neither member still records.
    expect(feedbackRecords(test.session)).toEqual([
      { text: 'recorded outside a command' },
      { category: 'service-stability' },
      {},
    ])
  })

  it('publishes the fixed category taxonomy in presentation order', () => {
    expect(commandFeedback.FEEDBACK_CATEGORIES).toEqual([
      'task-result', 'instruction-following', 'product-interaction', 'service-stability',
      'resource-cost', 'security-privacy-permission', 'other',
    ])
  })

  it('keeps command bookkeeping around the authoritative feedback event', async () => {
    const test = await harness()
    await run(test, ' nothing else happens')
    expect(eventsOf(test.session).map(event => event.type)).toEqual([
      'command/run', 'feedback/record', 'command/done',
    ])
  })

  it('normalizes surrounding whitespace without parsing command-like content', async () => {
    const test = await harness()
    await run(test, ' /plan felt SLOW\n\ttwice today ')
    expect(feedbackTexts(test.session)).toEqual(['/plan felt SLOW\n\ttwice today'])
  })

  it('records each entry separately without replacing earlier ones', async () => {
    const test = await harness()
    await run(test, ' first')
    await run(test, ' second')
    expect(feedbackTexts(test.session)).toEqual(['first', 'second'])
  })

  it('records concurrent submissions in dispatch order', async () => {
    const test = await harness()
    const signal = new AbortController().signal
    // Command adapters may dispatch concurrent requests without awaiting one another.
    const settled = await Promise.all([
      test.dispatch(' first', signal),
      test.dispatch(' second', signal),
    ])
    expect(settled.map(item => item?.result)).toEqual([
      { kind: 'success', text: `Feedback recorded for session ${test.session.id}\nAnonymous user: ${USER_ID}.` },
      { kind: 'success', text: `Feedback recorded for session ${test.session.id}\nAnonymous user: ${USER_ID}.` },
    ])
    expect(feedbackTexts(test.session)).toEqual(['first', 'second'])
  })

  it('keeps every recorded event out of model context and derived history', async () => {
    const test = await harness()
    await run(test, ' invisible to the model')
    for (const event of eventsOf(test.session)) {
      expect('surfaceOp' in event).toBe(false)
      expect(deriveEventMessage(event)).toBeNull()
    }
    expect(foldSurface(eventsOf(test.session)).nodes).toEqual([])
    expect(test.session.surface.nodes).toEqual([])
    expect(test.session.deriveMessages()).toEqual([])
  })

  it('rejects empty and whitespace-only input as a failed command record', async () => {
    const test = await harness()
    const expected = {
      kind: 'error',
      text: 'Feedback text is required. Usage: /feedback <text>',
    }
    await expect(run(test)).resolves.toEqual(expected)
    await expect(run(test, '   \n\t ')).resolves.toEqual(expected)
    expect(getOrCreateAnonymousUserId).not.toHaveBeenCalled()
    expect(feedbackTexts(test.session)).toEqual([])
    const done = eventsOf(test.session).filter(event => event.type === 'command/done')
    expect(done.map(event => event.data.kind)).toEqual(['error', 'error'])
    for (const event of eventsOf(test.session)) {
      if (event.type === 'command/run') expect(Object.hasOwn(event.data, 'args')).toBe(false)
    }
  })

  it('records nothing when dispatch rejects an already-cancelled request', async () => {
    const test = await harness()
    const controller = new AbortController()
    controller.abort(new Error('user cancelled the command'))
    await expect(test.dispatch(' too late', controller.signal))
      .rejects.toThrow('user cancelled the command')
    expect(eventsOf(test.session)).toEqual([])
  })
})
