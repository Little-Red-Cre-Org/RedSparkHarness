import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, plugin as agents } from '@redspark/rsh-native-agent'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { plugin as invariants } from '@redspark/rsh-invariants/native'
import { plugin } from '../src/native.ts'

const hosts: NativeHost[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.stop())) })

async function setup(options: { announce?: boolean; enabled?: boolean } = {}) {
  const scope = new NativeScope()
  const agent = { id: NativeAgentId('hook-test-owner'), scope }
  const id = SessionId(agent.id)
  const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, isSeeded: false, createdAt: 0 })
  let announce: (() => Promise<void>) | undefined
  let release: (() => Promise<void>) | undefined
  const observer: NativePlugin = {
    apiVersion: 1, name: 'hook-invariant-test-owner', targets: ['host'], requires: ['agents'], provides: [],
    resolve: () => (context) => {
      release = context.require('agents').register(agent)
      context.effect(release)
      announce = () => context.events.parallel(scope, 'session/starting', { agent, session, source: 'startup', signal: context.signal })
    },
  }
  const installation = { plugin, scope, config: undefined }
  const host = new NativeHost(resolveInstallation([
    { plugin: invariants, scope, config: { enabled: options.enabled ?? true } },
    { plugin: agents, scope, config: undefined },
    { plugin: observer, scope, config: undefined },
    installation,
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (announce === undefined || release === undefined) throw new Error('Hook fixture services missing')
  if (options.announce !== false) await announce()
  return { session, announce, release, remove: () => host.remove(installation) }
}

const invoked = (overrides: Record<string, unknown> = {}) => ({
  turn: 1, point: 'PreToolUse', dialect: 'claude-code' as const, handlerId: 'hook-1', ...overrides,
})
const result = (overrides: Record<string, unknown> = {}) => ({
  turn: 1, point: 'PreToolUse', handlerId: 'hook-1', decision: 'pass', durationMs: 3, ...overrides,
})

function startTurn(session: Session, turn = 1): void {
  session.append('turn/start', { turn })
}

describe('Native hook pairing invariant', () => {
  it('pairs repeated invocations without consuming a result rejected before commit', async () => {
    const { session } = await setup()
    startTurn(session)
    session.append('hook/invoked', invoked())
    session.append('hook/invoked', invoked())
    session.append('step/start', { turn: 1, step: 1 })
    const reject = session.onBeforeAppend((event) => {
      if (event.type === 'hook/result') throw new Error('later Session guard rejected')
    })
    expect(() => session.append('hook/result', result())).toThrow('later Session guard rejected')
    reject()
    session.append('hook/result', result())
    session.append('hook/result', result())
    expect(() => session.append('hook/result', result())).toThrow(/no matching hook\/invoked/)
  })

  it('rebuilds pending invocations from the committed prefix when a Session is announced', async () => {
    const { session, announce } = await setup({ announce: false })
    startTurn(session)
    session.append('hook/invoked', invoked())
    await announce()
    await announce()
    expect(() => session.append('hook/result', result())).not.toThrow()
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  })

  it('rejects out-of-turn history during the start announcement', async () => {
    const { session, announce } = await setup({ announce: false })
    session.append('hook/invoked', invoked())
    await expect(announce()).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('outside any open turn') as unknown }) as unknown],
    })
  })

  it('rejects hook records outside or for a different open turn', async () => {
    const { session } = await setup()
    expect(() => session.append('hook/invoked', invoked())).toThrow(/outside any open turn/)
    startTurn(session)
    expect(() => session.append('hook/invoked', invoked({ turn: 2 }))).toThrow(/but open turn is 1/)
  })

  it.each([
    [invoked({ point: '' }), /point and handlerId must be non-empty/],
    [invoked({ handlerId: '' }), /point and handlerId must be non-empty/],
    [invoked({ dialect: 'other' }), /unknown dialect/],
  ])('rejects malformed hook invocation %#', async (data, message) => {
    const { session } = await setup()
    startTurn(session)
    expect(() => session.append('hook/invoked', data as never)).toThrow(message)
  })

  it('rejects unmatched and malformed results', async () => {
    const { session } = await setup()
    startTurn(session)
    expect(() => session.append('hook/result', result())).toThrow(/no matching hook\/invoked/)
    session.append('hook/invoked', invoked())
    expect(() => session.append('hook/result', result({ durationMs: -1 }))).toThrow(/durationMs must be a non-negative finite number/)
    expect(() => session.append('hook/result', result({ point: 'Stop' }))).toThrow(/no matching hook\/invoked/)
  })

  it.each(['Agent release', 'plugin removal', 'filter'] as const)(
    'leaves the guard detached after %s',
    async (action) => {
      const { session, release, remove } = await setup({ enabled: action !== 'filter' })
      if (action === 'Agent release') await release()
      if (action === 'plugin removal') await remove()
      expect(() => session.append('hook/invoked', invoked())).not.toThrow()
    },
  )
})
