/** Fleet admission around continuable starts, one-shot runs, and archive. */
import { expect, it } from 'vitest'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import type { NativeContext } from '@redspark/rsh-native-runtime'
import type { NativeSessionContinuation, NativeSessionContinuations } from '@redspark/rsh-native-session-execution'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { MessageId } from '@redspark/rsh-llm/native'
import { snapshotSubagentDescriptor } from '@redspark/rsh-subagent-protocol'
import { NativeSpawnSubagents, type NativeSubagentFleetPolicy, type NativeSubagentRequest } from '../src/index.ts'


function withDelegate(value: unknown, delegate: (
  agent: NativeAgent, session: Session, request: unknown, admitted: AbortSignal,
) => Promise<never>): unknown {
  if (typeof value !== 'object' || value === null) throw new Error('session execution missing')
  const prototype: unknown = Object.getPrototypeOf(value)
  if (typeof prototype !== 'object') throw new Error('session execution missing')
  const copy: unknown = Object.assign(Object.create(prototype), value, { delegate })
  return copy
}

it('reserves continuable and one-shot children and archives a running child', async () => {
  const parentId = SessionId('fleet-parent')
  const childId = SessionId('fleet-child')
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
  const entered = Promise.withResolvers<undefined>()
  const operations = {
    open: async (request: { onSettled?: (
      result: unknown, failure: unknown, observation: unknown,
    ) => Promise<void> }) => {
      await request.onSettled?.(undefined, new Error('settled'), undefined)
      return handle
    },
    observe: async () => observed,
    close: async () => {},
    maintenance: async (_id: SessionId, run: (
      owner: { append: () => void; flush: () => Promise<void> }, admitted: AbortSignal,
    ) => Promise<void>) => {
      await run({ append() {}, async flush() {} }, signal)
    },
  } as unknown as NativeSessionContinuations
  const context = {
    signal, scope: { contains: () => true }, optional: () => undefined,
    require: (name: string) => {
      if (name === 'activeSessions') return { onDetached: () => async () => {} }
      if (name === 'sessionExecution') return {
        delegationAuthority: () => ({ toolNames: [], programToolNames: [], builtinToolNames: [], approvalRequired: false }),
        configuration: () => ({}),
        continuations: () => operations,
        delegate: async (_agent: NativeAgent, _session: Session, _request: unknown, admitted: AbortSignal) => {
          entered.resolve(undefined)
          await new Promise((_resolve, reject) => {
            admitted.addEventListener('abort', () => {
              const error = new Error('Delegated startup aborted', { cause: admitted.reason })
              error.name = 'AbortError'
              reject(error)
            })
          })
        },
      }
      throw new Error(name)
    },
  } as unknown as NativeContext
  const provider = new NativeSpawnSubagents(context, 'spawn')
  const releases: boolean[] = []
  const reservedIds: SessionId[] = []
  const policy: NativeSubagentFleetPolicy = {
    reserve: async (_parent, id) => { reservedIds.push(id); return (retained) => { releases.push(retained) } },
    isClosed: () => false,
    retainExisting: async () => { throw new Error('slot retained') },
    archive: async (_parent, _target, close) => { await close() },
  }
  await expect(provider.archive({ agent, session, target: childId }, signal)).rejects.toThrow(/unavailable/u)
  const bare: NativeSubagentRequest = { ...{
    agent, session, label: 'child', prompt: [], maxDepth: 1, routeOverrides: {},
    config: { cwd: '/workspace', provider: 'model', model: 'test', systemPrompt: '', maxSteps: 1, builtinTools: false },
  } }
  await provider.sendMessage({ agent, session, target: childId, content: [{ type: 'text', text: 'resume' }] }, signal)
  await expect(provider.startContinuable(bare, signal)).resolves.toMatchObject({ provider: 'spawn' })
  const unregister = provider.registerFleetPolicy(policy)
  await expect(provider.startContinuable(bare, signal)).resolves.toMatchObject({ id: reservedIds.at(-1) })
  const anonymous = provider.run(bare, signal)
  await entered.promise
  const anonymousId = reservedIds.at(-1)
  if (anonymousId === undefined) throw new Error('anonymous child was not reserved')
  await provider.archive({ agent, session, target: anonymousId }, signal)
  await expect(anonymous).rejects.toBeTruthy()
  expect(() => { provider.registerFleetPolicy(policy) }).toThrow(/already registered/u)
  await provider.archive({ agent, session, target: SessionId('absent-child') }, signal)
  const request: NativeSubagentRequest = {
    id: childId, agent, session, label: 'child', prompt: [{ type: 'text', text: 'inspect' }], maxDepth: 1,
    routeOverrides: {},
    config: { cwd: '/workspace', provider: 'model', model: 'test', systemPrompt: '', maxSteps: 1, builtinTools: false },
  }
  const cold = SessionId('cold-child')
  observed.header.id = cold
  await expect(provider.sendMessage({ agent, session, target: cold, content: [] }, signal)).rejects.toThrow(/slot retained/u)
  observed.header.id = childId
  await expect(provider.startContinuable(request, signal)).resolves.toMatchObject({ id: childId })
  expect(releases).toEqual([true, false, true])
  const runningId = SessionId('running-child')
  const running = provider.run({ ...request, id: runningId, prompt: [] }, signal)
  await entered.promise
  const stopped = expect(running).rejects.toBeTruthy()
  await provider.archive({ agent, session, target: runningId }, signal)
  await stopped
  const failingId = SessionId('failing-child')
  const failedEntered = Promise.withResolvers<undefined>()
  let failSignal: AbortSignal | undefined
  const saved = context.require.bind(context)
  context.require = ((name: Parameters<NativeContext['require']>[0]) => {
    const execution: unknown = saved(name)
    if (name !== 'sessionExecution') return execution as ReturnType<typeof saved>
    const failDelegate = async (
      _agent: NativeAgent, _session: Session, _request: unknown, admitted: AbortSignal,
    ): Promise<never> => {
      failSignal = admitted
      failedEntered.resolve(undefined)
      return await new Promise<never>((_resolve, reject) => {
        admitted.addEventListener('abort', () => { reject(new Error('delegate failed')) })
      })
    }
    return withDelegate(execution, failDelegate) as ReturnType<typeof saved>
  }) as typeof context.require
  const failing = provider.run({ ...request, id: failingId, prompt: [] }, signal)
  await failedEntered.promise
  await expect(provider.archive({ agent, session, target: failingId }, signal)).rejects.toThrow(/delegate failed/u)
  await expect(failing).rejects.toThrow(/delegate failed/u)
  expect(failSignal).toBeTruthy()
  unregister()
  unregister()
  await provider.dispose()
})
