/** Durable spill projections through the Native Tool registry and program dispatch. */
import { expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { createUserMessage, ToolCallId } from '@redspark/rsh-llm/native'
import { Session, SessionId, type SessionEvent } from '@redspark/rsh-session/native'
import {
  createNativePtcDispatch, type NativeToolExecution, type NativeToolRegistry, type NativeToolResult,
} from '@redspark/rsh-native-tools'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { SpillLocator, type SpillOperations } from '@redspark/rsh-spill'
import { plugin } from '../src/native.ts'

const full = '前半行：'.repeat(100) + '后半行：'.repeat(100)

function textResult(text: string): NativeToolResult {
  return { content: [{ type: 'text', text }], isError: false }
}

function makeStore() {
  return {
    saveText: vi.fn<SpillOperations['saveText']>(async input => ({
      locator: SpillLocator('/spill/complete.txt'), bytes: Buffer.byteLength(input.content),
      retrievalHint: 'Read the full result.',
    })),
  }
}

async function fixture(store: SpillOperations) {
  const scope = new NativeScope()
  let tools: NativeToolRegistry | undefined
  let agents: NativeAgentRegistry | undefined
  const provider: NativePlugin = {
    apiVersion: 1, name: 'test-spill-store', targets: ['host'], requires: [], provides: ['spillStore'],
    resolve: () => (ctx) => { ctx.provide('spillStore', store) },
  }
  const capture: NativePlugin = {
    apiVersion: 1, name: 'test-spill-tools', targets: ['host'], requires: ['tools', 'agents'], provides: [],
    resolve: () => (ctx) => { tools = ctx.require('tools'); agents = ctx.require('agents') },
  }
  const base = [agentsPlugin, toolsPlugin, provider, capture].map(plugin => ({ plugin, scope, config: undefined }))
  const installation = [...base, { plugin, scope, config: { maxInlineBytes: 200 } }]
  const host = new NativeHost(resolveInstallation(installation, 'host'))
  await host.start()
  if (tools === undefined || agents === undefined) {
    await host.stop()
    throw new Error('missing Native Tool fixture services')
  }
  const registry = tools
  const agent = { id: NativeAgentId('spill-test'), scope }
  const release = agents.register(agent)
  const session = Session.create(SessionId('spill-test'))
  const events: SessionEvent[] = []
  const stopObserving = session.onAppend((event) => { events.push(event) })
  const call: NativeToolExecution = {
    agent, session, name: 'read', callId: ToolCallId('outer'), arguments: {},
    signal: host.signal,
    appendEvent: async (type, data, ...opts) => session.append(type, data, ...opts),
  }
  return {
    registry, events, call,
    removePolicy: () => host.replace(resolveInstallation(base, 'host')),
    dispose: async () => { stopObserving(); await release(); await host.stop() },
  }
}

const schema = (name: string) => ({
  name, description: 'Tool fixture.', parameters: { type: 'object' as const, properties: {} },
})

it('spills the final canonical tool text and keeps a downstream policy’s value and context', async () => {
  const store = makeStore()
  const { registry, call, removePolicy, dispose } = await fixture(store)
  const guidance = createUserMessage({ content: [{ type: 'text', text: 'guidance' }], source: { kind: 'plugin', plugin: 'fixture' } })
  const removeTool = registry.registerValueTool({
    schema: schema('large'),
    output: { schema: { type: 'string' }, render: (_call, value) => {
      if (typeof value !== 'string') throw new TypeError('fixture expects a string result')
      return textResult(value)
    } },
    execute: async () => 'ordinary result',
  })
  const removeProjection = registry.postResult(async (_call, _original, next) => ({
    ...await next(), ...textResult(full), additionalContexts: [guidance],
  }))
  try {
    const result = await registry.execute({ ...call, name: 'large' })
    expect(result.value).toBe('ordinary result')
    expect(result.additionalContexts).toEqual([guidance])
    expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('/spill/complete.txt') as unknown })
    expect(Buffer.byteLength(result.content[0]?.type === 'text' ? result.content[0].text : '')).toBeLessThanOrEqual(200)
    expect(store.saveText).toHaveBeenCalledWith(expect.objectContaining({
      owner: { sessionId: call.session.id }, content: full,
      source: { kind: 'tool', toolName: 'large', callId: call.callId, label: 'result' },
    }), expect.any(AbortSignal))

    await removePolicy()
    const afterRelease = await registry.execute({ ...call, name: 'large' })
    expect(afterRelease.content).toEqual(textResult(full).content)
    expect(store.saveText).toHaveBeenCalledOnce()
  } finally {
    await removeProjection()
    await removeTool()
    await dispose()
  }
})

it('returns the complete nested read before spilling its durable copy and drains the saved log on close', async () => {
  const entered = Promise.withResolvers<undefined>()
  const barrier = Promise.withResolvers<undefined>()
  const store = makeStore()
  const save = store.saveText.getMockImplementation()!
  store.saveText.mockImplementation(async (input, signal) => {
    entered.resolve(undefined)
    await barrier.promise
    return save(input, signal)
  })
  const { registry, events, call, dispose } = await fixture(store)
  const removeRead = registry.register({ schema: schema('read'), execute: async () => textResult(full) })
  const dispatch = createNativePtcDispatch(registry, { ...call, name: 'run_code' }, 1)
  try {
    const value = await dispatch.dispatch('read', {})
    expect(value.content).toEqual(textResult(full).content)
    await entered.promise
    expect(events.some(event => event.type === 'tool/ptc-dispatch')).toBe(false)
    let closed = false
    const close = dispatch.close().then(() => { closed = true })
    await Promise.race([close, new Promise<void>(resolve => setImmediate(resolve))])
    expect(closed).toBe(false)
    barrier.resolve(undefined)
    await close
    const log = events.find(event => event.type === 'tool/ptc-dispatch')
    expect(log?.data.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('/spill/complete.txt') as unknown })
    expect(log?.data.isError).toBe(false)
    expect(store.saveText).toHaveBeenCalledWith(expect.objectContaining({
      content: full, source: expect.objectContaining({ toolName: 'read', label: 'dispatch' }) as unknown,
    }) as unknown, expect.any(AbortSignal))
  } finally {
    barrier.resolve(undefined)
    try { await dispatch.close() } finally {
      await removeRead()
      await dispose()
    }
  }
})
