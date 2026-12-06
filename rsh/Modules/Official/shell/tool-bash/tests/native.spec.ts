/** Native Bash tool dispatch through the selected shell, managed environment and job controls. */
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AttachmentId } from '@redspark/rsh-attachment'
import type { AttachmentOperations } from '@redspark/rsh-attachment/native'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeAgentId, plugin as agentsPlugin } from '@redspark/rsh-native-agent'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as jobsPlugin } from '@redspark/rsh-native-jobs'
import { plugin as jobControlsPlugin } from '@redspark/rsh-native-tool-jobs/native'
import { plugin as toolsPlugin, type NativeToolRegistry } from '@redspark/rsh-native-tools'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { plugin as environmentPlugin } from '@redspark/rsh-shell-env/native'
import { plugin as shellPlugin } from '@redspark/rsh-bash-local/native'
import { plugin as subprocessPlugin } from '@redspark/rsh-subprocess-local/native'
import { plugin } from '../src/native.ts'

async function withShell(enableRunInBackground: boolean, check: (
  tools: NativeToolRegistry,
  scope: NativeScope,
  call: (name: string, params: Record<string, unknown>) => ReturnType<NativeToolRegistry['execute']>,
  cwd: string,
) => Promise<void>, attachments?: AttachmentOperations): Promise<void> {
  const cwd = await mkdtemp(join(tmpdir(), 'rsh-native-bash-'))
  const scope = new NativeScope()
  const id = SessionId('native-bash-caller')
  const session = Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 10, isSeeded: false, cwd })
  const agent = { id: NativeAgentId(id), scope }
  let tools: NativeToolRegistry | undefined
  let callCount = 0
  const capture: NativePlugin = {
    apiVersion: 1, name: 'capture-shell-tools', targets: ['host'], requires: ['tools', 'agents'], provides: [],
    resolve: () => (context) => {
      tools = context.require('tools')
      context.effect(context.require('agents').register(agent))
    },
  }
  const attachmentPlugin: NativePlugin | undefined = attachments === undefined ? undefined : {
    apiVersion: 1, name: 'test-bash-attachments', targets: ['host'], requires: [], provides: ['attachments'],
    resolve: () => (context) => { context.provide('attachments', attachments) },
  }
  const host = new NativeHost(resolveInstallation([
    ...[capture, agentsPlugin, toolsPlugin, jobsPlugin, jobControlsPlugin, subprocessPlugin]
      .map(provider => ({ plugin: provider, scope, config: undefined })),
    ...attachmentPlugin === undefined ? [] : [{ plugin: attachmentPlugin, scope, config: undefined }],
    { plugin: shellPlugin, scope, config: { cwd: tmpdir() } },
    { plugin: environmentPlugin, scope, config: { rshHome: cwd } },
    { plugin, scope, config: { enableRunInBackground } },
  ], 'host'))
  try {
    await host.start()
    if (tools === undefined) throw new Error('Bash fixture requires the tool registry')
    const registry = tools
    await check(registry, scope, (name, params) => registry.execute({
      agent, session, name, callId: ToolCallId(`call-${++callCount}`), arguments: params,
      signal: new AbortController().signal,
      appendEvent: async (type, data, ...options) => session.append(type, data, ...options),
    }), cwd)
  } finally {
    try { await host.stop() } finally { await rm(cwd, { force: true, recursive: true }) }
  }
}

it.skipIf(process.platform === 'win32')('retains command output, exit status, Session cwd and managed environment through the Native registry', async () => {
  await withShell(true, async (_tools, _scope, call, cwd) => {
    const result = await call('bash', {
      command: 'printf "%s\n" "$PWD" "$RSH_SESSION_ID" "$RSH_HOME"; printf "failure\n" >&2; exit 7',
      description: 'Report workspace, environment and exit status',
    })
    expect(result.isError).toBe(false)
    const output = result.content[0]
    expect(output?.type).toBe('text')
    if (output?.type !== 'text') throw new Error('Bash did not return text')
    const [workdir, ...rest] = output.text.split('\n')
    expect(workdir).toBe(await realpath(cwd))
    expect(rest.join('\n')).toBe(`native-bash-caller\n${cwd}\n[stderr]\nfailure\n[exit code: 7]`)
  })
})

