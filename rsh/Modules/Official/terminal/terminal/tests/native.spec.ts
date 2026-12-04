/** Native terminal ownership and unpublished allocation cleanup. */
import { expect, it } from 'vitest'
import { NativeAgentId, NativeAgentRegistry, type NativeAgent } from '@redspark/rsh-native-agent'
import { NativeScope } from '@redspark/rsh-native-runtime'
import type { Session } from '@redspark/rsh-session/native'
import { NativeTerminalRegistry, type NativeTerminalSession } from '../src/native.ts'

it('fences sessions to one Agent and awaits close during Agent release', async () => {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const terminals = new NativeTerminalRegistry(agents)
  const first: NativeAgent = { id: NativeAgentId('first'), scope: new NativeScope(scope) }
  const second: NativeAgent = { id: NativeAgentId('second'), scope: new NativeScope(scope) }
  const releaseFirst = agents.register(first)
  const releaseSecond = agents.register(second)
  const closed = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  let closeCalls = 0
  const session: NativeTerminalSession = {
    pid: 123, status: () => 'running', close: async () => { closeCalls++; closed.resolve(undefined); await finish.promise },
  }
  const remove = terminals.registerBackend({ type: 'shell', spawn: async () => session })
  try {
    const opened = await terminals.open(first, {} as Session, 'shell')
    expect(terminals.list(first)).toEqual([opened])
    expect(terminals.list(second)).toEqual([])
    await expect(terminals.close(second, opened.sessionId)).rejects.toThrow('belongs to another Agent')
    const releasing = releaseFirst()
    await closed.promise
    expect(closeCalls).toBe(1)
    expect(terminals.list(second)).toEqual([])
    finish.resolve(undefined)
    await releasing
    expect(closeCalls).toBe(1)
  } finally {
    finish.resolve(undefined)
    await remove()
    await releaseFirst()
    await releaseSecond()
    await terminals.dispose()
    await agents.dispose()
  }
})

it('cancels an unpublished allocation and closes a late result before owner release completes', async () => {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const terminals = new NativeTerminalRegistry(agents)
  const owner: NativeAgent = { id: NativeAgentId('owner'), scope }
  const release = agents.register(owner)
  const entered = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const cancelled = Promise.withResolvers<undefined>()
  let closes = 0
  const remove = terminals.registerBackend({ type: 'shell', async spawn(spec) {
    spec.signal.addEventListener('abort', () => { cancelled.resolve(undefined) }, { once: true })
    entered.resolve(undefined)
    await finish.promise
    return { pid: 456, status: () => 'running', close: async () => { closes++ } }
  } })
  try {
    const opening = terminals.open(owner, {} as Session, 'shell')
    await entered.promise
    const releasing = release()
    await cancelled.promise
    finish.resolve(undefined)
    await expect(opening).rejects.toThrow('terminal: Agent disposed')
    await releasing
    expect(closes).toBe(1)
  } finally {
    finish.resolve(undefined)
    await remove()
    await release()
    await terminals.dispose()
    await agents.dispose()
  }
})

it('keeps a pending name reserved until rollback closes an unpublished terminal', async () => {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const terminals = new NativeTerminalRegistry(agents)
  const owner = { id: NativeAgentId('rollback-owner'), scope }
  const release = agents.register(owner)
  const cleanupStarted = Promise.withResolvers<undefined>()
  const finishCleanup = Promise.withResolvers<undefined>()
  const firstFailure = new Error('status observation failed')
  let spawns = 0
  const remove = terminals.registerBackend({
    type: 'shell',
    async spawn() {
      spawns++
      if (spawns === 1) return {
        pid: 8, status: () => { throw firstFailure },
        async close() { cleanupStarted.resolve(undefined); await finishCleanup.promise },
      }
      return { pid: 9, status: () => 'running', close: () => Promise.resolve() }
    },
  })
  const open = () => terminals.open(owner, {} as Session, 'shell', undefined, undefined, 'main')
  const failed = open()
  try {
    await cleanupStarted.promise
    expect(terminals.list(owner)).toEqual([])
    await expect(open()).rejects.toThrow('duplicate name')
    finishCleanup.resolve(undefined)
    await expect(failed).rejects.toBe(firstFailure)

    const next = await open()
    expect(terminals.list(owner)).toEqual([next])
    expect(next).toMatchObject({ sessionId: 'pty-2', name: 'main', pid: 9 })
  } finally {
    finishCleanup.resolve(undefined)
    await Promise.allSettled([failed])
    await remove()
    await release()
    await terminals.dispose()
    await agents.dispose()
  }
})

it('preserves caller cancellation when the backend rejects an unpublished allocation', async () => {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const terminals = new NativeTerminalRegistry(agents)
  const owner = { id: NativeAgentId('cancel-owner'), scope }
  const release = agents.register(owner)
  const entered = Promise.withResolvers<undefined>()
  const caller = new AbortController()
  const reason = new Error('open cancelled')
  const remove = terminals.registerBackend({
    type: 'abortable',
    spawn({ signal }) {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('provider interrupted')) }, { once: true })
        entered.resolve(undefined)
      })
    },
  })
  try {
    const opened = terminals.open(owner, {} as Session, 'abortable', undefined, caller.signal)
    await entered.promise
    caller.abort(reason)
    await expect(opened).rejects.toBe(reason)
    expect(terminals.list(owner)).toEqual([])
  } finally {
    caller.abort(reason)
    await remove()
    await release()
    await terminals.dispose()
    await agents.dispose()
  }
})
