import { spawnSync } from 'node:child_process'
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
import { resolvePwshPath } from '@redspark/rsh-pwsh-local/resolve'
import { plugin } from '../src/native.ts'

const hasPwsh = spawnSync(
  resolvePwshPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$true'],
  { encoding: 'utf8' },
).status === 0

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

it.skipIf(!hasPwsh)('preserves cwd and environment across persistent pwsh calls', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rsh-persistent-pwsh-')))
  const scope = new NativeScope()
  const owner = { id: NativeAgentId('persistent-pwsh-owner'), scope }
  const id = SessionId(owner.id)
  const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd: root, isSeeded: false })
  let toolRegistry: NativeServices['tools'] | undefined
  const caller: NativePlugin = {
    apiVersion: 1, name: 'persistent-pwsh-test-caller', targets: ['host'], requires: ['agents', 'tools'], provides: [],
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
    { plugin: backend, scope, config: { type: 'shell', shellDialect: 'pwsh', pollIntervalMs: 10, exactProbeAfterMs: 20,
      idleSilenceMs: 300, handoffGraceMs: 300, scrollbackLines: 20_000, timeoutMs: 300_000, graceMs: 500,
    } },
    { plugin, scope, config: { timeoutMs: 300_000 } },
    { plugin: caller, scope, config: undefined },
  ], 'host'))
  try {
    await host.start()
    if (toolRegistry === undefined) throw new Error('persistent pwsh test is missing the tool registry')
    const registry = toolRegistry
    const execute = (callId: string, command: string) => registry.executeModelCall({
      callId: ToolCallId(callId), name: 'pwsh', arguments: { command }, agent: owner, session, signal: host.signal,
      appendEvent: async (event, data, ...options) => session.append(event, data, ...options),
    })
    expect(registry.modelSchemas(scope).map(schema => schema.name)).toEqual(['pwsh'])

    await execute('state', '$env:KEEP = "native"; New-Item -ItemType Directory -Force -Path nested | Out-Null; Set-Location nested')
    const observed = text(await execute('observe', 'Write-Output "cwd=$PWD keep=$env:KEEP"'))
    expect(observed).toContain(`cwd=${join(root, 'nested')} keep=native`)
    expect(observed).not.toContain('RSH_PERSISTENT_PWSH')

    const multiline = text(await execute(
      'multiline',
      '$value = "line one"\nWrite-Output "${value}:it\'s fine"',
    ))
    expect(multiline).toBe("line one:it's fine")
    expect(multiline).not.toContain('RSH_PERSISTENT_PWSH')

    const hereString = text(await execute(
      'here-string',
      "$h = @'\nalpha\nbeta\n'@\nWrite-Output $h",
    ))
    expect(hereString).toBe('alpha\nbeta')

    const large = text(await execute('large-output', '1..12050 | ForEach-Object { $_ }'))
    expect(large.startsWith('1\n2\n3\n')).toBe(true)
    expect(large).toContain('<response clipped>')
    expect(large).not.toContain('beginning of this command output was dropped')

    const exited = text(await execute('exit', 'exit'))
    expect(exited).toContain('next pwsh call starts from the workspace')
    expect(text(await execute('after-exit', 'Write-Output "$PWD"'))).toBe(root)
  } finally {
    try { await host.stop() } finally { await rm(root, { recursive: true, force: true }) }
  }
}, 120_000)
