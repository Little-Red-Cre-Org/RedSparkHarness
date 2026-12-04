import { expect, it, vi } from 'vitest'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeAgentId } from '@redspark/rsh-native-agent'
import { NativeScope } from '@redspark/rsh-native-runtime'
import type { NativeToolExecution } from '@redspark/rsh-native-tools'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { NativeWorkflowRegistry, type NativeWorkflowProvider, type NativeWorkflowStartRequest } from '../src/native.ts'
import { WorkflowRunId } from '../src/types.ts'

function request(scope: NativeScope, signal = new AbortController().signal): NativeWorkflowStartRequest {
  const session = Session.create(SessionId('workflow-parent'))
  const parent: NativeToolExecution = {
    agent: { id: NativeAgentId(session.id), scope }, session, signal, callId: ToolCallId('workflow'),
    name: 'workflow', arguments: {}, appendEvent: () => { throw new Error('Registry fixture has no writer') },
  }
  return { parent, signal, script: 'return 1', meta: { name: 'workflow', description: 'Scoped dispatch' } }
}

function provider(id: string) {
  const start = vi.fn<NativeWorkflowProvider['start']>(({ meta }) => ({
    id: WorkflowRunId(id), meta,
    result: Promise.resolve({ value: id, stopReason: 'completed', agentsStarted: 0 }),
    cancel() {}, dispose: async () => {},
  }))
  return { name: 'selected', start }
}

it('dispatches to the nearest visible named Provider and retains the run after its registration is removed', async () => {
  const root = new NativeScope()
  const child = new NativeScope(root)
  const sibling = new NativeScope(root)
  const workflow = new NativeWorkflowRegistry(root)
  const ancestor = provider('ancestor')
  const override = provider('override')
  workflow.registerProvider(ancestor)
  const release = workflow.registerProvider(override, child)
  const local = request(child)
  const started = workflow.start('selected', local)
  expect(override.start).toHaveBeenCalledExactlyOnceWith(local)
  expect(workflow.start('selected', request(sibling)).id).toBe('ancestor')
  release()
  expect(workflow.start('selected', local).id).toBe('ancestor')
  await expect(started.result).resolves.toMatchObject({ value: 'override' })
  await started.dispose()
})

it('rejects new, invisible and aborted attempts at their registry admission checks', () => {
  const scope = new NativeScope()
  const workflow = new NativeWorkflowRegistry(scope)
  const selected = provider('ancestor')
  workflow.registerProvider(selected)
  expect(() => workflow.start('unknown', request(scope))).toThrow(/not visible/)
  expect(() => workflow.start('selected', request(new NativeScope()))).toThrow(/outside the Provider realm/)
  expect(() => workflow.start('selected', request(scope, AbortSignal.abort(Error('stopped'))))).toThrow('stopped')
  workflow.dispose()
  expect(() => workflow.registerProvider(selected)).toThrow(/disposed/)
  expect(() => workflow.start('selected', request(scope))).toThrow(/disposed/)
  expect(selected.start).not.toHaveBeenCalled()
})
