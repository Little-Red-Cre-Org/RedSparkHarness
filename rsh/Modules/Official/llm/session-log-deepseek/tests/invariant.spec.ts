import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeActiveSessionRegistry, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { plugin as invariantsPlugin } from '@redspark/rsh-invariants/native'
import {
  SESSION_FORMAT_VERSION,
  Session,
  SessionId,
  SessionLogOffset,
  SessionSeq,
  type SessionEvent,
  type SessionHeader,
} from '@redspark/rsh-session/native'
import { registerInvariant } from '../src/invariant.ts'

const hosts: NativeHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

async function setup(install = true) {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const active = new NativeActiveSessionRegistry(agents)
  let register: (() => Promise<void>) | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'deepseek-log-invariant-test', targets: ['host'], requires: ['invariants'], provides: [],
    resolve: () => (context) => {
      register = async () => { context.own(await registerInvariant(context.require('invariants'), active)) }
      context.own(async () => { await active.dispose(); await agents.dispose() })
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: invariantsPlugin, scope, config: { enabled: true } },
    { plugin: capture, scope, config: undefined },
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (register === undefined) throw new Error('missing Native invariant registration')
  if (install) await register()
  const attach = async (session: Session): Promise<void> => {
    const agent = { id: NativeAgentId(session.id), scope }
    agents.register(agent)
    await active.register({ agent, session, writerAvailable: true } as NativeActiveSessionOwner)
  }
  return {
    attach,
    install: register,
    async create(id: SessionId, options?: {
      seed?: readonly SessionEvent[]
      meta?: Partial<SessionHeader>
      inheritedEventCount?: SessionLogOffset
    }): Promise<Session> {
      const session = Session.create(id, options?.seed, {
        id, version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false, ...options?.meta,
      }, options?.inheritedEventCount)
      await attach(session)
      return session
    },
  }
}

describe('DeepSeek session-log acceptance invariant', () => {
  it('accepts a watermark naming an earlier event in its containing Session', async () => {
    const ctx = await setup()
    const session = await ctx.create(SessionId('valid'))
    session.append('turn/start', { turn: 1 })
    expect(() => session.append('session-log-deepseek/delivery-accepted', {
      sessionId: session.id,
      throughSeq: SessionSeq(0),
      sessionFormatVersion: SESSION_FORMAT_VERSION,
    }))
      .not.toThrow()
  })

  it('treats an omitted format generation as v0 before validating its frozen sequence', async () => {
    const ctx = await setup()
    const session = await ctx.create(SessionId('other-generation'))
    session.append('turn/start', { turn: 1 })
    expect(() => session.append('session-log-deepseek/delivery-accepted', {
      sessionId: SessionId('unrelated-old-identity'),
      throughSeq: SessionSeq(99),
    })).not.toThrow()
  })

  it.each([-1, 0.5])('rejects malformed acceptance format version %s', async (sessionFormatVersion) => {
    const ctx = await setup()
    const session = await ctx.create(SessionId(`invalid-format-${sessionFormatVersion}`))
    session.append('turn/start', { turn: 1 })
    expect(() => session.append('session-log-deepseek/delivery-accepted', {
      sessionId: session.id,
      throughSeq: SessionSeq(0),
      sessionFormatVersion,
    })).toThrow(expect.objectContaining({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-session-log-deepseek',
    }))
  })

  it('rejects negative-zero format versions restored across the owned invariant boundary', async () => {
    const ctx = await setup(false)
    const session = {
      id: SessionId('negative-zero'),
      header: { version: SESSION_FORMAT_VERSION },
      snapshotEvents: () => [{
        type: 'session-log-deepseek/delivery-accepted' as const,
        seq: SessionSeq(0),
        time: 1,
        data: { sessionId: SessionId('negative-zero'), throughSeq: SessionSeq(0), sessionFormatVersion: -0 },
      }],
      isOwnSeq: () => true,
    } as unknown as Session
    await ctx.attach(session)

    await expect(ctx.install()).rejects.toMatchObject({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-session-log-deepseek',
    })
  })

  it('rejects current-generation mismatches and leaves v0 watermarks inert', async () => {
    const ctx = await setup()
    const wrongId = await ctx.create(SessionId('wrong-id'))
    wrongId.append('turn/start', { turn: 1 })
    expect(() => wrongId.append('session-log-deepseek/delivery-accepted', {
      sessionId: SessionId('other'),
      throughSeq: SessionSeq(0),
      sessionFormatVersion: SESSION_FORMAT_VERSION,
    })).toThrow(expect.objectContaining({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-session-log-deepseek',
    }))

    const wrongSeq = await ctx.create(SessionId('wrong-seq'))
    wrongSeq.append('turn/start', { turn: 1 })
    expect(() => wrongSeq.append('session-log-deepseek/delivery-accepted', {
      sessionId: wrongSeq.id,
      throughSeq: SessionSeq(1),
      sessionFormatVersion: SESSION_FORMAT_VERSION,
    })).toThrow(expect.objectContaining({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-session-log-deepseek',
    }))

    const invalidSeq = await ctx.create(SessionId('invalid-seq'))
    invalidSeq.append('turn/start', { turn: 1 })
    expect(() => invalidSeq.append('session-log-deepseek/delivery-accepted', {
      sessionId: invalidSeq.id,
      throughSeq: -1 as never,
      sessionFormatVersion: SESSION_FORMAT_VERSION,
    })).toThrow(expect.objectContaining({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-session-log-deepseek',
    }))
    expect(() => wrongSeq.append('session-log-deepseek/delivery-accepted', {
      sessionId: wrongSeq.id,
      throughSeq: -1 as never,
    })).not.toThrow()
  })

  it('validates existing history when the invariant loads after the Session', async () => {
    const ctx = await setup(false)
    const id = SessionId('late-invalid')
    await ctx.create(id, { seed: [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      {
        type: 'session-log-deepseek/delivery-accepted',
        seq: SessionSeq(1),
        time: 2,
        data: {
          sessionId: id,
          throughSeq: SessionSeq(1),
          sessionFormatVersion: SESSION_FORMAT_VERSION,
        },
      },
    ] })

    let failure: unknown
    try {
      await ctx.install()
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({
      code: 'INVARIANT',
      packageName: '@redspark/rsh-session-log-deepseek',
    })
  })

  it('allows an inherited parent watermark inside a fork seed', async () => {
    const ctx = await setup(false)
    const parentId = SessionId('fork-parent')
    const childId = SessionId('fork-child')
    await ctx.create(childId, {
      seed: [
        { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
        {
          type: 'session-log-deepseek/delivery-accepted',
          seq: SessionSeq(1),
          time: 2,
          data: {
            sessionId: parentId,
            throughSeq: SessionSeq(0),
            sessionFormatVersion: SESSION_FORMAT_VERSION,
          },
        },
      ],
      inheritedEventCount: SessionLogOffset(2),
      meta: { parentSession: parentId, isSeeded: true },
    })

    await expect(ctx.install()).resolves.toBeUndefined()
  })
})
