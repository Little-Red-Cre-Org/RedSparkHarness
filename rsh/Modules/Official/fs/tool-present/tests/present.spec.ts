/** Native delivery admission and durable tool acceptance. */
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { localFilesystemPlugin } from '@redspark/rsh-fs-local/native'
import type { FileSystemOperations } from '@redspark/rsh-fs/native'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { NativeToolRegistry, type NativeToolExecution } from '@redspark/rsh-native-tools'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { plugin } from '../src/native.ts'
import type {} from '../src/types.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'rsh-native-present-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const scope = new NativeScope()
  const child = new NativeScope(scope)
  const agents = new NativeAgentRegistry({ emit() {} })
  const tools = new NativeToolRegistry(agents, scope)
  let fs: FileSystemOperations | undefined
  const provider: NativePlugin = {
    name: 'native-present-test', apiVersion: 1, targets: ['host'], requires: ['fs'], provides: ['tools'],
    resolve: () => (context) => {
      fs = context.require('fs')
      context.provide('tools', tools)
      context.own(async () => { await tools.clear(); await agents.dispose() })
    },
  }
  const requests = [
    { plugin: localFilesystemPlugin, scope, config: { cwd: root } },
    { plugin: provider, scope, config: undefined },
    { plugin, scope, config: { maxFiles: 2 } },
  ]
  const host = new NativeHost(resolveInstallation(requests, 'host'))
  await host.start()
  cleanups.push(() => host.stop())
  if (fs === undefined) throw new Error('present fixture has no filesystem')
  const id = SessionId('present-owner')
  const session = Session.create(id, [], { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd: root, isSeeded: false })
  const agent = { id: NativeAgentId(id), scope: child }
  agents.register(agent)
  session.append('turn/start', { turn: 1 })
  let count = 0
  const invocation = (files: unknown): NativeToolExecution => ({
    agent, session, name: 'present', arguments: { files }, turn: 1, callId: ToolCallId(`present-${++count}`),
    signal: new AbortController().signal,
    appendEvent: async (type, value, ...opts) => session.append(type, value, ...opts),
  })
  const complete = async (files: unknown) => {
    const call = invocation(files)
    const result = await tools.execute(call)
    await tools.acceptResult(call, result)
    return result
  }
  const deliveries = () => session.snapshotEvents().filter(event => event.type === 'deliverables/presented')
  return { root, child, fs, tools, host, requests, invocation, complete, deliveries }
}

it('records one declaration after tool acceptance without reading the file', async () => {
  const { fs, root, tools, invocation, deliveries } = await setup()
  await writeFile(join(root, '报告.docx'), Uint8Array.of(80, 75, 0, 255))
  const reads = vi.spyOn(fs, 'readBytes')
  const files = [{ path: '报告.docx', description: 'Report' }]
  tools.aroundExecution(async (_call, _declaration, next) => next(new AbortController().signal))
  const call = invocation(files)
  const result = await tools.execute(call)
  expect(result).toMatchObject({ isError: false, value: { turn: 1, files } })
  expect(deliveries()).toEqual([])
  await tools.acceptResult(call, result)
  await tools.acceptResult(call, result)
  expect(deliveries()).toMatchObject([{ data: { turn: 1, callId: call.callId, files } }])
  expect(reads).not.toHaveBeenCalled()
})

it('does not declare deliveries blocked by result interception', async () => {
  const { root, tools, complete, deliveries } = await setup()
  await writeFile(join(root, 'a'), 'a')
  tools.interceptAfterCall(async () => ({ kind: 'block', feedback: [{ type: 'text', text: 'blocked' }] }))
  expect((await complete([{ path: 'a' }])).isError).toBe(true)
  expect(deliveries()).toEqual([])
})

it('records only the declaration owned by the selected scope', async () => {
  const { root, child, host, requests, complete, deliveries } = await setup()
  await host.replace(resolveInstallation([...requests, { plugin, scope: child, config: { maxFiles: 1 } }], 'host'))
  await writeFile(join(root, 'a'), 'a')
  expect((await complete([{ path: 'a' }])).isError).toBe(false)
  expect(deliveries()).toHaveLength(1)
})

it('requires ordinary files and keeps missing-file errors structured', async () => {
  const { root, complete, deliveries } = await setup()
  await writeFile(join(root, 'file'), 'content')
  await symlink(join(root, 'file'), join(root, 'link'))
  await expect(complete([])).rejects.toThrow('accepts 1 to 2 files')
  await expect(complete([{ path: '' }])).rejects.toThrow('non-empty file path')
  await expect(complete([{ path: 'missing' }])).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  await expect(complete([{ path: '.' }])).rejects.toThrow('not a regular file')
  await expect(complete([{ path: 'link' }])).rejects.toThrow('not a regular file')
  expect(deliveries()).toEqual([])
})

it('accepts readable files beyond the Session working directory', async () => {
  const { root, complete, deliveries } = await setup()
  const peer = await mkdtemp(join(tmpdir(), 'rsh-native-present-peer-'))
  cleanups.push(() => rm(peer, { recursive: true, force: true }))
  const file = join(peer, 'report')
  await writeFile(file, 'external')
  const files = [{ path: file }, { path: relative(root, file) }]
  expect((await complete(files)).isError).toBe(false)
  expect(deliveries()).toMatchObject([{ data: { files } }])
})
