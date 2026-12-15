import { Worker } from 'node:worker_threads'
import { afterEach, expect, it, vi } from 'vitest'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeScope } from '@redspark/rsh-native-runtime'
import type { NativeSubagentOperations, NativeSubagentResult } from '@redspark/rsh-native-subagent/native'
import type { NativeToolExecution } from '@redspark/rsh-native-tools'
import { Session, SessionId } from '@redspark/rsh-session/native'
import type { NativeWorkflowObserver, NativeWorkflowStartRequest } from '@redspark/rsh-workflow/native'
import { NativeWorkflowWorkerProvider, resolveNativeWorkflowWorkerConfig } from '../src/native.ts'
import { workerSpawnEnv } from '../src/host.ts'

const teardown: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(teardown.splice(0).map(release => release())) })

function fixture(startChild?: NativeSubagentOperations['start'], disposeGraceMs = 50) {
  const agents = new NativeAgentRegistry({ emit() {} })
  const agent = { id: NativeAgentId('parent'), scope: new NativeScope() }
  const releaseAgent = agents.register(agent)
  const session = Session.create(SessionId(agent.id))
  const signal = new AbortController().signal
  const parent: NativeToolExecution = {
    agent, session, callId: ToolCallId('workflow'), name: 'workflow', arguments: {}, signal,
    appendEvent: () => { throw new Error('Worker Provider has no Session writer') },
  }
  const childId = SessionId('child')
  const completed: NativeSubagentResult = {
    id: childId, provider: 'spawn', output: [{ type: 'text', text: 'answer' }], stopReason: 'completed',
  }
  const resolve = vi.fn<NativeSubagentOperations['resolve']>(({ options, ...request }) => ({
    ...request, maxDepth: options.maxDepth, routeOverrides: {},
    config: { cwd: process.cwd(), systemPrompt: '', maxSteps: 1, provider: 'mock', model: 'fixture' },
    ...options.outputSchema === undefined ? {} : { outputSchema: options.outputSchema },
  }))
  const childDispose = vi.fn(async () => {})
  const start = vi.fn<NativeSubagentOperations['start']>(startChild ?? (async () => ({
    id: childId, result: Promise.resolve(completed), dispose: childDispose,
  })))
  const observer = { phase: vi.fn(), log: vi.fn(), agentStart: vi.fn(), agentEnd: vi.fn() } satisfies NativeWorkflowObserver
  const warn = vi.fn()
  const provider = new NativeWorkflowWorkerProvider(resolveNativeWorkflowWorkerConfig({
    subagentProvider: 'spawn', disposeGraceMs, maxTotalAgents: 2,
  }), agents, { providerName: 'spawn', resolve, start }, { logger: { warn } })
  teardown.push(async () => {
    try { await provider.dispose() } finally { await agents.dispose() }
  })
  return { childId, resolve, start, childDispose, observer, warn, releaseAgent, provider,
    run: (script: string, overrides?: Partial<NativeWorkflowStartRequest>) => provider.start({
      parent, signal, observer, script, meta: { name: 'workflow-test', description: 'Test Native worker' }, ...overrides,
    }),
  }
}

it('passes exact parent authority and structured child options to the selected resolver', async () => {
  const f = fixture(async () => ({
    id: SessionId('structured-child'), dispose: async () => {},
    result: Promise.resolve({ id: SessionId('structured-child'), provider: 'spawn', output: [],
      structured: { answer: 42 }, stopReason: 'completed' }),
  }))
  const run = f.run(`
    phase('read')
    log('accepted')
    return (await agent(args.prompt, { label: 'one', provider: 'route', model: 'fixture', schema: {
      type: 'object', properties: { answer: { type: 'number' } }, required: ['answer']
    } })).answer
  `, { args: { prompt: 'Read this' } })
  await expect(run.result).resolves.toEqual({ value: 42, stopReason: 'completed', agentsStarted: 1 })
  expect(f.resolve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    agent: expect.objectContaining({ id: 'parent' }) as unknown, session: expect.objectContaining({ id: 'parent' }) as unknown,
    prompt: [{ type: 'text', text: 'Read this' }],
    options: { provider: 'route', model: 'fixture', maxDepth: 3, outputSchema: expect.objectContaining({ type: 'object' }) as unknown },
  }) as unknown)
  expect(f.observer.phase).toHaveBeenCalledWith('read')
  expect(f.observer.log).toHaveBeenCalledWith('accepted')
  expect(f.observer.agentStart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ label: 'one', seq: 1 }))
  expect(f.observer.agentEnd).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: 'completed', seq: 1 }))
})

it('disposes a published child once after cancellation grace and before the worker exits', async () => {
  // The spy calls the original with the worker as `this`. A bare reference is required for that rebind.
  // oxlint-disable-next-line typescript/unbound-method -- rebound through originalTerminate.call(this)
  const originalTerminate = Worker.prototype.terminate
  let releaseExit: (() => void) | undefined
  const exitAllowed = new Promise<void>((resolve) => { releaseExit = resolve })
  let exited = false
  const terminate = vi.spyOn(Worker.prototype, 'terminate').mockImplementation(function (this: Worker) {
    return exitAllowed.then(() => {
      exited = true
      return originalTerminate.call(this)
    })
  })
  const dispose = vi.fn(async () => {})
  const f = fixture(async () => ({
    id: SessionId('grace-child'),
    result: new Promise<NativeSubagentResult>(() => {}),
    dispose,
  }), 0)
  try {
    const run = f.run('await agent("stay open")')
    await vi.waitFor(() => {
      expect(f.observer.agentStart).toHaveBeenCalledWith(expect.objectContaining({ childId: 'grace-child' }))
    })
    expect(f.start).toHaveBeenCalledOnce()
    run.cancel('grace beats result')
    await expect(run.result).resolves.toMatchObject({ stopReason: 'cancelled' })
    expect(exited, 'dispose is asserted before the held worker exit runs').toBe(false)
    expect(dispose).toHaveBeenCalledOnce()
    expect(terminate).toHaveBeenCalledOnce()
  } finally {
    releaseExit?.()
    terminate.mockRestore()
  }
})

