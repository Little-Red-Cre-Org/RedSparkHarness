/** Native todo tool calls and durable events. */
import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, NativeAgentRegistry, type NativeAgent } from '@redspark/rsh-native-agent'
import { NativeToolRegistry } from '@redspark/rsh-native-tools'
import { NativeActiveSessionRegistry, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { createUserMessage, ToolCallId } from '@redspark/rsh-llm/native'
import { Session, SessionId, SessionLogOffset } from '@redspark/rsh-session/native'
import { plugin } from '../src/native.ts'
import type { TodoItem } from '../src/todo-types.ts'

const hosts: NativeHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.stop()
})

function agentWithSession(id = 'todo-owner') {
  const session = Session.create(SessionId(id))
  session.append('turn/start', { turn: 1 })
  return { id: NativeAgentId(id), session }
}

async function setup(allowParallelInProgress: boolean) {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const tools = new NativeToolRegistry(agents, scope)
  const active = new NativeActiveSessionRegistry(agents)
  const provider: NativePlugin = {
    apiVersion: 1, name: 'todo-test-providers', targets: ['host'], requires: [], provides: ['tools', 'activeSessions'],
    resolve: () => (context) => {
      context.own(async () => { await tools.clear(); await active.dispose(); await agents.dispose() })
      context.provide('tools', tools)
      context.provide('activeSessions', active)
    },
  }
  const requests = [
    { plugin: provider, scope, config: undefined },
    { plugin, scope, config: { allowParallelInProgress } },
  ]
  const host = new NativeHost(resolveInstallation(requests, 'host'))
  await host.start()
  hosts.push(host)
  return { tools, active, agents, scope, host, requests, owners: new WeakMap<Session, NativeAgent>() }
}

let callCounter = 0
async function callTodo(ctx: Awaited<ReturnType<typeof setup>>, args: unknown,
  options: { agent?: ReturnType<typeof agentWithSession>; withoutOwner?: boolean } = {}) {
  const { id, session } = options.agent ?? agentWithSession()
  let agent = ctx.owners.get(session)
  if (agent === undefined) {
    agent = { id, scope: ctx.scope }
    ctx.agents.register(agent)
    ctx.owners.set(session, agent)
    if (options.withoutOwner !== true) {
      await ctx.active.register({ agent, session, writerAvailable: true,
        readEvents: async () => session.snapshotEvents() } as unknown as NativeActiveSessionOwner)
    }
  }
  try {
    return await ctx.tools.execute({
      turn: 1, signal: new AbortController().signal, callId: ToolCallId(`call-${++callCounter}`),
      name: 'todo_write', arguments: args, agent, session,
      appendEvent: async (type, data, ...opts) => session.append(type, data, ...opts),
    })
  } catch (error: unknown) {
    return { isError: true, value: undefined, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] }
  }
}

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

