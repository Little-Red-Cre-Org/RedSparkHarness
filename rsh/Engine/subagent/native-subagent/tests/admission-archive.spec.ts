/** Archive waits for a continuable admission that has persisted its header but not its handle. */
import { expect, it } from 'vitest'
import type { NativeAgent } from '@redspark/rsh-native-agent'
import type { NativeContext } from '@redspark/rsh-native-runtime'
import type { NativeSessionContinuation, NativeSessionContinuations } from '@redspark/rsh-native-session-execution'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { MessageId } from '@redspark/rsh-llm/native'
import { NativeSubagentContinuations } from '../src/continuation.ts'
import type { NativeSubagentRequest } from '../src/index.ts'

it('disposes a child archived after header persistence and before handle publication', async () => {
  const parentId = SessionId('archive-race-parent')
  const childId = SessionId('archive-race-child')
  const session = Session.create(parentId, undefined, {
    version: SESSION_FORMAT_VERSION, id: parentId, createdAt: 0, cwd: '/workspace', isSeeded: false,
  })
  const agent = { scope: { contains: () => true } } as unknown as NativeAgent
  const signal = new AbortController().signal
  const persisted = Promise.withResolvers<undefined>()
  const releaseOpen = Promise.withResolvers<undefined>()
  const order: string[] = []
  let disposed = false
  const handle = {
    id: childId,
    agent,
    done: new Promise<void>(() => {}),
    enqueue: async () => {
      order.push('enqueue')
      return MessageId('accepted')
    },
    dispose: async () => {
      order.push('dispose')
      disposed = true
    },
    isClosing: false,
  } as unknown as NativeSessionContinuation
  const operations = {
    open: async () => {
      order.push('persisted')
      persisted.resolve(undefined)
      await releaseOpen.promise
      order.push('opened')
      return handle
    },
    maintenance: async (_id: SessionId, run: (
      owner: { append: () => void; flush: () => Promise<void> }, admitted: AbortSignal,
    ) => Promise<void>) => {
      order.push('descriptor')
      await run({ append() {}, async flush() {} }, signal)
    },
  } as unknown as NativeSessionContinuations
  const context = {
    signal,
    scope: { contains: () => true },
    optional: () => undefined,
    require: () => ({
      delegationAuthority: () => ({ toolNames: [], programToolNames: [], builtinToolNames: [], approvalRequired: false }),
      configuration: () => ({}),
      continuations: () => operations,
    }),
  } as unknown as NativeContext
  const provider = new NativeSubagentContinuations(context, 'spawn', () => {}, () => {})
  const request: NativeSubagentRequest = {
    id: childId, agent, session, label: 'child', prompt: [{ type: 'text', text: 'inspect' }], maxDepth: 1,
    routeOverrides: {},
    config: { cwd: '/workspace', provider: 'model', model: 'test', systemPrompt: '', maxSteps: 1, builtinTools: false },
  }
  const starting = provider.start(request, signal)
  await persisted.promise
  const closing = provider.close(childId)
  let closed = false
  void closing.then(() => { closed = true })
  await Promise.resolve()
  expect(closed).toBe(false)
  expect(disposed).toBe(false)
  releaseOpen.resolve(undefined)
  await expect(starting).resolves.toMatchObject({ id: childId })
  await closing
  expect(order).toEqual(['persisted', 'opened', 'descriptor', 'enqueue', 'dispose'])
})
