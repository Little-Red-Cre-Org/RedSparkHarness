/** The built-in contributes and withdraws window tools through the Native Host. */
import { expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as approvalPlugin } from '@redspark/rsh-native-approval/native'
import { plugin as sessionsPlugin, type NativeActiveSessionOperations, type NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/native'
import type { NativeToolRegistry } from '@redspark/rsh-native-tools'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { plugin } from '../src/index.ts'

const namedTools = ['computer_use_discover', 'computer_use_observe', 'computer_use_act']

it('takes no editable configuration', () => {
  expect(() => plugin.resolve({})).toThrow('Computer Use takes no profile configuration')
})

it.each(['tools', 'sessions', 'approval', 'none'] as const)('honors reduced Host compositions (missing %s)', async (missing) => {
  const scope = new NativeScope()
  let agents: NativeAgentRegistry | undefined
  let active: NativeActiveSessionOperations | undefined
  let tools: NativeToolRegistry | undefined
  const capture: NativePlugin = {
    apiVersion: 1, name: 'computer-use-fixture-observer', targets: ['host'], requires: ['agents'],
    optional: ['tools', 'activeSessions'], provides: [],
    resolve: () => (context) => {
      agents = context.require('agents')
      active = context.optional('activeSessions')
      tools = context.optional('tools')
    },
  }
  const base = [
    agentsPlugin,
    ...(missing === 'tools' ? [] : [toolsPlugin]),
    ...(missing === 'sessions' ? [] : [sessionsPlugin]),
    ...(missing === 'approval' ? [] : [approvalPlugin]),
    capture,
  ].map(entry => ({ plugin: entry, scope, config: undefined }))
  const host = new NativeHost(resolveInstallation([...base, { plugin, scope, config: undefined }], 'host'))
  try {
    await host.start()
    if (missing !== 'none') {
      expect(tools?.schemas(scope).map(tool => tool.name) ?? []).toEqual([])
      return
    }
    if (agents === undefined || active === undefined || tools === undefined) throw new Error('Missing fixture services')
    expect(tools.schemas(scope).map(tool => tool.name)).toEqual(namedTools)
    const id = SessionId('computer-use-installation')
    const agent = { id: NativeAgentId(id), scope }
    const session = Session.create(id)
    const unregisterAgent = agents.register(agent)
    try {
      // This fixture detaches before tool execution, so it needs no writer or inbox.
      const detach = await active.register({ agent, session, writerAvailable: true, invocation: 'root' } as NativeActiveSessionOwner)
      await detach()
    } finally { await unregisterAgent() }
    await host.replace(resolveInstallation(base, 'host'))
    expect(tools.schemas(scope)).toEqual([])
  } finally { await host.stop() }
})
