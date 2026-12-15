import { once } from 'node:events'
import { connect } from 'node:net'
import { expect, it } from 'vitest'
import { startNativeResponsesServer } from '../src/responses-server.ts'

it('awaits listener cleanup when startup is cancelled during listen', async () => {
  const controller = new AbortController()
  const reason = new Error('startup cancelled')
  const starting = startNativeResponsesServer(async () => new Response(), 'fixture-token', controller.signal)

  controller.abort(reason)

  try {
    const server = await starting
    await server.close()
    throw new Error('cancelled listener unexpectedly started')
  } catch (error: unknown) {
    expect(error).toBe(reason)
  }
})

it('closes owned sockets that have not sent an HTTP request', async () => {
  const server = await startNativeResponsesServer(async () => new Response(), 'fixture-token', new AbortController().signal)
  const port = new URL(server.baseUrl).port
  const socket = connect({ host: '127.0.0.1', port: Number(port) })
  // A recording listener keeps the reset from becoming an unhandled exception.
  // events.once(socket, 'close') also listens for error and rejects, so the
  // destroyed assertion would never run when the reset arrives first.
  let peerReset: NodeJS.ErrnoException | undefined
  socket.on('error', (error: NodeJS.ErrnoException) => { peerReset = error })

  try {
    await once(socket, 'connect')
    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => { resolve() })
    })
    await server.close()
    await closed
    expect(socket.destroyed).toBe(true)
    if (peerReset !== undefined) expect(['ECONNRESET', 'EPIPE', 'ECONNABORTED']).toContain(peerReset.code)
  } finally {
    socket.destroy()
    await server.close()
  }
})
