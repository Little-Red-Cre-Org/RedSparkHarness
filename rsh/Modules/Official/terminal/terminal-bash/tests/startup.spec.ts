import { expect, it, vi } from 'vitest'
import { ENCODING_PREAMBLE } from '@redspark/rsh-pwsh-local/native'
import type { TerminalSendRequest, TerminalSendResult, TerminalWaitReason } from '@redspark/rsh-terminal/protocol'
import { childEnvironment, PWSH_PROMPT_SETUP, startupSession } from '../src/startup.ts'

function result(waitReason: TerminalWaitReason, viewport = ''): TerminalSendResult {
  return { waitReason, viewport, sessionStatus: { kind: 'running' }, truncated: false }
}

function bootstrap(replies: (request: TerminalSendRequest) => Promise<TerminalSendResult>) {
  const requests: TerminalSendRequest[] = []
  const cancel = vi.fn(() => true)
  return {
    requests,
    cancel,
    motd: '',
    initialize: vi.fn(() => Promise.resolve()),
    startSend(request: TerminalSendRequest) {
      requests.push(request)
      return { done: replies(request), cancel, readOutput: () => ({ delta: '', truncated: false }) }
    },
  }
}

it('passes cancellation to Bash startup and skips pre-aborted initialization', async () => {
  const ready = Promise.withResolvers<undefined>()
  const terminal = bootstrap(() => Promise.reject(new Error('unexpected PowerShell send')))
  terminal.initialize.mockReturnValue(ready.promise)
  const controller = new AbortController()
  const reason = new Error('cancelled before readiness')
  const pending = startupSession(terminal, 'bash', 100, controller.signal)
  try {
    expect(terminal.initialize).toHaveBeenCalledExactlyOnceWith(controller.signal)
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
    await expect(startupSession(terminal, 'bash', 100, controller.signal)).rejects.toBe(reason)
    expect(terminal.initialize).toHaveBeenCalledTimes(1)
  } finally {
    ready.resolve(undefined)
    await Promise.allSettled([pending])
  }
})

it('uses the PowerShell encoding preamble and waits for real prompt readiness after a setup echo', async () => {
  const controller = new AbortController()
  const replies = [result('inferred_idle', PWSH_PROMPT_SETUP), result('stdin_read', 'dsh> ')]
  const terminal = bootstrap(() => {
    const next = replies.shift()
    if (next === undefined) throw new Error('unexpected PowerShell send')
    return Promise.resolve(next)
  })
  await startupSession(terminal, 'pwsh', 1000, controller.signal)
  expect(terminal.requests).toEqual([
    { text: ENCODING_PREAMBLE + PWSH_PROMPT_SETUP, submit: true, signal: controller.signal },
    { text: '', submit: false, signal: controller.signal },
  ])
  expect(terminal.motd).toBe('dsh> ')
  expect(terminal.initialize).not.toHaveBeenCalled()
})

it.each([
  { wait: 'session_exit', diagnostic: 'PTY shell exited during startup' },
  { wait: 'timeout', diagnostic: 'did not reach readiness before startup timeout' },
] as const)('rejects PowerShell startup when the provider reports $wait', async ({ wait, diagnostic }) => {
  const terminal = bootstrap(() => Promise.resolve(result(wait)))
  await expect(startupSession(terminal, 'pwsh', 1000)).rejects.toThrow(diagnostic)
})

it('bounds all PowerShell readiness attempts with the same deadline', async () => {
  vi.useFakeTimers()
  const retry = Promise.withResolvers<TerminalSendResult>()
  let sends = 0
  const terminal = bootstrap(() => ++sends === 1 ? Promise.resolve(result('inferred_idle', 'setup echo')) : retry.promise)
  const starting = startupSession(terminal, 'pwsh', 100)
  const outcome = starting.catch((error: unknown) => error)
  try {
    await vi.advanceTimersByTimeAsync(99)
    expect(terminal.requests).toHaveLength(2)
    expect(terminal.cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await outcome).toMatchObject({ message: 'PTY shell did not reach readiness before startup timeout' })
    expect(terminal.cancel).toHaveBeenCalledTimes(1)
  } finally {
    retry.resolve(result('stdin_read', 'dsh> '))
    await outcome
    vi.useRealTimers()
  }
})

it('sets owner-specific environment overrides and keeps the Bash prompt out of PowerShell', () => {
  const ids = { sessionId: 'session-1', terminalId: 'pty-1' }
  const pwsh = childEnvironment(ids, 'pwsh')
  expect(pwsh).toMatchObject({
    TERM: 'dumb', NO_COLOR: '1', RSH_SHELL: '1', RSH_SESSION_ID: 'session-1', RSH_PTY_SESSION_ID: 'pty-1',
  })
  expect(pwsh).not.toHaveProperty('PS1')
  expect(pwsh).not.toHaveProperty('PROMPT_COMMAND')
  expect(childEnvironment(ids, 'bash')).toMatchObject({
    PS1: 'dsh> ', PROMPT_COMMAND: expect.stringContaining('133;D;') as unknown, RSH_SESSION_ID: 'session-1',
  })
})
