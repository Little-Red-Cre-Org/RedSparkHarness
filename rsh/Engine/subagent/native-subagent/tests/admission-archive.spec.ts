/** Archive waits for a continuable admission that has persisted its header but not its handle. */
import { expect, it } from 'vitest'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import type { NativeContext } from '@redspark/rsh-native-runtime'
import type { NativeSessionContinuation, NativeSessionContinuations } from '@redspark/rsh-native-session-execution'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { MessageId } from '@redspark/rsh-llm/native'
import { snapshotSubagentDescriptor } from '@redspark/rsh-subagent-protocol'
import { NativeSubagentContinuations } from '../src/continuation.ts'
import type { NativeSubagentRequest } from '../src/index.ts'

it('disposes a child archived after header persistence and before handle publication', async () => {
  const parentId = SessionId('archive-race-parent')
  const childId = SessionId('archive-race-child')
  const session = Session.create(parentId, undefined, {
    version: SESSION_FORMAT_VERSION, id: parentId, createdAt: 0, cwd: '/workspace', isSeeded: false,
  })
  const agent = { scope: { contains: () => true } } as unknown as NativeAgent
  const signal = new AbortController().signal
  const persisted = Promise.withResolvers<undefined>()
  const releaseOpen = Promise.withResolvers<undefined>()
  const order: string[] = []
  let disposed = false
  const handle = {
    id: childId,
    agent,
    done: new Promise<void>(() => {}),
    enqueue: async () => {
      order.push('enqueue')
      return MessageId('accepted')
    },
    dispose: async () => {
      order.push('dispose')
      disposed = true
    },
    isClosing: false,
  } as unknown as NativeSessionContinuation
  const operations = {
    open: async () => {
      order.push('persisted')
      persisted.resolve(undefined)
      await releaseOpen.promise
      order.push('opened')
      return handle
    },
    maintenance: async (_id: SessionId, run: (
      owner: { append: () => void; flush: () => Promise<void> }, admitted: AbortSignal,
    ) => Promise<void>) => {
      order.push('descriptor')
      await run({ append() {}, async flush() {} }, signal)
    },
  } as unknown as NativeSessionContinuations
  const context = {
    signal,
    scope: { contains: () => true },
    optional: () => undefined,
    require: () => ({
      delegationAuthority: () => ({ toolNames: [], programToolNames: [], builtinToolNames: [], approvalRequired: false }),
      configuration: () => ({}),
      continuations: () => operations,
    }),
  } as unknown as NativeContext
  const provider = new NativeSubagentContinuations(context, 'spawn', () => {}, () => {})
  const request: NativeSubagentRequest = {
    id: childId, agent, session, label: 'child', prompt: [{ type: 'text', text: 'inspect' }], maxDepth: 1,
    routeOverrides: {},
    config: { cwd: '/workspace', provider: 'model', model: 'test', systemPrompt: '', maxSteps: 1, builtinTools: false },
  }
  const starting = provider.start(request, signal)
  await persisted.promise
  const closing = provider.close(childId)
  let closed = false
  void closing.then(() => { closed = true })
  await Promise.resolve()
  expect(closed).toBe(false)
  expect(disposed).toBe(false)
  releaseOpen.resolve(undefined)
  await expect(starting).resolves.toMatchObject({ id: childId })
  await closing
  expect(order).toEqual(['persisted', 'opened', 'descriptor', 'enqueue', 'dispose'])
})

it('interrupts a published child and releases it when enqueue fails', async () => {
  const parentId = SessionId('interrupt-parent')
  const childId = SessionId('interrupt-child')
  const session = Session.create(parentId, undefined, {
    version: SESSION_FORMAT_VERSION, id: parentId, createdAt: 0, cwd: '/workspace', isSeeded: false,
  })
  const parent = { scope: { contains: () => true } } as unknown as NativeAgent
  const childAgent = { scope: { contains: () => false } } as unknown as NativeAgent
  const signal = new AbortController().signal
  const interrupted: unknown[] = []
  const disposeError: { current?: Error } = {}
  const handle = {
    id: childId, agent: childAgent, isClosing: false, done: new Promise<void>(() => {}),
    interrupt: (reason: unknown) => { interrupted.push(reason) },
    enqueue: async () => { throw new Error('enqueue failed') },
    dispose: async () => { if (disposeError.current !== undefined) throw disposeError.current },
  } as unknown as NativeSessionContinuation
  const operations = {
    open: async () => handle,
    maintenance: async (_id: SessionId, run: (
      owner: { append: () => void; flush: () => Promise<void> }, admitted: AbortSignal,
    ) => Promise<void>) => { await run({ append() {}, async flush() {} }, signal) },
    isClosing: false,
    deliver: async () => {},
  } as unknown as NativeSessionContinuations
  const context = {
    signal, scope: { contains: () => true }, optional: () => undefined,
    require: () => ({
      delegationAuthority: () => ({ toolNames: [], programToolNames: [], builtinToolNames: [], approvalRequired: false }),
      configuration: () => ({}), continuations: () => operations,
    }),
  } as unknown as NativeContext
  const provider = new NativeSubagentContinuations(context, 'spawn', () => {}, () => {})
  const request: NativeSubagentRequest = {
    id: childId, agent: parent, session, label: 'child', prompt: [{ type: 'text', text: 'inspect' }], maxDepth: 1,
    routeOverrides: {},
    config: { cwd: '/workspace', provider: 'model', model: 'test', systemPrompt: '', maxSteps: 1, builtinTools: false },
  }
  await expect(provider.start(request, signal)).rejects.toThrow('enqueue failed')
  provider.interrupt(parent, session, childId)
  expect(interrupted).toEqual([{ kind: 'user' }])
  provider.interrupt(parent, session, SessionId('absent'))
  expect(() => { provider.interrupt(childAgent, session, childId) }).toThrow(/live ancestor/u)
  await provider.close(SessionId('absent'))
  disposeError.current = new Error('cleanup failed')
  await expect(provider.dispose()).rejects.toThrow(AggregateError)
})

