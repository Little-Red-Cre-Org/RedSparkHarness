import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type InstallationRequest } from '@redspark/rsh-native-runtime'
import { NativeAgentId } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { plugin as promptsPlugin } from '@redspark/rsh-native-prompt/native'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { plugin as lspPlugin } from '@redspark/rsh-lsp/native'
import type { LspProvider } from '@redspark/rsh-lsp'
import { plugin } from '../src/native.ts'

interface Options {
  readonly providers?: readonly LspProvider[]
  readonly config?: unknown
  readonly extra?: (scope: NativeScope) => InstallationRequest[]
}

/** Mount the Native language tool and observe its registered execution budget. */
export async function mountLspTool(options: Options = {}) {
  const scope = new NativeScope()
  const agent = { id: NativeAgentId('lsp-test-owner'), scope }
  let seq = 0
  let timeoutMs: number | undefined
  let toolAccess: {
    tools: import('@redspark/rsh-native-tools').NativeToolRegistry
    prompt: import('@redspark/rsh-native-prompt').NativePromptRegistry
  } | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'lsp-tool-test-consumer', targets: ['host'],
    requires: ['agents', 'tools', 'promptSections', 'lsp'], provides: [],
    resolve: () => (context) => {
      const agents = context.require('agents')
      const tools = context.require('tools')
      const lsp = context.require('lsp')
      context.effect(agents.register(agent))
      for (const provider of options.providers ?? []) context.effect(lsp.registerProvider(provider))
      context.effect(tools.aroundExecution((call, declaration, next) => {
        timeoutMs = declaration.timeoutMs
        return next(call.signal)
      }, scope))
      toolAccess = { tools, prompt: context.require('promptSections') }
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: agentsPlugin, scope, config: undefined },
    { plugin: toolsPlugin, scope, config: undefined },
    { plugin: promptsPlugin, scope, config: undefined },
    { plugin: lspPlugin, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
    { plugin, scope, config: options.config },
    ...options.extra?.(scope) ?? [],
  ], 'host'))
  await host.start()
  if (toolAccess === undefined) {
    await host.stop()
    throw new Error('Native LSP tool services are unavailable')
  }
  const { tools, prompt } = toolAccess
  return {
    host, tools, prompt,
    observedTimeout: () => timeoutMs,
    call(args: unknown, cwd: string | null) {
      seq += 1
      const id = SessionId(`lsp-test-${seq}`)
      const session = Session.create(id, [], {
        id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false,
        ...(cwd === null ? {} : { cwd }),
      })
      return tools.execute({
        agent, session, callId: ToolCallId(`lsp-call-${seq}`), name: 'lsp', arguments: args,
        signal: new AbortController().signal,
        appendEvent: async (type, data, ...rest) => session.append(type, data, ...rest),
      })
    },
  }
}
