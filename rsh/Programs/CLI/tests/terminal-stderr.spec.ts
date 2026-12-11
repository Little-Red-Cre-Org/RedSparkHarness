/** Terminal stderr ordering and bounded exit under stream backpressure. */
import { Writable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { FORCED_FLUSH_MS, writeTerminalStderr } from '../src/terminal-stderr.ts'

afterEach(() => { vi.useRealTimers() })

it.each([false, true])('preserves diagnostic order with forced=%s', async (forced) => {
  const chunks: string[] = []
  const blocked = Promise.withResolvers<undefined>()
  const sink = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString())
      if (chunks.length === 1) void blocked.promise.then(() => { done() })
      else done()
    },
  })
  sink.write('ordinary diagnostic\n')
  const flushed = writeTerminalStderr(sink, '{"code":"HEADLESS_RUN_RESULT"}', forced)
  expect(chunks).toEqual(['ordinary diagnostic\n'])
  blocked.resolve(undefined)
  await flushed
  expect(chunks.join('')).toBe('ordinary diagnostic\n{"code":"HEADLESS_RUN_RESULT"}\n')
})

it('keeps the record out of a blocked queue past the forced-exit deadline', async () => {
  vi.useFakeTimers()
  const chunks: string[] = []
  const blocked = Promise.withResolvers<undefined>()
  const sink = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString())
      if (chunks.length === 1) void blocked.promise.then(() => { done() })
      else done()
    },
  })
  sink.write('pending diagnostic\n')
  const flushed = writeTerminalStderr(sink, '{"code":"HEADLESS_RUN_RESULT"}', true)
  await vi.advanceTimersByTimeAsync(FORCED_FLUSH_MS)
  await flushed
  blocked.resolve(undefined)
  await Promise.resolve()
  expect(chunks.join('')).toBe('pending diagnostic\n')
})

it('bounds a forced wait when the terminal write itself stalls', async () => {
  vi.useFakeTimers()
  const blocked = Promise.withResolvers<undefined>()
  const sink = new Writable({ write(_chunk, _encoding, done) { void blocked.promise.then(() => { done() }) } })
  const flushed = writeTerminalStderr(sink, '{"code":"HEADLESS_RUN_RESULT"}', true)
  await vi.advanceTimersByTimeAsync(FORCED_FLUSH_MS)
  await flushed
  blocked.resolve(undefined)
})
