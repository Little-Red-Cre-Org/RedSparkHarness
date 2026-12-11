/** Ordered stderr delivery before normal or forced process exit. */
import type { Writable } from 'node:stream'

/** Extra time allowed to flush stderr after forced exit is selected. */
export const FORCED_FLUSH_MS = 250

/**
 * Queue the terminal line on the diagnostic stream, with a shared deadline on forced exit.
 * @param stderr - stream used for preceding diagnostics and the terminal record.
 * @param line - terminal JSON record with no trailing newline.
 * @param forced - bound the wait and skip the record if earlier diagnostics cannot drain.
 * @returns settlement when the write completes, fails, or reaches the forced-exit deadline.
 */
export async function writeTerminalStderr(stderr: Writable, line: string, forced: boolean): Promise<void> {
  const state: { expired: boolean; writePending: boolean; timer?: ReturnType<typeof setTimeout> } = {
    expired: false, writePending: false,
  }
  let settleStreamError: (() => void) | undefined
  const onStreamError = (): void => { settleStreamError?.() }
  const write = (text: string): Promise<boolean> => new Promise((resolve) => {
    if (stderr.destroyed) { resolve(false); return }
    state.writePending = true
    const settle = (ok: boolean): void => {
      state.writePending = false
      settleStreamError = undefined
      resolve(ok)
    }
    settleStreamError = () => { settle(false) }
    try {
      stderr.write(text, (error) => {
        if (error == null) settle(true)
        // A failed callback is followed by the stream error event.
      })
    } catch (_writeFailure) {
      settle(false)
    }
  })
  const emit = async (): Promise<void> => {
    // Queue a zero-byte fence before risking a partial record behind blocked diagnostics.
    if (forced && stderr.writableLength > 0 && !await write('')) return
    if (!state.expired) await write(line + '\n')
  }
  stderr.on('error', onStreamError)
  try {
    if (!forced) {
      await emit()
      return
    }
    await Promise.race([emit(), new Promise<void>((resolve) => {
      state.timer = setTimeout(() => {
        state.expired = true
        resolve()
      }, FORCED_FLUSH_MS)
    })])
  } finally {
    if (state.timer !== undefined) clearTimeout(state.timer)
    if (state.expired && state.writePending && !stderr.closed) {
      stderr.once('close', () => { stderr.off('error', onStreamError) })
    } else {
      stderr.off('error', onStreamError)
    }
  }
}
