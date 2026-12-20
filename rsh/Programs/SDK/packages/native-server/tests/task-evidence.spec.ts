import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createToolResultMessage } from '@redspark/rsh-llm/native'
import { NativeScope, type NativeContext } from '@redspark/rsh-native-runtime'
import type { NativeHeadlessApplication } from '@redspark/rsh-native-headless/native'
import type { SessionEvent } from '@redspark/rsh-session/native'
import type { ExportAfterTaskInput, TurnEvidenceBinding } from '@redspark/rsh-task-evidence'
import { NativeSdkApplication } from '../src/native.ts'

async function runSdkTurnWithTaskEvidence(options: {
  readonly taskEvidenceMode: 'enabled' | 'disabled' | 'returns-undefined' | 'throws-on-begin' | 'throws-on-export' | 'throws-on-optional'
  readonly abortTurn?: boolean
  readonly omitWorkspaceCwd?: boolean
  readonly toolError?: boolean
}) {
  const sessionId = 'sdk-te-session'
  const exported: ExportAfterTaskInput[] = []
  const listeners = new Set<(event: SessionEvent) => void>()
  const owner = {
    agent: { id: sessionId },
    invocation: 'root',
    session: { id: sessionId, header: {} },
    onEvent(observer: (event: SessionEvent) => void): () => void {
      listeners.add(observer)
      return () => { listeners.delete(observer) }
    },
  }
  const activeSessions = {
    onAttached: () => async () => {},
    onDetached: () => async () => {},
  }
  const context = {
    scope: new NativeScope(),
    signal: new AbortController().signal,
    require(name: string): unknown {
      if (name === 'activeSessions') return activeSessions
      if (name === 'attachments') {
        return { admitPromptContent: async (parts: readonly { type: 'text'; text: string }[]) => parts }
      }
      if (name === 'sessionPersistence') return { stat: async () => undefined }
      throw new Error(`unexpected service ${name}`)
    },
    optional(name: string): unknown {
      if (name !== 'taskEvidence') return undefined
      if (options.taskEvidenceMode === 'throws-on-optional') {
        throw new Error('did not declare optional taskEvidence')
      }
      return {
        enabled: options.taskEvidenceMode !== 'disabled',
        beginTurnExecution(workspaceRoot: string): TurnEvidenceBinding | undefined {
          if (options.taskEvidenceMode === 'disabled' || options.taskEvidenceMode === 'returns-undefined') return undefined
          if (options.taskEvidenceMode === 'throws-on-begin') {
            throw new Error('begin binding failed')
          }
          return {
            executionId: 'tex_0123456789abcdef',
            workspaceRoot,
            canonicalWorkspace: workspaceRoot,
            gitRoot: workspaceRoot,
            startRepoSnapshot: '581feaa62c4f55bab1ec9da7fac3b0d46821d0df',
            startRepoClean: true,
            startWorktreeDigest: undefined,
            startGrantId: undefined,
            startWorkspaceScope: undefined,
            startGrantDigest: undefined,
            startAssertionName: undefined,
            startAssertionVersion: undefined,
            boundAtUtc: '2026-12-16T12:00:00Z',
          }
        },
        async exportAfterTask(input: ExportAfterTaskInput) {
          if (options.taskEvidenceMode === 'throws-on-export') {
            throw new Error('export failed')
          }
          exported.push(input)
          return { status: 'unauthorized', reason: 'missing-grant-store' } as const
        },
      }
    },
  } as unknown as NativeContext

  let releasePending!: () => void
  const pendingGate = new Promise<void>((resolve) => { releasePending = resolve })
  const executor = {
    rootExecution: { capture: () => ({ id: 'root' }) },
    interactionOwner: () => undefined,
    executeRootTurn: async (request: Parameters<NativeHeadlessApplication['executeRootTurn']>[0], signal: AbortSignal) => {
      const message = await request.prepareMessage?.({ provider: 'fixture', model: 'fixture' },
        owner as unknown as Parameters<NonNullable<typeof request.prepareMessage>>[1], signal)
      if (message === undefined || 'message' in message) throw new Error('expected inline message')
      request.onEvent?.({
        type: 'agent/inbox/spliced', seq: 1, time: 1,
        data: { target: 'next-turn', start: 0, inserted: [message] },
      } as unknown as SessionEvent)
      request.onEvent?.({
        type: 'tool/result', seq: 2, time: 2,
        data: {
          turn: 1, step: 1,
          message: createToolResultMessage({
            callId: 'call_1' as Parameters<typeof createToolResultMessage>[0]['callId'],
            isError: options.toolError === true,
            content: [],
          }),
        },
      } as unknown as SessionEvent)
      if (options.abortTurn) {
        await pendingGate
        request.onEvent?.({
          type: 'turn/end', seq: 3, time: 3,
          data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
        } as unknown as SessionEvent)
        throw new Error('aborted')
      }
      request.onEvent?.({
        type: 'turn/end', seq: 3, time: 3,
        data: { turn: 1, reason: { kind: 'completed' } },
      } as unknown as SessionEvent)
      return { exitCode: 0 }
    },
    dispose: async () => {},
  } as unknown as NativeHeadlessApplication

  const input = new PassThrough()
  const output = new PassThrough()
  const application = new NativeSdkApplication(context, { systemPrompt: 'fixture', maxSteps: 1 }, input, output)
  Object.defineProperty(application, 'executor', { value: executor, writable: true })
  if (!options.omitWorkspaceCwd) {
    Object.defineProperty(application, 'rootWorkspaceCwd', { value: '/tmp/sdk-te-ws', writable: true })
  }

  const replies = new Map<string, ReturnType<typeof Promise.withResolvers<Record<string, unknown>>>>()
  const idle = Promise.withResolvers<undefined>()
  let buffer = ''
  output.on('data', (chunk: Buffer | string) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    for (;;) {
      const idx = buffer.indexOf('\n')
      if (idx < 0) break
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line) as { id?: string; method?: string; params?: { sessionId?: string; status?: string } }
      if (msg.id !== undefined) replies.get(msg.id)?.resolve(msg)
      if (msg.method === 'session.status' && msg.params?.sessionId === sessionId && msg.params.status === 'idle') {
        idle.resolve(undefined)
      }
    }
  })

  const rpc = (id: string, method: string, params: Record<string, unknown>) => {
    const res = Promise.withResolvers<Record<string, unknown>>()
    replies.set(id, res)
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    return res.promise
  }

  const done = application.run([], new AbortController().signal)
  try {
    const prompt = await rpc('1', 'session/prompt', {
      sessionId, contentBlocks: [{ type: 'text', text: 'hello' }],
    })
    expect(prompt.result).toMatchObject({ messageId: expect.any(String) as unknown })
    if (options.abortTurn) {
      const cancelPromise = rpc('2', 'session/cancel', { sessionId })
      releasePending()
      expect((await cancelPromise).result).toEqual({ cancelled: true })
    }
    await idle.promise
    await rpc('3', 'shutdown', {})
    input.end()
    expect(await done).toBe(0)
    return exported
  } finally {
    input.end()
    await done
    input.destroy()
    output.destroy()
  }
}

