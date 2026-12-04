/** Shared foreground lifecycle and durable member recording for native workflow Consumers. */
import type { NativeWorkflowOperations, NativeWorkflowObserver, NativeWorkflowStartRequest } from '@redspark/rsh-workflow/native'
import type { WorkflowResult, WorkflowRunId } from '@redspark/rsh-workflow/types'
import type {} from './types.ts'

/** Worker settlement after Consumer-owned progress recording and disposal. */
export interface NativeForegroundWorkflowResult {
  readonly runId: WorkflowRunId
  readonly result: WorkflowResult
}

/** Execute an explicit script and persist its top-level member lifecycle.
 * @param workflow - selected Definition.
 * @param provider - selected execution Provider.
 * @param request - admitted invocation, script, cancellation and per-run policy.
 * @returns worker settlement after recording and cleanup; infrastructure failures reject.
 */
export async function runNativeForegroundWorkflow(workflow: NativeWorkflowOperations, provider: string,
  request: Omit<NativeWorkflowStartRequest, 'observer'>): Promise<NativeForegroundWorkflowResult> {
  const call = request.parent
  let records = Promise.resolve()
  const recording: { failure?: { error: unknown } } = {}
  const record = (operation: (runId: WorkflowRunId) => Promise<unknown>): void => {
    records = records.then(async () => { if (recording.failure === undefined) await operation(runId) }).catch((error: unknown) => {
      recording.failure = { error }
      run.cancel('workflow durable recording failed')
    })
  }
  const earlyRecords: Parameters<typeof record>[0][] = []
  let recordMember: typeof record = (operation) => { earlyRecords.push(operation) }
  const observer: NativeWorkflowObserver | undefined = call.parent === undefined ? {
    phase: () => {},
    log: () => {},
    agentStart: ({ seq, label, childId, phase }) => {
      recordMember(runId => call.appendEvent('tool-workflow/agent-start', {
        runId, seq, label, childId, ...phase === undefined ? {} : { phase },
      }))
    },
    agentEnd: ({ seq, outcome }) => {
      recordMember(runId => call.appendEvent('tool-workflow/agent-end', { runId, seq, outcome }))
    },
  } : undefined
  const run = workflow.start(provider, { ...request, ...observer === undefined ? {} : { observer } })
  const runId = run.id
  if (observer !== undefined) {
    record(() => call.appendEvent('tool-workflow/run-start', { runId, name: run.meta.name }))
    earlyRecords.forEach(record)
    earlyRecords.length = 0
    recordMember = record
  }
  const [result] = await Promise.allSettled([run.result])
  const [cleanup] = await Promise.allSettled([Promise.resolve().then(() => run.dispose())])
  await records
  if (result.status === 'rejected') throw result.reason
  if (cleanup.status === 'rejected') throw cleanup.reason
  if (recording.failure !== undefined) throw recording.failure.error
  if (call.parent === undefined) await call.appendEvent('tool-workflow/run-end', { runId, stopReason: result.value.stopReason })
  request.signal.throwIfAborted()
  return { runId, result: result.value }
}
