import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { NativeAgentId, type NativeAgent, plugin as agentsPlugin } from '@redspark/rsh-native-agent'
import { NativeJobId, plugin as jobsPlugin } from '@redspark/rsh-native-jobs'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { renderToolsSdkDeclarations } from '@redspark/rsh-native-tools/sdk-typescript'
import { NativeTerminalId, plugin as terminalsPlugin } from '@redspark/rsh-terminal/native'
import type { TerminalBackendSession, TerminalReadRequest, TerminalSendRequest, TerminalSessionStatus, TerminalSignal } from '@redspark/rsh-terminal/protocol'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { plugin } from '../src/native.ts'

const names = ['terminal_open', 'terminal_list', 'terminal_send', 'terminal_read', 'terminal_signal', 'terminal_close']
const hosts: NativeHost[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.stop())) })

class StubPty implements TerminalBackendSession {
  readonly motd = 'ready'
  readonly pid = 42
  viewport = 'command output'
  holdSend = false
  rejectSend = false
  sendStarted = Promise.withResolvers<TerminalSendRequest>()
  closeStarted = Promise.withResolvers<undefined>()
  holdClose: PromiseWithResolvers<undefined> | undefined
  lastRead: TerminalReadRequest | undefined
  private state: TerminalSessionStatus = { kind: 'running' }

  startSend(request: TerminalSendRequest) {
    const exit = Promise.withResolvers<string>()
    const interrupt = (): void => { exit.resolve('^C') }
    const signal = request.signal
    signal?.addEventListener('abort', interrupt, { once: true })
    const done = exit.promise.then(viewport => ({
      viewport, waitReason: 'stdin_read' as const, sessionStatus: this.state, truncated: false,
    })).finally(() => { signal?.removeEventListener('abort', interrupt) })
    if (this.rejectSend) exit.reject(new Error('operation failed'))
    else if (!this.holdSend) exit.resolve(this.viewport)
    request.onOutput?.('live output')
    this.sendStarted.resolve(request)
    return {
      done,
      cancel() { interrupt(); return true },
      readOutput: () => ({ delta: 'live output', truncated: false }),
    }
  }

  read(request: TerminalReadRequest) {
    this.lastRead = request
    return { text: 'history', totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: false }
  }

  signal(signal: TerminalSignal) {
    return Promise.resolve({ delivered: true as const, targetPgid: signal === 'SIGINT' ? 10 : 11 })
  }

  status() { return this.state }

  async close() {
    this.closeStarted.resolve(undefined)
    await this.holdClose?.promise
    this.state = { kind: 'exited', exitCode: 0, signal: null }
  }
}

