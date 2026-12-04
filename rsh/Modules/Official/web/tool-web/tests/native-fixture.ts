/** Native tool registry and a Session owner shared by the web tool tests. */
import { afterEach } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type InstallationRequest, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { plugin as timeoutPolicyPlugin } from '@redspark/rsh-tool-call-timeout-policy/native'
import { plugin as promptPlugin } from '@redspark/rsh-native-prompt/native'
import type { NativeToolExecution, NativeToolRegistry } from '@redspark/rsh-native-tools'
import type { NativePromptRegistry } from '@redspark/rsh-native-prompt'
import { createLaunchEnvironmentSnapshot, launchEnvironmentProvider } from '@redspark/rsh-launch-environment/native'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { ToolCallId } from '@redspark/rsh-llm/native'
import {
  plugin as webPlugin, type NativeWebConfig, type NativeWebFetchProvider, type NativeWebSearchProvider, type NativeWebService,
} from '@redspark/rsh-web/native'
import { plugin as webToolsPlugin } from '../src/native.ts'

const hosts: NativeHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

/** Boot the Native web tools with optional test providers or product plugins. */
export async function mountWebTools(options: {
  config?: unknown
  webConfig?: NativeWebConfig
  search?: NativeWebSearchProvider
  fetch?: NativeWebFetchProvider
  extra?: readonly Omit<InstallationRequest, 'scope'>[]
} = {}) {
  const scope = new NativeScope()
  let agents!: NativeAgentRegistry
  let tools!: NativeToolRegistry
  let prompt!: NativePromptRegistry
  let web!: NativeWebService
  const capture: NativePlugin = {
    apiVersion: 1, name: 'web-tools-fixture', targets: ['host'], requires: ['web', 'tools', 'agents', 'promptSections'], provides: [],
    resolve: () => (context) => {
      agents = context.require('agents')
      tools = context.require('tools')
      prompt = context.require('promptSections')
      web = context.require('web')
      if (options.search !== undefined) context.effect(web.registerSearchProvider(options.search))
      if (options.fetch !== undefined) context.effect(web.registerFetchProvider(options.fetch))
    },
  }
  const toolWeb = { plugin: webToolsPlugin, scope, config: options.config }
  const host = new NativeHost(resolveInstallation([
    { plugin: launchEnvironmentProvider(createLaunchEnvironmentSnapshot([])), scope, config: undefined },
    { plugin: webPlugin, scope, config: options.webConfig },
    { plugin: toolsPlugin, scope, config: undefined },
    { plugin: timeoutPolicyPlugin, scope, config: undefined },
    { plugin: promptPlugin, scope, config: undefined },
    { plugin: agentPlugin, scope, config: undefined },
    { plugin: capture, scope, config: undefined },
    ...(options.extra ?? []).map(request => ({ ...request, scope })),
    toolWeb,
  ], 'host'))
  hosts.push(host)
  await host.start()

  const agent = { id: NativeAgentId('web-tools-owner'), scope }
  agents.register(agent)
  const id = SessionId('web-tools-session')
  const session = Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: process.cwd() })
  let counter = 0
  function invocation(name: string, args: unknown, signal = new AbortController().signal): NativeToolExecution {
    return {
      agent, session, callId: ToolCallId(`web-call-${++counter}`), name, arguments: args, signal,
      appendEvent: async (type, data, ...opts) => session.append(type, data, ...opts),
    }
  }

  return {
    scope, web, tools, prompt, invocation,
    call: (name: string, args: unknown, signal?: AbortSignal) => tools.execute(invocation(name, args, signal)),
    remove: () => host.remove(toolWeb),
    stop: () => host.stop(),
  }
}
