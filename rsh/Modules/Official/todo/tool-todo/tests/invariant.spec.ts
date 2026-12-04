/** Native durable todo invariants on active Session owners. */
import { afterEach, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeActiveSessionRegistry, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as invariantsPlugin } from '@redspark/rsh-invariants/native'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { registerInvariant } from '../src/invariant.ts'
import type {} from '../src/todo-types.ts'

const hosts: NativeHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

async function fixture(enabled = true) {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const activeSessions = new NativeActiveSessionRegistry(agents)
  let attachChecks: (() => Promise<() => Promise<void>>) | undefined
  const probe: NativePlugin = {
    apiVersion: 1, name: 'todo-invariant-probe', targets: ['host'], requires: ['invariants'], provides: [],
    resolve: () => (context) => {
      attachChecks = () => registerInvariant(context.require('invariants'), activeSessions)
      context.own(async () => { await activeSessions.dispose(); await agents.dispose() })
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: invariantsPlugin, scope, config: { enabled } },
    { plugin: probe, scope, config: undefined },
  ], 'host'))
  await host.start()
  hosts.push(host)
  if (attachChecks === undefined) throw new Error('todo invariant test did not select its registry')
  let nextId = 0
  return {
    attachChecks,
    create: () => Session.create(SessionId(`todo-i-${++nextId}`)),
    attach: (session: Session) => {
      const agent = { id: NativeAgentId(session.id), scope }
      agents.register(agent)
      const owner = { agent, session, writerAvailable: true } as NativeActiveSessionOwner
      return activeSessions.register(owner)
    },
  }
}

it('validates existing snapshots while retaining previously valid parallel todos', async () => {
  const state = await fixture()
  const session = state.create()
  session.append('turn/start', { turn: 1 })
  const todos = [{ content: 'Edit', status: 'in_progress' }, { content: 'Verify', status: 'in_progress' }] as const
  session.append('todo/write', { todos: [...todos] })
  await state.attach(session)
  const dispose = await state.attachChecks()
  expect(() => session.append('todo/write', { todos: [...todos] })).not.toThrow()
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(() => session.append('todo/write', { todos: [] })).toThrow('outside any open turn')
  await dispose()
  expect(() => session.append('todo/write', { todos: [] })).not.toThrow()
})

it.each([
  ['not-an-array', /must be an array/],
  [[null], /entries must be objects/],
  [[{ content: 42, status: 'pending' }], /content must be non-empty/],
  [[{ content: ' padded ', status: 'pending' }], /already trimmed/],
  [[{ content: 'same', status: 'pending' }, { content: 'same', status: 'completed' }], /repeats content/],
  [[{ content: 'task', status: 'paused' }], /unknown status/],
])('rejects invalid snapshots before acceptance', async (todos, message) => {
  const state = await fixture()
  await state.attachChecks()
  const session = state.create()
  const release = await state.attach(session)
  session.append('turn/start', { turn: 1 })
  const before = session.snapshotEvents()
  expect(() => session.append('todo/write', { todos } as never)).toThrow(message)
  expect(session.snapshotEvents()).toEqual(before)
  await release()
  expect(() => session.append('todo/write', { todos } as never)).not.toThrow()
})

it('rejects invalid history on attach and late registration', async () => {
  const first = await fixture()
  const existing = first.create()
  existing.append('todo/write', { todos: [] })
  await first.attach(existing)
  await expect(first.attachChecks()).rejects.toThrow('outside any open turn')

  const second = await fixture()
  await second.attachChecks()
  const opening = second.create()
  opening.append('todo/write', { todos: [] })
  await expect(second.attach(opening)).rejects.toThrow('lifecycle observer failed')
})
