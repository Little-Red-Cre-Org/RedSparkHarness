/** Workspace instruction Provider over admitted Native Session and tool facts. */
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeAgentId, type NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { createUserMessage, ToolCallId } from '@redspark/rsh-llm/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import type { NativeToolExecution, NativeToolRegistry, NativeToolResult } from '@redspark/rsh-native-tools'
import { Session, SessionId, SESSION_FORMAT_VERSION, type SessionEvent, type UserMessage } from '@redspark/rsh-session/native'
import { plugin, type NativeAgentInstructions } from '../src/native.ts'
import type { Config } from '../src/config.ts'
import { RecordingFileSystem } from './filesystem-fixture.ts'

const root = resolve(tmpdir(), 'rsh-virtual-instruction-fixture')
const home = join(root, 'home')
const repo = join(root, 'repository')
const signal = new AbortController().signal
const ok: NativeToolResult = { content: [{ type: 'text', text: 'file contents' }], isError: false }

function fakeWorkspace(): RecordingFileSystem {
  const fs = new RecordingFileSystem()
  fs.entries.set(join(repo, '.git'), { type: 'directory' })
  return fs
}

function session(cwd = repo): Session {
  const id = SessionId(randomUUID())
  return Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd })
}

function text(messages: readonly UserMessage[]): string {
  return messages.flatMap(message => message.content.map(block => block.type === 'text' ? block.text : '')).join('\n')
}

function append(session: Session, messages: readonly UserMessage[]): void {
  for (const message of messages) session.append('user/message', message, { surfaceOp: 'append' })
}

async function fixture(fs = fakeWorkspace(), config: Partial<Config> = {}) {
  const scope = new NativeScope()
  let instructions: NativeAgentInstructions | undefined
  let agents: NativeAgentRegistry | undefined
  let tools: NativeToolRegistry | undefined
  const filesystem: NativePlugin = {
    apiVersion: 1, name: 'fixture-fs', targets: ['host'], requires: [], provides: ['fs'],
    resolve: () => (context) => { context.provide('fs', fs) },
  }
  const capture: NativePlugin = {
    apiVersion: 1, name: 'capture-instructions', targets: ['host'],
    requires: ['agentInstructions', 'agents', 'tools'], provides: [],
    resolve: () => (context) => {
      instructions = context.require('agentInstructions')
      agents = context.require('agents')
      tools = context.require('tools')
    },
  }
  const host = new NativeHost(resolveInstallation([
    ...[filesystem, agentsPlugin, toolsPlugin, capture].map(plugin => ({ plugin, scope, config: undefined })),
    { plugin, scope, config: { rshHome: home, maxBytes: 65_536, ...config } },
  ], 'host'))
  await host.start()
  if (instructions === undefined || agents === undefined || tools === undefined) {
    await host.stop()
    throw new Error('missing Native workspace instruction fixture services')
  }
  const provider = instructions
  const registry = tools
  const agent = { id: NativeAgentId('instructions-fixture'), scope }
  const releaseAgent = agents.register(agent)
  const removeRead = registry.register({
    schema: { name: 'read', description: 'Diagnostic file fixture.', parameters: { type: 'object', properties: {} } },
    execute: async () => ok,
  })
  function fileCall(session: Session, file_path: string, overrides: Partial<NativeToolExecution> = {}): NativeToolExecution {
    return {
      agent, session, callId: ToolCallId(randomUUID()), name: 'read', arguments: { file_path }, signal,
      appendEvent: async (type, data, ...options) => session.append(type, data, ...options),
      ...overrides,
    }
  }
  return {
    fs, provider, registry, fileCall, host,
    async read(session: Session, path: string) {
      const call = fileCall(session, path)
      const result = await registry.execute(call)
      await registry.acceptResult(call, result)
    },
    async dispose() {
      await removeRead()
      await releaseAgent()
      await host.stop()
    },
  }
}

