import { expect, it, vi } from 'vitest'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeAgentId } from '@redspark/rsh-native-agent'
import { NativeScope } from '@redspark/rsh-native-runtime'
import type { NativeToolExecution } from '@redspark/rsh-native-tools'
import { Session, SessionId } from '@redspark/rsh-session/native'
import { NativeWorkflowRegistry, type NativeWorkflowProvider } from '@redspark/rsh-workflow/native'
import { WorkflowRunId, type WorkflowResult } from '@redspark/rsh-workflow/types'
import { runNativeForegroundWorkflow } from '../src/foreground.ts'

function fixture(start: NativeWorkflowProvider['start']) {
  const scope = new NativeScope()
  const session = Session.create(SessionId('parent'))
  const call: NativeToolExecution = {
    agent: { id: NativeAgentId(session.id), scope },
    session, callId: ToolCallId('workflow-call'), name: 'workflow', arguments: {},
    signal: new AbortController().signal,
    appendEvent: async (type, data, ...opts) => session.append(type, data, ...opts),
  }
  const workflow = new NativeWorkflowRegistry(scope)
  workflow.registerProvider({ name: 'test', start }, scope)
  const execute = (parent: NativeToolExecution = call) => runNativeForegroundWorkflow(workflow, 'test', {
    parent, meta: { name: 'test-workflow', description: 'Workflow record' }, script: 'return 42', signal: parent.signal,
  })
  return { call, execute, records: () => {
    // oxlint-disable-next-line typescript/no-deprecated -- Inspect the emitted lifecycle as persisted by the invocation.
    return session.snapshotEvents().map(event => event.type)
  } }
}

const member = { seq: 1, childId: SessionId('child'), label: 'member' }

it('publishes run start before synchronous member callbacks and run end after cleanup', async () => {
  const cleanup = Promise.withResolvers<undefined>()
  const completed: WorkflowResult = { value: 42, stopReason: 'completed', agentsStarted: 1 }
  const runId = WorkflowRunId('run')
  const { execute, records } = fixture(({ observer, meta }) => {
    void observer?.agentStart(member)
    void observer?.agentEnd({ ...member, outcome: 'completed' })
    return { id: runId, meta, result: Promise.resolve(completed), cancel() {}, dispose: () => cleanup.promise }
  })
  const result = execute()
  await vi.waitFor(() =>{  expect(records()).toEqual(['tool-workflow/run-start', 'tool-workflow/agent-start', 'tool-workflow/agent-end']) })
  cleanup.resolve(undefined)
  await expect(result).resolves.toEqual({ runId, result: completed })
  expect(records().at(-1)).toBe('tool-workflow/run-end')
})

it('runs nested calls without producing another durable run record', async () => {
  const runId = WorkflowRunId('nested')
  const { call, execute, records } = fixture(({ observer, meta }) => {
    expect(observer).toBeUndefined()
    return { id: runId, meta, result: Promise.resolve({ value: 42, stopReason: 'completed', agentsStarted: 0 }),
      cancel() {}, dispose: async () => {} }
  })
  await expect(execute({ ...call, parent: call })).resolves.toMatchObject({ runId })
  expect(records()).toEqual([])
})

it('cancels and awaits cleanup when durable recording rejects', async () => {
  const cleanup = Promise.withResolvers<undefined>()
  const terminal = Promise.withResolvers<WorkflowResult>()
  const failure = Object.create(null) as object
  const cancel = vi.fn(() =>{  terminal.resolve({ value: null, stopReason: 'cancelled', error: 'recording failed', agentsStarted: 1 }) })
  const dispose = vi.fn(() => cleanup.promise)
  const { call, execute, records } = fixture(({ observer, meta }) => {
    void observer?.agentStart(member)
    void observer?.agentEnd({ ...member, outcome: 'cancelled' })
    return { id: WorkflowRunId('failed'), meta, result: terminal.promise, cancel, dispose }
  })
  const result = execute({ ...call, appendEvent: async (type, data, ...opts) => {
    if (type === 'tool-workflow/agent-start') throw failure
    return call.appendEvent(type, data, ...opts)
  } })
  const rejected = expect(result).rejects.toBe(failure)
  await vi.waitFor(() =>{  expect(dispose).toHaveBeenCalledOnce() })
  expect(cancel).toHaveBeenCalledExactlyOnceWith('workflow durable recording failed')
  cleanup.resolve(undefined)
  await rejected
  expect(records()).toEqual(['tool-workflow/run-start'])
})

it('keeps the log empty when admission rejects after a synchronous callback', async () => {
  const { execute, records } = fixture(({ observer }) => {
    void observer?.agentStart(member)
    throw new Error('invalid workflow script')
  })
  await expect(execute()).rejects.toThrow('invalid workflow script')
  expect(records()).toEqual([])
})
