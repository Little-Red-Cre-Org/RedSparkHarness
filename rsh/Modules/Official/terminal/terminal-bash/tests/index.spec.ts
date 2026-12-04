import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { NativeAgentId, plugin as agents } from '@redspark/rsh-native-agent'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { plugin as terminals } from '@redspark/rsh-terminal/native'
import { TerminalBackendCleanupError } from '@redspark/rsh-terminal/protocol'
import { plugin as sandboxPolicy } from '@redspark/rsh-native-sandbox-policy/native'
import type { SubprocessOperations, SubprocessTerminalHandle } from '@redspark/rsh-subprocess/native'
import { plugin, resolveNativeConfig } from '../src/native.ts'

function fixture(
  spawnTerminal: SubprocessOperations['spawnTerminal'],
  mode: 'danger-full-access' | 'workspace-write' = 'danger-full-access',
) {
  const scope = new NativeScope()
  const agent = { id: NativeAgentId('test-terminal-agent'), scope }
  const id = SessionId(agent.id)
  const root = tmpdir()
  const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd: root, isSeeded: false })
  const subprocess: NativePlugin = {
    apiVersion: 1, name: 'test-terminal-subprocess', targets: ['host'], requires: [], provides: ['subprocess'],
    resolve: () => (context) => {
      context.provide('subprocess', {
        resolveExecutable: executable => Promise.resolve(executable),
        spawn() { throw new Error('PTY should use the terminal subprocess primitive') },
        spawnTerminal,
      })
    },
  }
  let registry: NativeServices['terminals'] | undefined
  const observer: NativePlugin = {
    apiVersion: 1, name: 'test-terminal-admission', targets: ['host'], requires: ['agents', 'terminals'], provides: [],
    resolve: () => (context) => {
      context.effect(context.require('agents').register(agent))
      registry = context.require('terminals')
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: sandboxPolicy, scope, config: { mode, workspaceRoot: root } },
    { plugin: agents, scope, config: undefined },
    { plugin: terminals, scope, config: undefined },
    { plugin: subprocess, scope, config: undefined },
    { plugin: observer, scope, config: undefined },
    { plugin, scope, config: { type: 'shell', shellDialect: 'bash', timeoutMs: 4000, pollIntervalMs: 10 } },
  ], 'host'))
  function open(signal?: AbortSignal) {
    if (registry === undefined) throw new Error('Native terminal registry missing')
    return registry.open(agent, session, 'shell', undefined, signal)
  }
  return { host, root, session, open }
}

function handle(done: SubprocessTerminalHandle['done'], cleanupError?: Error) {
  const output = new PassThrough()
  const terminate = vi.fn(async () => {
    output.end()
    if (cleanupError !== undefined) throw cleanupError
  })
  const terminal: SubprocessTerminalHandle = {
    pid: 123, output, terminate,
    done: done.then((outcome) => { output.end(); return outcome }),
    write: () => Promise.resolve(),
    inspectForeground: () => Promise.resolve({ processGroupId: 123, inputWaiting: false }),
    signalForeground: () => Promise.resolve(123),
  }
  return { terminal, terminate }
}

it('validates Native configuration before registering a backend', () => {
  expect(() => resolveNativeConfig(undefined)).toThrow('configuration must be an object')
  expect(() => resolveNativeConfig({ type: '  ' })).toThrow('type must be nonempty')
  expect(() => resolveNativeConfig({ type: 'shell', unsupported: 1 })).toThrow('unsupported configuration field')
  expect(resolveNativeConfig({ type: 'shell', graceMs: 20 })).toMatchObject({ backendType: 'shell', disposeGraceMs: 20 })
})

it('refuses confined startup without a sandbox before invoking the subprocess', async () => {
  const allocate = vi.fn(() => Promise.reject(new Error('unexpected PTY allocation')))
  const { host } = fixture(allocate, 'workspace-write')
  await expect(host.start()).rejects.toThrow('confined PTY requires a sandbox Provider')
  expect(allocate).not.toHaveBeenCalled()
  await expect(host.stop()).rejects.toThrow('confined PTY requires a sandbox Provider')
})

it('closes a startup failure and releases its session policy guard', async () => {
  const { terminal, terminate } = handle(Promise.resolve({ exitCode: 1, signal: null }))
  const { host, root, session, open } = fixture(vi.fn(() => Promise.resolve(terminal)))
  try {
    await host.start()
    const reason = new Error('PTY allocation already cancelled')
    const cancel = new AbortController()
    cancel.abort(reason)
    await expect(open(cancel.signal)).rejects.toBe(reason)
    expect(terminate).not.toHaveBeenCalled()
    await expect(open()).rejects.toThrow(/shell exited/)
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(session.header.cwd).toBe(root)
    expect(session.append('sandbox/mode', { mode: 'read-only' }).data.mode).toBe('read-only')
  } finally {
    await host.stop()
  }
})

it('keeps cleanup failure attached to a failed startup and fences policy changes', async () => {
  const cleanup = new Error('simulated PTY termination failure')
  const { terminal, terminate } = handle(Promise.resolve({ exitCode: 1, signal: null }), cleanup)
  const { host, session, open } = fixture(() => Promise.resolve(terminal))
  try {
    await host.start()
    const failure: unknown = await open().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(TerminalBackendCleanupError)
    if (!(failure instanceof TerminalBackendCleanupError)) throw new Error('expected a backend cleanup error')
    expect(failure.spawnError).toMatchObject({ message: expect.stringMatching(/shell exited/) as unknown })
    expect(failure.cleanupError).toMatchObject({ cause: cleanup })
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(() => session.append('sandbox/mode', { mode: 'read-only' })).toThrow('while persistent terminals are open or being created')
  } finally {
    await expect(host.stop()).rejects.toThrow(/cleanup|disposal/)
  }
})
