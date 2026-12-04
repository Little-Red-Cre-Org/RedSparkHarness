import { afterEach, describe, expect, it, vi } from 'vitest'
import { createConnectionHandle } from '../src/client/native-core.ts'
import type { ConnectionGenerationSource } from '../src/client/connection.ts'

const connections = new Set<ReturnType<typeof createConnectionHandle>>()

afterEach(async () => {
  await Promise.all([...connections].map(connection => connection.dispose()))
  connections.clear()
})

describe('Connection generation facts', () => {
  it('publishes ready-frame Host facts and retracts them when the loop stops', async () => {
    const runtime = createConnectionHandle()
    connections.add(runtime)
    const connection = runtime.handle
    const source: ConnectionGenerationSource = (signal, ready) => {
      ready({ home: '/home/from-ready' })
      return new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => { resolve() }, { once: true })
      })
    }
    connection.registerGenerationSource(source)
    const seen: Array<string | undefined> = []
    const stopListening = connection.generation.subscribe(() => {
      seen.push(connection.generation.getSnapshot()?.host.home)
    })
    const loop = connection.start({}, {
      backoffBaseMs: 1,
      backoffFactor: 2,
      backoffMaxMs: 8,
      generationReadyTimeoutMs: 100,
    })

    await vi.waitFor(() => {
      expect(connection.generation.getSnapshot()).toEqual({
        id: 1,
        host: { home: '/home/from-ready' },
      })
    })
    loop.stop()
    expect(connection.generation.getSnapshot()).toBeUndefined()
    expect(seen).toEqual(['/home/from-ready', undefined])
    stopListening()
  })
})
