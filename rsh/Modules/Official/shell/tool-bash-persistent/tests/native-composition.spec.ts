import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { NativeAgentId, plugin as agents } from '@redspark/rsh-native-agent'
import { plugin as tools } from '@redspark/rsh-native-tools/native'
import { plugin as terminals } from '@redspark/rsh-terminal/native'
import { plugin as backend } from '@redspark/rsh-terminal-bash/native'
import { plugin as subprocess } from '@redspark/rsh-subprocess-local/native'
import { plugin as policy } from '@redspark/rsh-native-sandbox-policy/native'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { plugin } from '../src/native.ts'


function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

it.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('preserves cwd and environment across persistent bash calls', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rsh-persistent-bash-')))
  const scope = new NativeScope()
  const owner = { id: NativeAgentId('persistent-bash-owner'), scope }
  const id = SessionId(owner.id)
  const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd: root, isSeeded: false })
  let toolRegistry: NativeServices['tools'] | undefined
  const caller: NativePlugin = {
    apiVersion: 1, name: 'persistent-bash-test-caller', targets: ['host'], requires: ['agents', 'tools'], provides: [],
    resolve: () => (context) => {
      context.effect(context.require('agents').register(owner))
      toolRegistry = context.require('tools')
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: agents, scope, config: undefined },
    { plugin: tools, scope, config: undefined },
    { plugin: terminals, scope, config: undefined },
    { plugin: subprocess, scope, config: undefined },
    { plugin: policy, scope, config: { mode: 'danger-full-access', workspaceRoot: root } },
    { plugin: backend, scope, config: { type: 'shell', shellDialect: 'bash', pollIntervalMs: 10, exactProbeAfterMs: 20,
      idleSilenceMs: 30_000, handoffGraceMs: 100, scrollbackLines: 20_000, timeoutMs: 2_000, graceMs: 500,
    } },
    { plugin, scope, config: { timeoutMs: 5_000 } },
    { plugin: caller, scope, config: undefined },
  ], 'host'))
  try {
    await host.start()
    if (toolRegistry === undefined) throw new Error('persistent bash test is missing the tool registry')
    const registry = toolRegistry
    const execute = (callId: string, command: string) => registry.executeModelCall({
      callId: ToolCallId(callId), name: 'bash', arguments: { command }, agent: owner, session, signal: host.signal,
      appendEvent: async (event, data, ...options) => session.append(event, data, ...options),
    })
    expect(registry.modelSchemas(scope).map(schema => schema.name)).toEqual(['bash'])

    await execute('state', 'export KEEP=native; mkdir -p nested; cd nested')
    const observed = text(await execute('observe', 'printf "cwd=%s keep=%s\\n" "$PWD" "$KEEP"'))
    expect(observed).toContain(`cwd=${join(root, 'nested')} keep=native`)
    expect(observed).not.toContain('RSH_PERSISTENT_BASH')

    const multiline = text(await execute(
      'multiline',
      'value="line one"\nprintf "%s:%s\\n" "$value" "it\'s fine"',
    ))
    expect(multiline).toBe("line one:it's fine\n[Command finished with exit code 0]")
    expect(multiline).not.toContain('RSH_PERSISTENT_BASH')

    const heredoc = text(await execute(
      'heredoc',
      "cat <<'EOF'\nalpha\nbeta\nEOF",
    ))
    expect(heredoc).toBe('alpha\nbeta\n[Command finished with exit code 0]')

    const pipeline = text(await execute(
      'pipeline',
      '{ sleep 0.1; printf "delayed\\n"; } | cat',
    ))
    expect(pipeline).toBe('delayed\n[Command finished with exit code 0]')

    // Every trailing newline is dropped before the status trailer.
    const trailing = text(await execute('trailing-newlines', 'printf "tail\\n\\n\\n"'))
    expect(trailing).toBe('tail\n[Command finished with exit code 0]')
    expect(text(await execute('nonzero', 'exit_code() { return 3; }; exit_code')))
      .toBe('[Command finished with exit code 3]')

    const large = text(await execute('large-output', 'seq 1 12050'))
    expect(large.startsWith('1\n2\n3\n')).toBe(true)
    expect(large).toContain('<response clipped>')
    expect(large).not.toContain('beginning of this command output was dropped')

    // `exec` replaces the wrapper before its end marker prints; the seam's
    // stdin_read readiness is what returns the replacement shell's prompt
    // instead of spinning until the tool deadline.
    const execed = text(await execute('exec-replacement', 'exec bash --noprofile --norc -i'))
    expect(execed).toBe('dsh> ')

    const exited = text(await execute('exit', 'exit'))
    expect(exited).toContain('next bash call starts from the workspace')
    expect(text(await execute('after-exit', 'printf "%s\\n" "$PWD"'))).toBe(`${root}\n[Command finished with exit code 0]`)
  } finally {
    try { await host.stop() } finally { await rm(root, { recursive: true, force: true }) }
  }
}, 20_000)
