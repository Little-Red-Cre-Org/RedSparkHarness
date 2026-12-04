import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { NativeAgentId, plugin as agentPlugin } from '@redspark/rsh-native-agent'
import { plugin as executionPlugin, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { plugin as projectionPlugin } from '@redspark/rsh-session-projection/native'
import { plugin as storagePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import { plugin as sqlitePlugin } from '@redspark/rsh-session-query-sqlite/native'
import { plugin as promptPlugin } from '@redspark/rsh-native-prompt/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { createUserMessage, ToolCallId } from '@redspark/rsh-llm/native'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq, Session, type SessionEvent } from '@redspark/rsh-session/native'
import { plugin as queryToolPlugin } from '../src/native.ts'

const temporaryDirectories: string[] = []
const hosts: NativeHost[] = []

afterEach(async () => {
  try {
    await Promise.all(hosts.splice(0).map(host => host.stop()))
  } finally {
    await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
  }
})

async function mountSqlite() {
  const root = await mkdtemp(join(tmpdir(), 'rsh-tool-session-query-'))
  temporaryDirectories.push(root)
  const scope = new NativeScope()
  let services: Pick<NativeServices, 'sessionPersistence' | 'activeSessions' | 'agents' | 'tools'> | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'sqlite-integration-fixture', targets: ['host'],
    requires: ['sessionPersistence', 'activeSessions', 'agents', 'tools'], provides: [],
    resolve: () => (context) => {
      services = {
        sessionPersistence: context.require('sessionPersistence'),
        activeSessions: context.require('activeSessions'),
        agents: context.require('agents'),
        tools: context.require('tools'),
      }
    },
  }
  const host = new NativeHost(resolveInstallation([
    ...[agentPlugin, executionPlugin, projectionPlugin, promptPlugin, toolsPlugin, queryToolPlugin, capture]
      .map(plugin => ({ plugin, scope, config: undefined })),
    { plugin: storagePlugin, scope, config: { root, compression: 'none' } },
    { plugin: sqlitePlugin, scope, config: { path: join(root, 'session-query.db') } },
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (services === undefined) throw new Error('SQLite query integration services did not start')
  const { sessionPersistence, activeSessions, agents, tools } = services
  let calls = 0
  return {
    sessionPersistence,
    async createCaller(id: string, createdAt: number) {
      const session = Session.create(SessionId(id), undefined, {
        version: SESSION_FORMAT_VERSION, id: SessionId(id), isSeeded: false, cwd: '/work', createdAt,
      })
      const events: SessionEvent[] = []
      session.onAppend((event) => { events.push(event) })
      const agent = { id: NativeAgentId(id), scope }
      agents.register(agent)
      const owner = {
        agent, session, invocation: 'root',
        inheritedEventCount: session.inheritedEventCount, writerAvailable: true,
        onEvent: session.onAppend.bind(session),
        async readEvents(options?: { maxEvents?: number; signal?: AbortSignal }) {
          options?.signal?.throwIfAborted()
          return events.slice(0, options?.maxEvents)
        },
      } satisfies Pick<NativeActiveSessionOwner, 'agent' | 'session' | 'invocation' | 'inheritedEventCount' | 'writerAvailable' | 'onEvent' | 'readEvents'>
      await activeSessions.register(owner as unknown as NativeActiveSessionOwner)
      return {
        session,
        execute: (name: string, args: unknown) => tools.execute({
          name, arguments: args, callId: ToolCallId(`sqlite-integration-${++calls}`),
          signal: host.signal, agent, session, appendEvent: async (type, data, ...opts) => session.append(type, data, ...opts),
        }),
      }
    },
  }
}

describe('tool-session-query with the real SQLite provider', () => {
  it('searches live prior-step history and a persisted same-workspace log', { timeout: 20_000 }, async () => {
    const fixture = await mountSqlite()

    const persisted = SessionId('persisted')
    const writer = await fixture.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION,
      id: persisted,
      createdAt: 1,
      cwd: '/work',
      isSeeded: false,
    })
    await writer.append([{
      type: 'user/message',
      seq: SessionSeq(0),
      time: 2,
      data: createUserMessage({
        content: [{ type: 'text', text: 'persisted integration needle' }],
        source: { kind: 'user' },
      }),
      surfaceOp: 'append',
    }])
    await writer.close()

    const { session: caller, execute } = await fixture.createCaller('caller', 10)
    caller.append('turn/start', { turn: 1 })
    caller.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'live integration needle' }], source: { kind: 'user' },
      }),
      { surfaceOp: 'append' },
    )
    caller.append('step/start', { turn: 1, step: 1 })

    const sessions = await execute('session_search', { query: 'persisted integration needle' })
    expect(sessions.isError).toBe(false)
    expect(sessions.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain('Session persisted')
    const persistedEvents = await execute('session_event_search', {
      session_id: persisted,
      query: 'persisted integration needle',
    })
    expect(persistedEvents.isError).toBe(false)
    expect(persistedEvents.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain('seq 0')
    const liveEvents = await execute('session_event_search', { query: 'live integration needle' })
    expect(liveEvents.isError).toBe(false)
    expect(liveEvents.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain('seq 1')
  })

  it('passes finite fractional epoch-millisecond bounds through SQLite comparisons', async () => {
    const fixture = await mountSqlite()

    const base = Date.parse('2026-07-24T00:00:00.000Z')
    const persisted = SessionId('fractional-persisted')
    const writer = await fixture.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION,
      id: persisted,
      createdAt: base,
      cwd: '/work',
      isSeeded: false,
    })
    await writer.append([
      {
        type: 'user/message',
        seq: SessionSeq(0),
        time: base + 123,
        data: createUserMessage({
          content: [{ type: 'text', text: 'fractional integration needle' }],
          source: { kind: 'user' },
        }),
        surfaceOp: 'append',
      },
      {
        type: 'user/message',
        seq: SessionSeq(1),
        time: base + 124,
        data: createUserMessage({
          content: [{ type: 'text', text: 'fractional integration needle' }],
          source: { kind: 'user' },
        }),
        surfaceOp: 'append',
      },
      {
        type: 'user/message',
        seq: SessionSeq(2),
        time: -124,
        data: createUserMessage({
          content: [{ type: 'text', text: 'pre-epoch fractional needle' }],
          source: { kind: 'user' },
        }),
        surfaceOp: 'append',
      },
      {
        type: 'user/message',
        seq: SessionSeq(3),
        time: -123,
        data: createUserMessage({
          content: [{ type: 'text', text: 'pre-epoch fractional needle' }],
          source: { kind: 'user' },
        }),
        surfaceOp: 'append',
      },
    ])
    await writer.close()

    const { execute: invoke } = await fixture.createCaller('fractional-caller', base + 1_000)
    const execute = (args: unknown) => invoke('session_event_search', args)

    const lowerBound = await execute({
      session_id: persisted,
      query: 'fractional integration needle',
      time_from: '2026-07-24T00:00:00.12300001Z',
    })
    expect(lowerBound.isError).toBe(false)
    const lowerText = lowerBound.content.map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(lowerText).toContain('seq 1')
    expect(lowerText).not.toContain('seq 0')

    const upperBound = await execute({
      session_id: persisted,
      query: 'fractional integration needle',
      time_to: '2026-07-24T08:00:00.1239999+08:00',
    })
    expect(upperBound.isError).toBe(false)
    const upperText = upperBound.content.map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(upperText).toContain('seq 0')
    expect(upperText).not.toContain('seq 1')

    const emptySameMillisecond = await execute({
      session_id: persisted,
      query: 'fractional integration needle',
      time_from: '2026-07-24T00:00:00.12300001Z',
      time_to: '2026-07-24T08:00:00.1239999+08:00',
    })
    expect(emptySameMillisecond.isError).toBe(false)
    expect(emptySameMillisecond.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain('No prior event matches found.')

    const preEpochLower = await execute({
      session_id: persisted,
      query: 'pre-epoch fractional needle',
      time_from: '1969-12-31T23:59:59.87600001Z',
    })
    expect(preEpochLower.isError).toBe(false)
    const preEpochLowerText = preEpochLower.content
      .map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(preEpochLowerText).toContain('seq 3')
    expect(preEpochLowerText).not.toContain('seq 2')

    const preEpochUpper = await execute({
      session_id: persisted,
      query: 'pre-epoch fractional needle',
      time_to: '1969-12-31T19:59:59.8769999-04:00',
    })
    expect(preEpochUpper.isError).toBe(false)
    const preEpochUpperText = preEpochUpper.content
      .map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(preEpochUpperText).toContain('seq 2')
    expect(preEpochUpperText).not.toContain('seq 3')
  })
})
