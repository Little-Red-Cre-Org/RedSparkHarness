import { expect, it, vi } from 'vitest'
import { ToolCallId, MessageId } from '@redspark/rsh-llm/native'
import { NativeAgentId } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as promptsPlugin } from '@redspark/rsh-native-prompt/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as sessionsPlugin } from '@redspark/rsh-native-session-execution/native'
import { plugin as subagentsPlugin, type NativeSubagentOperations } from '@redspark/rsh-native-subagent/native'
import type { NativeToolExecution, NativeToolRegistry } from '@redspark/rsh-native-tools'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { plugin } from '../src/native.ts'

it('routes typed tool calls to the selected Subagent authority and removes the registrations on stop', async () => {
  const scope = new NativeScope()
  const agent = { id: NativeAgentId('parent'), scope }
  const session = Session.create(SessionId(agent.id))
  const cancellation = new AbortController()
  const signal = cancellation.signal
  const send = vi.fn<NativeSubagentOperations['sendMessage']>().mockResolvedValue(MessageId('accepted'))
  const interrupt = vi.fn<NativeSubagentOperations['interrupt']>()
  let tools: NativeToolRegistry | undefined
  const observe: NativePlugin = {
    apiVersion: 1, name: 'observe-controls', targets: ['host'], requires: ['tools', 'agents', 'subagentControls'], provides: [],
    resolve: () => (context) => {
      const controls = context.require('subagentControls')
      const registry = context.require('tools')
      expect(controls.tools).toBe(registry)
      controls.subagents.sendMessage = send
      controls.subagents.interrupt = interrupt
      context.effect(context.require('agents').register(agent))
      tools = registry
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: agentsPlugin, scope, config: undefined }, { plugin: promptsPlugin, scope, config: undefined },
    { plugin: sessionsPlugin, scope, config: undefined }, { plugin: toolsPlugin, scope, config: undefined },
    { plugin: subagentsPlugin, scope, config: { providerName: 'spawn' } },
    { plugin, scope, config: undefined }, { plugin: observe, scope, config: undefined },
  ], 'host'))
  const execute = (name: string, args: unknown) => {
    if (tools === undefined) throw new Error('Control fixture did not publish tools')
    const call: NativeToolExecution = {
      agent, session, signal, name, arguments: args, callId: ToolCallId(name),
      appendEvent: () => { throw new Error('Control fixture has no Session writer') },
    }
    return tools.execute(call)
  }
  try {
    await host.start()
    await expect(execute('send_message', { agent_id: 'child', message: 'follow up' })).resolves.toMatchObject({
      isError: false, value: { messageId: 'accepted' },
    })
    expect(send).toHaveBeenCalledExactlyOnceWith({
      agent, session, target: SessionId('child'), content: [{ type: 'text', text: 'follow up' }],
    }, expect.any(AbortSignal))
    await expect(execute('interrupt_agent', { agent_id: 'child' })).resolves.toMatchObject({ value: { accepted: true } })
    expect(interrupt).toHaveBeenCalledExactlyOnceWith({ agent, session, target: SessionId('child') })
    await expect(execute('send_message', { agent_id: 'child', message: '' })).rejects.toThrow(/must be nonempty/)
    expect(send).toHaveBeenCalledTimes(1)
    cancellation.abort(Error('caller stopped'))
    expect(send.mock.calls[0]?.[1].aborted).toBe(true)
  } finally {
    await host.stop()
  }
  expect(tools?.schemas(scope)).toEqual([])
})