describe('Native baseline instructions', () => {
  it('requires an explicit render budget and accepts disabled configurations', () => {
    expect(() => plugin.resolve(undefined)).toThrow(/maxBytes/)
    expect(plugin.resolve({ maxBytes: 0 })).toBeTypeOf('function')
    expect(plugin.resolve({ maxBytes: -1 })).toBeTypeOf('function')
  })

  it('uses the selected filesystem and records one baseline in global, project and local-overlay order', async () => {
    const fs = fakeWorkspace()
    fs.entries.set(join(home, 'AGENTS.md'), { type: 'file', content: 'global rule' })
    fs.entries.set(join(repo, 'AGENTS.md'), { type: 'file', content: 'root rule' })
    fs.entries.set(join(repo, 'AGENTS.local.md'), { type: 'file', content: 'local overlay' })
    fs.entries.set(join(repo, 'packages', 'CLAUDE.md'), { type: 'file', content: 'package rule' })
    const host = await fixture(fs)
    const run = session(join(repo, 'packages'))
    try {
      const prepared = await host.provider.prepare(run, [], signal)
      expect(text(prepared)).toMatch(/global rule[\s\S]*root rule[\s\S]*local overlay[\s\S]*package rule/)
      expect(prepared[0]?.source).toMatchObject({ kind: 'agent-instructions', baseline: true })
      append(run, prepared)
      expect(await host.provider.prepare(run, [], signal)).toEqual([])
      expect(host.fs.readTextTargets).toEqual([])
    } finally {
      await host.dispose()
    }
  })

  it('limits known and streamed source sizes without hiding a valid sibling', async () => {
    const fs = fakeWorkspace()
    const reported = join(repo, 'AGENTS.md')
    const streamed = join(repo, 'CLAUDE.md')
    fs.entries.set(reported, { type: 'file', content: 'a'.repeat(60) })
    fs.entries.set(streamed, { type: 'file', content: 'b'.repeat(60) })
    fs.omitSizes.add(streamed)
    fs.entries.set(join(repo, 'AGENTS.local.md'), { type: 'file', content: 'retained rule' })
    const host = await fixture(fs, { maxSourceBytes: 30 })
    try {
      const prepared = await host.provider.prepare(session(), [], signal)
      expect(text(prepared)).toContain('retained rule')
      expect(text(prepared)).not.toContain('aaaa')
      expect(text(prepared)).not.toContain('bbbb')
      expect(fs.readTargets).not.toContain(reported)
      expect(fs.readTargets).toContain(streamed)
    } finally {
      await host.dispose()
    }
  })

  it('reconciles a changed baseline after restoring a persisted prefix', async () => {
    const fs = fakeWorkspace()
    const path = join(repo, 'AGENTS.md')
    fs.entries.set(path, { type: 'file', content: 'earlier rule' })
    const original = session()
    const persisted: SessionEvent[] = []
    const remove = original.onAppend((event) => { persisted.push(event) })
    const firstHost = await fixture(fs)
    try {
      append(original, await firstHost.provider.prepare(original, [], signal))
    } finally {
      remove()
      await firstHost.dispose()
    }
    const restored = Session.create(original.id, persisted, original.header)
    fs.entries.set(path, { type: 'file', content: 'new rule after resume' })
    const secondHost = await fixture(fs)
    try {
      const update = await secondHost.provider.prepare(restored, [], signal)
      expect(text(update)).toContain('new rule after resume')
      expect(update[0]?.source).toMatchObject({ changes: [{ action: 'replace', path: 'AGENTS.md' }] })
      append(restored, update)
      expect(await secondHost.provider.prepare(restored, [], signal)).toEqual([])
    } finally {
      await secondHost.dispose()
    }
  })

  it('aborts a candidate stream with the request signal and retries against the same Session', async () => {
    const fs = fakeWorkspace()
    const path = join(repo, 'AGENTS.md')
    fs.entries.set(path, { type: 'file', content: 'complete instruction' })
    const host = await fixture(fs)
    const run = session()
    const controller = new AbortController()
    const started = Promise.withResolvers<undefined>()
    const spy = vi.spyOn(fs, 'streamText').mockImplementationOnce(async (_target, current) => (async function* () {
      started.resolve(undefined)
      if (current === undefined) throw new Error('missing candidate cancellation signal')
      const aborted = Promise.withResolvers<undefined>()
      current.addEventListener('abort', () =>{  aborted.resolve(undefined) }, { once: true })
      if (!current.aborted) await aborted.promise
      current.throwIfAborted()
      yield ''
    })())
    try {
      const preparing = host.provider.prepare(run, [], controller.signal)
      const rejected = expect(preparing).rejects.toThrow('cancel baseline read')
      await started.promise
      controller.abort(new Error('cancel baseline read'))
      await rejected
      expect(text(await host.provider.prepare(run, [], signal))).toContain('complete instruction')
    } finally {
      controller.abort()
      spy.mockRestore()
      await host.dispose()
    }
  })
})