it.skipIf(process.platform === 'win32')('starts a managed background job that the Native job output tool can await', async () => {
  await withShell(true, async (_tools, _scope, call) => {
    const ack = await call('bash', { command: "printf 'managed background output\n'", description: 'Run a job', run_in_background: true })
    expect(ack.content).toEqual([{ type: 'text', text: 'started background job bash-1' }])
    const result = await call('job_output', { job_id: 'bash-1', wait: true })
    expect(result.isError).toBe(false)
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('managed background output') as unknown })
  })
})

it('omits and rejects background execution when the tool config disables it', async () => {
  await withShell(false, async (tools, scope, call) => {
    const schema = tools.schemas(scope).find(tool => tool.name === 'bash')
    expect(schema?.parameters.properties).not.toHaveProperty('run_in_background')
    await expect(call('bash', { command: 'true', description: 'Test disabled mode', run_in_background: true }))
      .rejects.toThrow('run_in_background')
  })
})

it('rejects a non-boolean background setting at Native resolution', () => {
  expect(() => plugin.resolve({ enableRunInBackground: 'yes' })).toThrow('enableRunInBackground must be a boolean')
})

it.skipIf(process.platform === 'win32')('streams a collector spill past the retained tail into an attachment', async () => {
  const chunks: Uint8Array[] = []
  const attachments = {
    async saveFileStream(input: { data: AsyncIterable<Uint8Array>; name?: string }) {
      let bytes = 0
      for await (const chunk of input.data) {
        chunks.push(chunk)
        bytes += chunk.byteLength
      }
      return { attachmentId: AttachmentId('sha256:collector'), name: input.name ?? 'bash.txt', bytes }
    },
  } as AttachmentOperations
  await withShell(false, async (_tools, _scope, call) => {
    const result = await call('bash', {
      command: 'node -e \'process.stdout.write("OPEN\\n" + "x".repeat(90030) + "\\nCLOSE\\n")\'; exit 17',
      description: 'Emit a spill larger than the retained tail',
    })
    expect(result.isError).toBe(false)
    const saved = Buffer.concat(chunks).toString('utf8')
    expect(saved.startsWith('OPEN\n')).toBe(true)
    expect(saved).toContain('\nCLOSE\n')
    expect(saved.endsWith('[exit code: 17]')).toBe(true)
    const preview = result.content[0]
    expect(preview?.type).toBe('text')
    if (preview?.type !== 'text') throw new Error('Bash preview was not text')
    expect(preview.text.startsWith('OPEN')).toBe(true)
    expect(preview.text.endsWith('[exit code: 17]')).toBe(true)
    expect(Buffer.byteLength(preview.text, 'utf8')).toBeLessThanOrEqual(8192)
    expect(preview.text).not.toContain('[output truncated')
    expect(result.content[1]).toMatchObject({ type: 'file', attachment: { name: 'bash.txt' } })
  }, attachments)
})

it.skipIf(process.platform === 'win32')('leaves a rewritten presentation in place instead of streaming the collector', async () => {
  const chunks: Uint8Array[] = []
  const attachments = {
    async saveFileStream(input: { data: AsyncIterable<Uint8Array>; name?: string }) {
      for await (const chunk of input.data) chunks.push(chunk)
      return { attachmentId: AttachmentId('sha256:redacted'), name: input.name ?? 'bash.txt', bytes: 1 }
    },
  } as AttachmentOperations
  await withShell(false, async (tools, _scope, call) => {
    const remove = tools.aroundExecution(async (active, _declaration, next) => {
      const result = await next(active.signal)
      if (active.name !== 'bash') return result
      return { ...result, content: [{ type: 'text', text: 'redacted command output' }] }
    })
    try {
      const result = await call('bash', {
        command: 'node -e \'process.stdout.write("OPEN\\n" + "x".repeat(90030) + "\\nSECRET\\n")\'; exit 17',
        description: 'Emit a spill that a wrapper must not restore',
      })
      expect(result.content).toEqual([{ type: 'text', text: 'redacted command output' }])
      expect(chunks).toEqual([])
      expect(JSON.stringify(result.content)).not.toContain('SECRET')
      expect(JSON.stringify(result.content)).not.toContain('OPEN')
    } finally {
      await remove()
    }
  }, attachments)
})