describe('native-sdk-server post-task TaskEvidence export', () => {
  it('tracks completed, tool-failure, and cancelled execution results while isolating disabled, missing, and failing providers', async () => {
    const binding = {
      executionId: 'tex_0123456789abcdef',
      workspaceRoot: '/tmp/sdk-te-ws',
      canonicalWorkspace: '/tmp/sdk-te-ws',
      gitRoot: '/tmp/sdk-te-ws',
      startRepoSnapshot: '581feaa62c4f55bab1ec9da7fac3b0d46821d0df',
      startRepoClean: true,
      startWorktreeDigest: undefined,
      startGrantId: undefined,
      startWorkspaceScope: undefined,
      startGrantDigest: undefined,
      startAssertionName: undefined,
      startAssertionVersion: undefined,
      boundAtUtc: '2026-12-16T12:00:00Z',
    }
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'enabled' })).toEqual([
      { binding, workspaceRoot: '/tmp/sdk-te-ws', turnEndKind: 'completed', exitCode: 0, hadExecutionFailure: false },
    ])
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'enabled', toolError: true })).toEqual([
      { binding, workspaceRoot: '/tmp/sdk-te-ws', turnEndKind: 'completed', exitCode: 0, hadExecutionFailure: true },
    ])
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'enabled', abortTurn: true })).toEqual([
      { binding, workspaceRoot: '/tmp/sdk-te-ws', turnEndKind: 'aborted', exitCode: 130, hadExecutionFailure: true },
    ])
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'disabled' })).toEqual([])
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'returns-undefined' })).toEqual([])
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'throws-on-begin' })).toEqual([])
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'enabled', omitWorkspaceCwd: true })).toEqual([])
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'throws-on-export' })).toEqual([])
    expect(await runSdkTurnWithTaskEvidence({ taskEvidenceMode: 'throws-on-optional' })).toEqual([])
  })
})
