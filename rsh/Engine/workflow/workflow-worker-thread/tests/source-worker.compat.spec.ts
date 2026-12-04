/**
 * Keyless runtime smoke for the source-mode workflow worker. The Node
 * compatibility matrix runs this WHOLE file, so renaming or removing its test
 * cannot turn the runtime proof into a successful zero-match filter.
 */

import { expect, it, vi } from 'vitest'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeScope } from '@redspark/rsh-native-runtime'
import type { NativeToolExecution } from '@redspark/rsh-native-tools'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { NativeWorkflowWorkerProvider, resolveNativeWorkflowWorkerConfig } from '../src/native.ts'

vi.setConfig({ testTimeout: 30_000 })

it('runs the default worker limits through the Native source Provider', async () => {
  const agents = new NativeAgentRegistry({ emit() {} })
  const scope = new NativeScope()
  const agent = { id: NativeAgentId('workflow-compat-parent'), scope }
  agents.register(agent)
  const session = Session.create(SessionId(agent.id))
  const unavailable = (): never => { throw new Error('Source fixture has no child or writer') }
  const provider = new NativeWorkflowWorkerProvider(resolveNativeWorkflowWorkerConfig({ subagentProvider: 'spawn' }),
    agents, { providerName: 'spawn', resolve: unavailable, start: unavailable }, { logger: console })
  const signal = new AbortController().signal
  const parent: NativeToolExecution = {
    agent, session, callId: ToolCallId('source-worker'), name: 'workflow', arguments: {}, signal, appendEvent: unavailable,
  }
  try {
    const run = provider.start({
      script: 'return 6 * 7',
      meta: { name: 'source-worker-compat', description: 'Exercise the unbuilt worker entry' },
      parent, signal,
    })
    await expect(run.result).resolves.toMatchObject({ value: 42, stopReason: 'completed', agentsStarted: 0 })
  } finally {
    await provider.dispose()
    await agents.dispose()
  }
})
