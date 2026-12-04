/** Tools and independently owned MCP installations in a Native registration scope. */
import { randomUUID } from 'node:crypto'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeScope, ResourceOwner } from '@redspark/rsh-native-runtime'
import { NativeToolRegistry, type NativeToolExecution } from '@redspark/rsh-native-tools'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { ToolCallId } from '@redspark/rsh-llm/brand'
import type { NativeModel } from '@redspark/rsh-native-model-execution'
import { installNativeMcpClient, resolveNativeMcpConfig, type NativeMcpClientPorts } from '../src/native.ts'

/** Select an exact model through the durable request header read by MCP tool invocations.
 * @param session - active tool call Session.
 * @param model - precise model id in the test catalog.
 */
export function selectModel(session: Session, model: string): void {
  session.append('request/header', {
    header: { config: { provider: 'visual', model } },
    reason: session.requestHeader() === undefined ? 'initial' : 'change',
  })
}

/** Shared Native scope with the actual tool registry and test diagnostics.
 * @returns isolated registry, Session, and explicitly owned MCP installation operations.
 */
export function nativeToolFixture(dependencies: {
  attachments?: NativeMcpClientPorts['attachments']
  model?: NativeModel
} = {}) {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const tools = new NativeToolRegistry(agents, scope)
  const agent = { id: NativeAgentId(randomUUID()), scope }
  const releaseAgent = agents.register(agent)
  const session = Session.create(SessionId(randomUUID()))
  const owners: ResourceOwner[] = []
  const warns: string[] = []
  const errors: string[] = []
  const infos: string[] = []
  const logger = {
    warn: (message: string) => { warns.push(message) },
    error: (message: string) => { errors.push(message) },
    info: (message: string) => { infos.push(message) },
  }
  const controller = new AbortController()
  const bridge = { tools, scope, logger, attachments: dependencies.attachments, model: dependencies.model, signal: controller.signal }
  return {
    ...bridge, session, logs: { warns, errors, infos },
    get(name: string, at = scope) { return tools.schemas(at).find(schema => schema.name === name) },
    install(config: unknown, at: NativeScope = scope) {
      const owner = new ResourceOwner()
      owners.push(owner)
      const ready = (async () => {
        try {
          await installNativeMcpClient({
            logger, tools, attachments: dependencies.attachments, model: dependencies.model, scope: at,
            signal: owner.controller.signal, effect: dispose => owner.effect(dispose),
          }, resolveNativeMcpConfig(config))
        } catch (error) {
          await owner.dispose()
          throw error
        }
      })()
      return { ready, dispose: () => owner.dispose() }
    },
    execute(name: string, args: unknown = {}, signal = controller.signal) {
      const call: NativeToolExecution = {
        agent, session, name, arguments: args, signal, callId: ToolCallId(randomUUID()),
        appendEvent: async (type, data, ...options) => session.append(type, data, ...options),
      }
      return tools.execute(call)
    },
    async dispose() {
      const results = await Promise.allSettled(owners.splice(0).map(owner => owner.dispose()))
      try { await tools.clear() } finally { await releaseAgent(); await agents.dispose() }
      for (const result of results) if (result.status === 'rejected') throw result.reason
    },
  }
}