describe('Native todo_write', () => {
  it('registers a `todo_write` tool whose schema is an array of {content,status}', async () => {
    const ctx = await setup(true)
    const schema = ctx.tools.schemas().find(s => s.name === 'todo_write')
    expect(schema).toBeDefined()
    const props = (schema!.parameters as { properties?: Record<string, unknown> }).properties ?? {}
    expect(Object.keys(props)).toEqual(['todos'])
    const todos = props.todos as { type: string; items?: { properties?: Record<string, { type: string; enum?: string[] }> } }
    expect(todos.type).toBe('array')
    const itemProps = todos.items?.properties ?? {}
    expect(Object.keys(itemProps).sort()).toEqual(['content', 'status'])
    expect(itemProps.status?.enum).toEqual(['pending', 'in_progress', 'completed'])
  })

  it('appends a todo/write event carrying the whole list to the calling session', async () => {
    const ctx = await setup(true)
    const agent = agentWithSession('writer')
    const todos: TodoItem[] = [
      { content: 'plan', status: 'in_progress' },
      { content: 'build', status: 'pending' },
    ]
    const result = await callTodo(ctx, { todos }, { agent })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected todo_write success')
    expect(result.value).toEqual({
      todos,
      counts: { pending: 1, inProgress: 1, completed: 0 },
    })
    expect(text(result)).toContain('1 pending, 1 in progress, 0 completed')

    const event = agent.session.snapshotEvents().findLast(e => e.type === 'todo/write')!
    expect(event.data.todos).toEqual(todos)
  })

  it('stores the trimmed content (the dedupe/length key), not the raw input', async () => {
    const ctx = await setup(true)
    const agent = agentWithSession('trim')
    const result = await callTodo(ctx, { todos: [{ content: '  plan the work  ', status: 'pending' }] }, { agent })
    expect(result.isError).toBe(false)

    const event = agent.session.snapshotEvents().findLast(e => e.type === 'todo/write')!
    expect(event.data.todos).toEqual([{ content: 'plan the work', status: 'pending' }])
  })

  it('replaces the list on a second call (last-write-wins on the log)', async () => {
    const ctx = await setup(true)
    const agent = agentWithSession('writer-2')
    await callTodo(ctx, { todos: [{ content: 'a', status: 'pending' }] }, { agent })
    await callTodo(ctx, { todos: [
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'in_progress' },
    ] }, { agent })

    const current = agent.session.snapshotEvents().findLast(e => e.type === 'todo/write')!.data.todos
    expect(current).toEqual([
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'in_progress' },
    ])
  })

  it('rejects a malformed status before execute runs (registry arg-validation)', async () => {
    const ctx = await setup(true)
    const result = await callTodo(ctx, { todos: [{ content: 'x', status: 'doing' }] })
    expect(result.isError).toBe(true)
  })

  it('rejects a non-array todos argument', async () => {
    const ctx = await setup(true)
    const result = await callTodo(ctx, { todos: 'nope' })
    expect(result.isError).toBe(true)
  })

  it('accepts several in_progress items at once (parallel work)', async () => {
    const ctx = await setup(true)
    const agent = agentWithSession('parallel')
    const todos: TodoItem[] = [
      { content: 'run subagent a', status: 'in_progress' },
      { content: 'run subagent b', status: 'in_progress' },
      { content: 'merge results', status: 'pending' },
    ]
    const result = await callTodo(ctx, { todos }, { agent })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected todo_write success')
    expect(result.value).toEqual({
      todos,
      counts: { pending: 1, inProgress: 2, completed: 0 },
    })
    expect(agent.session.snapshotEvents().findLast(e => e.type === 'todo/write')!.data.todos).toEqual(todos)
  })

  describe('allowParallelInProgress', () => {
    const parallel = [
      { content: 'run subagent a', status: 'in_progress' },
      { content: 'run subagent b', status: 'in_progress' },
    ]

    it('false rejects a call marking several items in_progress', async () => {
      const ctx = await setup(false)
      const agent = agentWithSession('single-active')
      const result = await callTodo(ctx, { todos: parallel }, { agent })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('at most one task may be in_progress')
      // A rejected call must not reach the durable log.
      expect(agent.session.snapshotEvents().some(e => e.type === 'todo/write')).toBe(false)
    })

    it('false still accepts one active item', async () => {
      const ctx = await setup(false)
      const todos: TodoItem[] = [
        { content: 'run subagent a', status: 'in_progress' },
        { content: 'run subagent b', status: 'pending' },
      ]
      const result = await callTodo(ctx, { todos })
      expect(result.isError).toBe(false)
    })

    it('true accepts the very list false rejects', async () => {
      const ctx = await setup(true)
      const result = await callTodo(ctx, { todos: parallel })
      expect(result.isError).toBe(false)
    })

    it('instructs the model to keep at most one active, while true instructs parallel', async () => {
      const single = await setup(false)
      const singleDesc = single.tools.schemas().find(s => s.name === 'todo_write')!.description
      expect(singleDesc).toContain('Keep AT MOST ONE todo `in_progress`')
      expect(singleDesc).not.toContain('several at once')

      const parallelDesc = (await setup(true)).tools.schemas().find(s => s.name === 'todo_write')!.description
      expect(parallelDesc).toContain('several at once when work genuinely runs in parallel')
      expect(parallelDesc).not.toContain('AT MOST ONE')
    })
  })

  it.each([
    { label: 'empty content', todos: [{ content: '   ', status: 'pending' }], fragment: 'non-empty' },
    { label: 'duplicate content', todos: [{ content: 'dup', status: 'pending' }, { content: 'dup', status: 'completed' }], fragment: 'duplicate' },
    { label: 'unknown item keys', todos: [{ content: 'a', status: 'pending', children: [] }], fragment: 'not a declared property' },
  ])('rejects $label as an isError result', async ({ todos, fragment }) => {
    const ctx = await setup(true)
    const result = await callTodo(ctx, { todos })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain(fragment)
  })

  it('rejects a Agent without an attached Session owner (the list has no owning session)', async () => {
    const ctx = await setup(true)
    const result = await callTodo(ctx, { todos: [{ content: 'a', status: 'pending' }] }, { withoutOwner: true })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('owning agent session')
  })

  it('unregisters the tool when its profile installation is removed', async () => {
    const { host, requests, tools } = await setup(true)
    expect(tools.schemas().some(schema => schema.name === 'todo_write')).toBe(true)
    await host.replace(resolveInstallation(requests.slice(0, 1), 'host'))
    expect(tools.schemas().some(schema => schema.name === 'todo_write')).toBe(false)
  })
})