async function setup({ background = false, maxResultBytes }: { background?: boolean; maxResultBytes?: number } = {}) {
  const scope = new NativeScope()
  const sessions: StubPty[] = []
  const cwdValues: Array<string | undefined> = []
  const owner = { id: NativeAgentId('terminal-owner'), scope: new NativeScope(scope) }
  const other = { id: NativeAgentId('terminal-other'), scope: new NativeScope(scope) }
  let services: Pick<NativeServices, 'tools' | 'terminals'> & { jobs?: NativeServices['jobs'] } | undefined
  const probe: NativePlugin = {
    apiVersion: 1, name: 'terminal-tool-test', targets: ['host'], requires: ['agents', 'tools', 'terminals'],
    optional: ['jobs'], provides: [],
    resolve: () => (context) => {
      const agents = context.require('agents')
      const terminals = context.require('terminals')
      const jobs = context.optional('jobs')
      context.effect(agents.register(owner))
      context.effect(agents.register(other))
      context.effect(terminals.registerBackend({
        type: 'stub',
        spawn(spec) {
          cwdValues.push(spec.cwd)
          const interaction = new StubPty()
          sessions.push(interaction)
          return Promise.resolve({
            pid: interaction.pid, interaction,
            status: () => interaction.status().kind,
            close: () => interaction.close(),
          })
        },
      }))
      services = { terminals, tools: context.require('tools'), ...jobs === undefined ? {} : { jobs } }
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: agentsPlugin, scope, config: undefined },
    { plugin: toolsPlugin, scope, config: undefined },
    { plugin: terminalsPlugin, scope, config: undefined },
    { plugin, scope, config: { type: 'stub', enableRunInBackground: background,
      ...maxResultBytes === undefined ? {} : { maxResultBytes },
    } },
    { plugin: probe, scope, config: undefined },
    ...(background ? [{ plugin: jobsPlugin, scope, config: undefined }] : []),
  ], 'host'))
  hosts.push(host)
  await host.start()
  if (services === undefined) throw new Error('terminal tool services were not installed')
  const { tools, terminals, jobs } = services
  const cwd = tmpdir()
  const ledger = new Map<NativeAgent, Session>()
  for (const agent of [owner, other]) {
    const id = SessionId(agent.id)
    ledger.set(agent, Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd, isSeeded: false }))
  }

  let sequence = 0
  function call(name: string, args: unknown, agent = owner, signal = host.signal) {
    const session = ledger.get(agent)
    if (session === undefined) throw new Error('terminal test Agent has no Session')
    return tools.executeModelCall({
      agent, session, name, arguments: args, signal, callId: ToolCallId(`terminal-test-${++sequence}`),
      appendEvent: async (type, data, ...options) => session.append(type, data, ...options),
    })
  }

  function pty(): StubPty {
    const opened = sessions[0]
    if (opened === undefined) throw new Error('terminal test did not open a PTY')
    return opened
  }

  return { terminals, tools, jobs, owner, other, call, pty, cwd, cwdValues }
}

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

it('registers six canonical DTOs and renders the Native program bindings', async () => {
  const { tools, owner } = await setup()
  expect(tools.modelSchemas(owner.scope).map(schema => schema.name)).toEqual(names)
  const schemas = tools.sdkSchemas(owner.scope)
  expect(schemas.map(schema => schema.name)).toEqual(names)
  const sdk = renderToolsSdkDeclarations(schemas)
  expect(sdk).toContain('interface ToolOutputMap')
  for (const name of names) expect(sdk).toContain(`  ${name}:`)
  expect(sdk).toContain('waitReason: "stdin_read" | "inferred_idle" | "timeout" | "session_exit"')
  expect(sdk).toContain('closed: boolean')
  expect(sdk).toContain('targetPgid: number')
})

it('opens, lists, sends, reads, signals, and closes a named owner-scoped terminal', async () => {
  const { call, pty, other, cwd, cwdValues } = await setup()
  const opened = await call('terminal_open', { type: 'stub', name: 'main', cwd })
  expect(opened.value).toEqual({ sessionId: 'pty-1', name: 'main', type: 'stub', pid: 42, status: 'running', motd: 'ready' })
  expect(text(opened)).toContain('pty-1 (main)')
  expect(cwdValues).toEqual([cwd])
  expect((await call('terminal_list', {}, other)).value).toEqual([])
  await expect(call('terminal_read', { sessionId: 'pty-1' }, other)).rejects.toThrow('another Agent')
  expect((await call('terminal_list', {})).value).toMatchObject([{ name: 'main', status: 'running' }])
  const sent = await call('terminal_send', { sessionId: 'pty-1', text: 'echo hi', submit: false })
  expect(sent).toMatchObject({
    value: { kind: 'foreground', viewport: 'command output', waitReason: 'stdin_read' },
    meta: { viewport: 'command output', sessionStatus: { kind: 'running' } },
  })
  expect(await pty().sendStarted.promise).toMatchObject({ text: 'echo hi', submit: false })
  const read = await call('terminal_read', { sessionId: 'pty-1', offset: 2, count: 3 })
  expect(text(read)).toContain('history')
  expect(pty().lastRead).toEqual({ offset: 2, count: 3 })
  const delivered = await call('terminal_signal', { sessionId: 'pty-1', signal: 'SIGINT' })
  expect(delivered.value).toEqual({ delivered: true, targetPgid: 10 })
  expect((await call('terminal_close', { sessionId: 'pty-1' })).value).toEqual({ sessionId: 'pty-1', closed: true })
  expect((await call('terminal_list', {})).value).toEqual([])
})