it('rejects invalid syntax, route, limits and a pre-aborted signal before allocating a worker', () => {
  const f = fixture()
  expect(() => f.run('return ; ; )')).toThrow(expect.objectContaining({ code: 'SCRIPT_PARSE' }))
  expect(() => f.run('export const meta = {}; return 1')).toThrow(/request field/)
  expect(() => f.run('return 1', { subagentProvider: 'missing' })).toThrow(expect.objectContaining({ code: 'AGENT_START' }))
  expect(() => f.run('return 1', { maxTotalAgents: 3 })).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENT' }))
  expect(() => f.run('return 1', { maxTotalAgents: 0 })).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENT' }))
  const stopped = Error('parent already stopped')
  expect(() => f.run('return 1', { signal: AbortSignal.abort(stopped) })).toThrow(stopped)
  expect(f.start).not.toHaveBeenCalled()
})

it('stops a worker at the requested child cap and reaps its admitted child', async () => {
  const f = fixture()
  const run = f.run("await agent('first'); return await agent('excess')", { maxTotalAgents: 1 })
  await expect(run.result).resolves.toMatchObject({ stopReason: 'error', error: expect.stringMatching(/cap|limit|maximum/i) as unknown })
  await run.dispose()
  expect(f.start).toHaveBeenCalledTimes(1)
  expect(f.childDispose).toHaveBeenCalledTimes(1)
})

it('suppresses child lifecycle notices when provider startup rejects', async () => {
  const f = fixture(async () => { throw Error('startup failed') })
  const run = f.run("return await agent('unavailable')")
  await expect(run.result).resolves.toMatchObject({ stopReason: 'error', error: expect.stringContaining('startup failed') as unknown })
  expect(f.observer.agentStart).not.toHaveBeenCalled()
  expect(f.observer.agentEnd).not.toHaveBeenCalled()
})

it('reaps a late child and waits for its exact cleanup after cancellation', async () => {
  const installed = Promise.withResolvers<undefined>()
  const publish = Promise.withResolvers<undefined>()
  const cleanup = Promise.withResolvers<undefined>()
  const dispose = vi.fn(() => cleanup.promise)
  let childSignal: AbortSignal | undefined
  const id = SessionId('late-child')
  const f = fixture(async (_request, signal) => {
    childSignal = signal
    installed.resolve(undefined)
    await publish.promise
    return { id, result: Promise.resolve({ id, provider: 'spawn', output: [], stopReason: 'aborted' }), dispose }
  })
  try {
    const run = f.run("return await agent('wait for publication')")
    await installed.promise
    run.cancel('user stopped')
    expect(childSignal?.aborted).toBe(true)
    publish.resolve(undefined)
    await vi.waitFor(() =>{  expect(dispose).toHaveBeenCalledOnce() })
    const drained = vi.fn()
    const disposal = run.dispose().then(drained)
    expect(run.dispose()).toBe(run.dispose())
    await expect(run.result).resolves.toMatchObject({ stopReason: 'cancelled' })
    expect(drained).not.toHaveBeenCalled()
    expect(f.observer.agentStart).not.toHaveBeenCalled()
    expect(f.observer.agentEnd).not.toHaveBeenCalled()
    cleanup.resolve(undefined)
    await disposal
  } finally {
    publish.resolve(undefined)
    cleanup.resolve(undefined)
  }
})

it('terminates a parked script on parent release and rejects new work after Provider teardown', async () => {
  const f = fixture()
  const run = f.run("log('parked'); await new Promise(() => {})")
  await vi.waitFor(() =>{  expect(f.observer.log).toHaveBeenCalledWith('parked') })
  await f.releaseAgent()
  await expect(run.result).resolves.toMatchObject({ stopReason: 'cancelled' })
  expect(f.provider.dispose()).toBe(f.provider.dispose())
  expect(() => f.run('return 1')).toThrow(/disposed/)
})

it('releases the exact caller abort listener and reports contained observer failures', async () => {
  const f = fixture()
  const signal = new AbortController().signal
  const removed = vi.spyOn(signal, 'removeEventListener')
  f.observer.log.mockRejectedValue(Error('observer failed'))
  const run = f.run("log('observe'); return 42", { signal })
  await expect(run.result).resolves.toEqual({ value: 42, stopReason: 'completed', agentsStarted: 0 })
  expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('observer failed'))
})

it('passes only the tsx path pin and platform temp settings to a source worker', () => {
  expect(workerSpawnEnv('linux', '/fixture/tsconfig.json')).toEqual({ TSX_TSCONFIG_PATH: '/fixture/tsconfig.json' })
  expect(Object.keys(workerSpawnEnv('win32')).sort()).toEqual(['TEMP', 'TMP'])
})
