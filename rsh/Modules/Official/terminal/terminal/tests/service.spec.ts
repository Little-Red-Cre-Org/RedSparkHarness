import { afterEach, expect, it, vi } from 'vitest'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeScope } from '@redspark/rsh-native-runtime'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { NativeTerminalId, NativeTerminalRegistry, type NativeTerminalSession } from '../src/native.ts'
import { TerminalBackendCleanupError, type TerminalBackendSession, type TerminalSendResult } from '../src/protocol.ts'

const registries: { terminals: NativeTerminalRegistry; agents: NativeAgentRegistry }[] = []
afterEach(async () => {
  for (const { terminals, agents } of registries.splice(0)) {
    try { await terminals.dispose() } finally { await agents.dispose() }
  }
})

function harness() {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const terminals = new NativeTerminalRegistry(agents)
  registries.push({ terminals, agents })
  let sequence = 0
  function owner() {
    const id = SessionId(`owner-${++sequence}`)
    const agent = { id: NativeAgentId(id), scope: new NativeScope(scope) }
    const release = agents.register(agent)
    const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false })
    return { agent, session, release }
  }
  return { agents, terminals, owner }
}

function stub(close = vi.fn((): Promise<void> => Promise.resolve())) {
  const pending = Promise.withResolvers<TerminalSendResult>()
  const interaction: TerminalBackendSession = {
    motd: 'ready',
    startSend: () => ({ done: pending.promise, cancel: () => false, readOutput: () => ({ delta: '', truncated: false }) }),
    read: request => ({ text: String(request.offset ?? 0), totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: false }),
    status: () => ({ kind: 'exited', exitCode: 3, signal: null }),
    signal: () => Promise.resolve({ delivered: true, targetPgid: 12 }),
    close,
  }
  const terminal: NativeTerminalSession = { pid: 0, status: () => 'running', interaction, close }
  return { terminal, pending, close }
}

it('retires exact backend registrations and rejects duplicate or foreign lookups', async () => {
  const { terminals, owner } = harness()
  const { agent, session } = owner()
  const second = owner()
  const backend = { type: 'shell', spawn: () => Promise.resolve(stub().terminal) }
  const unregister = terminals.registerBackend(backend)
  expect(() => terminals.registerBackend(backend)).toThrow(expect.objectContaining({ code: 'DUPLICATE_BACKEND' }))
  const opened = await terminals.open(agent, session, 'shell', undefined, undefined, 'main')
  expect(opened).toMatchObject({ sessionId: NativeTerminalId('pty-1'), pid: 0, name: 'main' })
  expect(terminals.status(agent, opened.sessionId)).toEqual({ kind: 'exited', exitCode: 3, signal: null })
  expect(() => terminals.status(second.agent, opened.sessionId)).toThrow(expect.objectContaining({ code: 'FOREIGN_SESSION' }))
  await expect(terminals.open(agent, session, 'shell', undefined, undefined, 'main')).rejects.toMatchObject({ code: 'DUPLICATE_NAME' })
  await unregister()
  expect(terminals.status(agent, opened.sessionId)).toBeUndefined()
  await expect(terminals.open(agent, session, 'shell')).rejects.toMatchObject({ code: 'NO_BACKEND' })
  const unregisterReplacement = terminals.registerBackend(backend)
  try {
    await unregister()
    await expect(terminals.open(agent, session, 'shell')).resolves.toMatchObject({ sessionId: 'pty-2' })
  } finally {
    await unregisterReplacement()
  }
})

it('refuses overlapping sends and releases the slot after a rejected operation', async () => {
  const { terminals, owner } = harness()
  const { agent, session } = owner()
  const backend = stub()
  terminals.registerBackend({ type: 'shell', spawn: () => Promise.resolve(backend.terminal) })
  const opened = await terminals.open(agent, session, 'shell')
  const request = { text: 'first', submit: true }
  const operation = terminals.startSend(agent, opened.sessionId, request)
  expect(() => terminals.startSend(agent, opened.sessionId, request)).toThrow(expect.objectContaining({ code: 'SEND_ACTIVE' }))
  const reason = new Error('provider send failed')
  backend.pending.reject(reason)
  await expect(operation.done).rejects.toBe(reason)
  await expect(terminals.startSend(agent, opened.sessionId, request).done).rejects.toBe(reason)
})

it('preserves failed close for a retry and waits for that retry before releasing the name', async () => {
  const { terminals, owner } = harness()
  const { agent, session } = owner()
  const finished = Promise.withResolvers<undefined>()
  const denied = new Error('backend cleanup rejected')
  const close = vi.fn(() => finished.promise).mockRejectedValueOnce(denied)
  terminals.registerBackend({ type: 'shell', spawn: () => Promise.resolve(stub(close).terminal) })
  const open = () => terminals.open(agent, session, 'shell', undefined, undefined, 'main')
  const opened = await open()
  await expect(terminals.close(agent, opened.sessionId)).rejects.toBe(denied)
  const first = terminals.close(agent, opened.sessionId)
  try {
    await expect(open()).rejects.toMatchObject({ code: 'DUPLICATE_NAME' })
    expect(() => terminals.read(agent, opened.sessionId, {})).toThrow('is closing')
    const joined = terminals.close(agent, opened.sessionId)
    finished.resolve(undefined)
    await expect(first).resolves.toBe(true)
    await expect(joined).resolves.toBe(false)
    expect(close).toHaveBeenCalledTimes(2)
    await expect(open()).resolves.toMatchObject({ sessionId: 'pty-2' })
  } finally {
    finished.resolve(undefined)
    await Promise.allSettled([first])
  }
})

it('preserves caller cancellation and reports provider rollback failure at owner teardown', async () => {
  const { terminals, owner } = harness()
  const { agent, session, release } = owner()
  const cleanup = new Error('backend could not confirm cleanup')
  const started = Promise.withResolvers<undefined>()
  const controller = new AbortController()
  terminals.registerBackend({ type: 'shell', spawn: ({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { reject(new TerminalBackendCleanupError(signal.reason, cleanup)) }, { once: true })
    started.resolve(undefined)
  }) })
  const opening = terminals.open(agent, session, 'shell', undefined, controller.signal)
  const reason = new Error('cancel opening')
  try {
    await started.promise
    controller.abort(reason)
    await expect(opening).rejects.toBe(reason)
    expect(terminals.list(agent)).toEqual([])
    await expect(release()).rejects.toMatchObject({ errors: [expect.objectContaining({ errors: [cleanup] })] })
  } finally {
    controller.abort(reason)
    await Promise.allSettled([opening])
  }
})