describe('Native instructions after tool settlement', () => {
  it('records nested changes, preserves an unavailable source, and records a confirmed removal', async () => {
    const fs = fakeWorkspace()
    const instructions = join(repo, 'nested', 'AGENTS.md')
    const target = join('nested', 'data.txt')
    const run = session()
    const host = await fixture(fs)
    try {
      fs.entries.set(instructions, { type: 'file', content: 'first rule' })
      expect(await host.provider.prepare(run, [], signal)).toEqual([])
      await host.read(run, target)
      const first = await host.provider.prepare(run, [], signal)
      expect(text(first)).toContain('first rule')
      expect(first[0]?.source).toMatchObject({ changes: [{ action: 'set', path: join('nested', 'AGENTS.md') }] })
      append(run, first)
      await host.read(run, target)
      expect(await host.provider.prepare(run, [], signal)).toEqual([])
      fs.throwOnRead.add(instructions)
      fs.entries.set(instructions, { type: 'file', content: 'changed rule' })
      await host.read(run, target)
      expect(await host.provider.prepare(run, [], signal)).toEqual([])
      fs.throwOnRead.delete(instructions)
      await host.read(run, target)
      const changed = await host.provider.prepare(run, [], signal)
      expect(text(changed)).toContain('changed rule')
      expect(changed[0]?.source).toMatchObject({ changes: [{ action: 'replace' }] })
      append(run, changed)
      fs.entries.delete(instructions)
      await host.read(run, target)
      const removed = await host.provider.prepare(run, [], signal)
      expect(removed[0]?.source).toMatchObject({ changes: [{ action: 'remove' }] })
    } finally {
      await host.dispose()
    }
  })

  it('waits for the enclosing program result and retains a committed touch after the tool signal ends', async () => {
    const fs = fakeWorkspace()
    fs.entries.set(join(repo, 'nested', 'AGENTS.md'), { type: 'file', content: 'nested after program' })
    const run = session()
    const host = await fixture(fs)
    try {
      const parent = host.fileCall(run, '', { name: 'run_code' })
      const child = host.fileCall(run, join('nested', 'data.txt'), {
        parent, signal: AbortSignal.abort(new Error('tool completed and released')),
      })
      host.provider.acceptResult(child, ok)
      expect(await host.provider.prepare(run, [], signal)).toEqual([])
      host.provider.acceptResult(parent, { ...ok, isError: true })
      expect(text(await host.provider.prepare(run, [], signal))).toContain('nested after program')
      expect(await host.provider.prepare(session(), [], signal)).toEqual([])
    } finally {
      await host.dispose()
    }
  })

  it('retains an accepted sibling touch that arrives while a prior preparation is pending', async () => {
    const fs = fakeWorkspace()
    fs.entries.set(join(repo, 'one', 'AGENTS.md'), { type: 'file', content: 'first scope' })
    fs.entries.set(join(repo, 'two', 'AGENTS.md'), { type: 'file', content: 'second scope' })
    const run = session()
    const host = await fixture(fs)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const read = fs.streamText.bind(fs)
    const spy = vi.spyOn(fs, 'streamText').mockImplementationOnce(async (target, current) => {
      entered.resolve(undefined)
      await release.promise
      return read(target, current)
    })
    try {
      await host.read(run, join('one', 'data.txt'))
      const preparing = host.provider.prepare(run, [], signal)
      await entered.promise
      await host.read(run, join('two', 'data.txt'))
      release.resolve(undefined)
      const first = await preparing
      expect(text(first)).toContain('first scope')
      expect(text(first)).not.toContain('second scope')
      append(run, first)
      const second = await host.provider.prepare(run, [], signal)
      expect(text(second)).toContain('second scope')
    } finally {
      release.resolve(undefined)
      spy.mockRestore()
      await host.dispose()
    }
  })

  it('does not treat ordinary user prose or failed file calls as loaded instructions', async () => {
    const fs = fakeWorkspace()
    fs.entries.set(join(repo, 'nested', 'AGENTS.md'), { type: 'file', content: 'actual rule' })
    const run = session()
    const host = await fixture(fs)
    try {
      append(run, [createUserMessage({
        content: [{ type: 'text', text: 'Instructions from nested/AGENTS.md: user prose' }], source: { kind: 'user' },
      })])
      host.provider.acceptResult(host.fileCall(run, join('nested', 'data.txt')), { ...ok, isError: true })
      expect(await host.provider.prepare(run, [], signal)).toEqual([])
      await host.read(run, join('nested', 'data.txt'))
      expect(text(await host.provider.prepare(run, [], signal))).toContain('actual rule')
    } finally {
      await host.dispose()
    }
  })
})