it('validates arguments, refuses unconfigured background sends before writing, and checks the result cap', async () => {
  const { call, pty, tools, owner } = await setup({ maxResultBytes: 64 })
  await expect(call('terminal_open', { type: 'other' })).rejects.toThrow()
  await expect(call('terminal_open', { type: 'stub', cwd: 'relative' })).rejects.toThrow('absolute')
  const opened = await call('terminal_open', { type: 'stub', name: 'n'.repeat(1000) })
  expect(text(opened)).toContain('pty-1')
  expect(Buffer.byteLength(text(opened))).toBeLessThanOrEqual(64)
  const schema = tools.modelSchemas(owner.scope).find(candidate => candidate.name === 'terminal_send')
  expect(schema?.parameters).not.toHaveProperty('properties.run_in_background')
  await expect(call('terminal_send', { sessionId: 'pty-1', text: 1 })).rejects.toThrow()
  await expect(call('terminal_send', { sessionId: 'pty-1', text: 'work', run_in_background: true })).rejects.toThrow()
  pty().viewport = '界'.repeat(100)
  const sent = await call('terminal_send', { sessionId: 'pty-1', text: 'foreground' })
  expect(Buffer.byteLength(text(sent))).toBeLessThanOrEqual(64)
  expect(text(sent)).toContain('[output truncated]')
  expect(() => plugin.resolve({ type: 'stub', maxResultBytes: 63 })).toThrow('at least 64')
})

it('surfaces live background output and drains a cancellation before allowing the next send', async () => {
  const { call, pty, owner, jobs } = await setup({ background: true })
  if (jobs === undefined) throw new Error('terminal test Jobs Provider missing')
  await call('terminal_open', { type: 'stub' })
  pty().holdSend = true
  const raw = await call('terminal_send', { sessionId: 'pty-1', text: 'background', run_in_background: true })
  const active = NativeJobId((raw.value as { jobId: string }).jobId)
  await pty().sendStarted.promise
  expect(jobs.read(active, owner).output).toContain('live output')
  expect(jobs.cancel(active, owner)).toBe('requested')
  await expect(jobs.wait(active, owner, 1000)).resolves.toMatchObject({ status: 'cancelled' })
  pty().rejectSend = true
  const failed = await call('terminal_send', { sessionId: 'pty-1', text: 'fail', run_in_background: true })
  await expect(jobs.wait(NativeJobId((failed.value as { jobId: string }).jobId), owner, 1000))
    .resolves.toMatchObject({ status: 'failed', detail: 'operation failed' })
})

it('propagates foreground cancellation to the backend before the call settles', async () => {
  const { call, owner, pty } = await setup()
  const abort = new AbortController()
  await call('terminal_open', { type: 'stub' })
  pty().holdSend = true
  const pending = call('terminal_send', { sessionId: 'pty-1', text: 'foreground' }, owner, abort.signal)
  const request = await pty().sendStarted.promise
  abort.abort(new Error('terminal caller cancelled'))
  await expect(pending).rejects.toThrow('terminal caller cancelled')
  expect(request.signal?.aborted).toBe(true)
})

it('keeps a second close attached to the same backend cleanup', async () => {
  const { call, terminals, owner, pty } = await setup()
  await call('terminal_open', { type: 'stub' })
  const release = Promise.withResolvers<undefined>()
  pty().holdClose = release
  const first = terminals.close(owner, NativeTerminalId('pty-1'))
  let second: Promise<boolean> | undefined
  try {
    await pty().closeStarted.promise
    second = terminals.close(owner, NativeTerminalId('pty-1'))
  } finally {
    release.resolve(undefined)
  }
  await expect(first).resolves.toBe(true)
  await expect(second).resolves.toBe(false)
})