describe('todo/write event', () => {
  it('appends the whole-list snapshot and isolates the log from later mutation', () => {
    const session = Session.create(SessionId('t1'))
    session.append('turn/start', { turn: 1 })
    const todos: TodoItem[] = [
      { content: 'plan the work', status: 'in_progress' },
      { content: 'write the code', status: 'pending' },
    ]
    session.append('todo/write', { todos })

    const event = session.snapshotEvents().findLast(e => e.type === 'todo/write')!
    expect(event.type).toBe('todo/write')
    expect(event.data.todos).toEqual(todos)

    todos.push({ content: 'sneak in', status: 'pending' })
    todos[0]!.status = 'completed'
    expect(event.data.todos).toEqual([
      { content: 'plan the work', status: 'in_progress' },
      { content: 'write the code', status: 'pending' },
    ])
  })

  it('is last-write-wins: the current list is the most recent todo/write', () => {
    const session = Session.create(SessionId('t2'))
    session.append('turn/start', { turn: 1 })
    session.append('todo/write', { todos: [{ content: 'first', status: 'pending' }] })
    session.append('todo/write', { todos: [
      { content: 'first', status: 'completed' },
      { content: 'second', status: 'in_progress' },
    ] })

    const current = session.snapshotEvents().findLast(e => e.type === 'todo/write')!.data.todos
    expect(current).toEqual([
      { content: 'first', status: 'completed' },
      { content: 'second', status: 'in_progress' },
    ])
  })

  it('does not add a derived message or surface node', () => {
    const session = Session.create(SessionId('t3'))
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'q' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const before = session.deriveMessages().length
    session.append('todo/write', { todos: [{ content: 'a task', status: 'pending' }] })

    expect(session.deriveMessages()).toHaveLength(before)
    expect(session.surface.nodes).not.toContain(session.seq - 1)
  })

  it('round-trips through a seeded replay identically without surface metadata', () => {
    const original = Session.create(SessionId('t4'))
    original.append('turn/start', { turn: 1 })
    original.append('todo/write', { todos: [{ content: 'only', status: 'completed' }] })
    original.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const replayed = Session.create(SessionId('t4-replay'), original.snapshotEvents())

    expect(replayed.snapshotEvents().findLast(e => e.type === 'todo/write')!.data.todos)
      .toEqual([{ content: 'only', status: 'completed' }])
    expect(replayed.snapshotEvents(SessionLogOffset(0), original.seq)).toEqual(original.snapshotEvents())
    expect(replayed.firstLiveSeq).toBe(original.seq)
  })
})