it('stops a delivery when the child is archived at each admission point', async () => {
  const parentId = SessionId('archived-parent')
  const childId = SessionId('archived-child')
  const session = Session.create(parentId, undefined, {
    version: SESSION_FORMAT_VERSION, id: parentId, createdAt: 0, cwd: '/workspace', isSeeded: false,
  })
  const agent = { scope: { contains: () => true } } as unknown as NativeAgent
  const signal = new AbortController().signal
  const descriptor = snapshotSubagentDescriptor({ mode: 'continuable', provider: 'spawn', label: 'child' })
  const observed = { header: { id: childId, parentSession: parentId, cwd: '/workspace', delegationDepth: 1 },
    events: [{ type: 'subagent/descriptor', data: descriptor }], inheritedEventCount: 0,
    defaults: { cwd: '/workspace', provider: 'spawn', model: 'test', systemPrompt: '', maxSteps: 1, builtinTools: false } }
  const handle = {
    id: childId, agent, isClosing: false, done: new Promise<void>(() => {}),
    enqueue: async () => MessageId('accepted'), dispose: async () => {}, interrupt: () => {},
  } as unknown as NativeSessionContinuation
  let archived = true
  const operations = {
    open: async () => handle,
    observe: async () => observed,
    maintenance: async (_id: SessionId, run: (
      owner: { append: () => void; flush: () => Promise<void> }, admitted: AbortSignal,
    ) => Promise<void>) => {
      await run({ append() {}, async flush() {} }, signal)
    },
  } as unknown as NativeSessionContinuations
  const context = {
    signal, scope: { contains: () => true }, optional: () => undefined,
    require: () => ({
      delegationAuthority: () => ({ toolNames: [], programToolNames: [], builtinToolNames: [], approvalRequired: false }),
      configuration: () => ({}), continuations: () => operations,
    }),
  } as unknown as NativeContext
  const blocked = new NativeSubagentContinuations(context, 'spawn', () => {}, () => {}, () => archived)
  await expect(blocked.send(agent, session, childId, [], signal)).rejects.toThrow(/archived/u)

  archived = false
  const afterObserve = new NativeSubagentContinuations(context, 'spawn', () => {}, () => {}, () => archived, async () => {})
  operations.observe = (async () => { archived = true; return observed }) as unknown as typeof operations.observe
  await expect(afterObserve.send(agent, session, childId, [], signal)).rejects.toThrow(/archived/u)

  archived = false
  const afterRetain = new NativeSubagentContinuations(context, 'spawn', () => {}, () => {}, () => archived, async () => { archived = true })
  operations.observe = (async () => observed) as unknown as typeof operations.observe
  await expect(afterRetain.send(agent, session, childId, [], signal)).rejects.toThrow(/archived/u)

  archived = false
  let checks = 0
  const resident = new NativeSubagentContinuations(context, 'spawn', () => {}, () => {}, () => {
    checks += 1
    return checks > 1
  })
  const request: NativeSubagentRequest = {
    id: childId, agent, session, label: 'child', prompt: [{ type: 'text', text: 'inspect' }], maxDepth: 1,
    routeOverrides: {},
    config: { cwd: '/workspace', provider: 'model', model: 'test', systemPrompt: '', maxSteps: 1, builtinTools: false },
  }
  await resident.start(request, signal)
  await expect(resident.send(agent, session, childId, [], signal)).rejects.toThrow(/archived/u)
})

it('keeps a replaced admission when the same child starts twice', async () => {
  const parentId = SessionId('replace-parent')
  const childId = SessionId('replace-child')
  const session = Session.create(parentId, undefined, {
    version: SESSION_FORMAT_VERSION, id: parentId, createdAt: 0, cwd: '/workspace', isSeeded: false,
  })
  const agent = { scope: { contains: () => true } } as unknown as NativeAgent
  const signal = new AbortController().signal
  let opened = 0
  const release = Promise.withResolvers<undefined>()
  const handle = {
    id: childId, agent, isClosing: false, done: new Promise<void>(() => {}),
    enqueue: async () => MessageId('accepted'), dispose: async () => {}, interrupt: () => {},
  } as unknown as NativeSessionContinuation
  const operations = {
    open: async () => {
      opened += 1
      if (opened === 1) await release.promise
      return handle
    },
    maintenance: async (_id: SessionId, run: (
      owner: { append: () => void; flush: () => Promise<void> }, admitted: AbortSignal,
    ) => Promise<void>) => {
      await run({ append() {}, async flush() {} }, signal)
    },
  } as unknown as NativeSessionContinuations
  const context = {
    signal, scope: { contains: () => true }, optional: () => undefined,
    require: () => ({
      delegationAuthority: () => ({ toolNames: [], programToolNames: [], builtinToolNames: [], approvalRequired: false }),
      configuration: () => ({}), continuations: () => operations,
    }),
  } as unknown as NativeContext
  const provider = new NativeSubagentContinuations(context, 'spawn', () => {}, () => {})
  const request: NativeSubagentRequest = {
    id: childId, agent, session, label: 'child', prompt: [], maxDepth: 1, routeOverrides: {},
    config: { cwd: '/workspace', provider: 'model', model: 'test', systemPrompt: '', maxSteps: 1, builtinTools: false },
  }
  const first = provider.start(request, signal)
  const second = provider.start(request, signal)
  release.resolve(undefined)
  await expect(Promise.all([first, second])).resolves.toHaveLength(2)
})
