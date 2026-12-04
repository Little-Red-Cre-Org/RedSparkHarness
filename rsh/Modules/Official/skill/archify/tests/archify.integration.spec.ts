/** Archify artifacts must survive validation failure and use the ordinary delivery event. */

import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { NativeAgentId } from '@redspark/rsh-native-agent'
import { plugin as agents } from '@redspark/rsh-native-agent/native'
import { plugin as tools } from '@redspark/rsh-native-tools/native'
import { plugin as fs } from '@redspark/rsh-fs-local/native'
import type { NativeToolExecution } from '@redspark/rsh-native-tools'
import { plugin as present } from '@redspark/rsh-tool-present/native'
import type {} from '@redspark/rsh-tool-present/types'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@redspark/rsh-session/native'
import { mountArchify } from './harness.ts'

const require = createRequire(import.meta.url)
const archifyPackage = require.resolve('@tt-a1i/archify-dsh/package.json')
const archifyRoot = join(dirname(archifyPackage), 'skills', 'archify')
const archifyBin = join(archifyRoot, 'bin', 'archify.mjs')
const example = join(archifyRoot, 'examples', 'web-app.architecture.json')
const cleanups: Array<() => Promise<unknown>> = []
let callNumber = 0

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
})

async function testDirectory(): Promise<string> {
  const parent = join(tmpdir(), 'dsh-archify-中文 空格')
  await mkdir(parent, { recursive: true })
  const directory = await mkdtemp(join(parent, 'case-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  return directory
}

function archify(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [archifyBin, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ARCHIFY_UPDATE_CHECK_DISABLED: '1' },
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

async function mountPresent(cwd: string) {
  const scope = new NativeScope()
  const agent = { id: NativeAgentId('archify-present'), scope }
  let registry: NativeServices['tools'] | undefined
  const consumer: NativePlugin = {
    apiVersion: 1, name: 'archify-present-test-consumer', targets: ['host'],
    requires: ['agents', 'tools'], provides: [],
    resolve: () => (context) => {
      context.effect(context.require('agents').register(agent))
      registry = context.require('tools')
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: consumer, scope, config: undefined },
    { plugin: tools, scope, config: undefined },
    { plugin: agents, scope, config: undefined },
    { plugin: fs, scope, config: { cwd } },
    { plugin: present, scope, config: { maxFiles: 2 } },
  ], 'host'))
  cleanups.push(() => host.stop())
  await host.start()
  if (registry === undefined) throw new Error('Native present service is unavailable')
  const id = SessionId(`archify-present-${++callNumber}`)
  const session = Session.create(id, [], { id, cwd, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false })
  return { agent, session, registry }
}

describe('Archify integration', () => {
  it('executes the supplied shell examples from a different Unicode workspace', async () => {
    const root = await testDirectory()
    const mounted = await mountArchify()
    cleanups.push(() => mounted.host.stop())
    const definition = await mounted.skills.get('archify', { scope: mounted.scope, cwd: root })
    const body = definition!.content
    const resources = [...body.matchAll(/^- ((?:schemas|examples)\/[^\r\n]+\.json)$/gm)].map(match => match[1]!)
    expect(resources).toContain('schemas/common.schema.json')
    expect(resources).toContain('examples/agent-run.lifecycle.json')
    for (const resource of resources) {
      const content = await readFile(join(archifyRoot, resource), 'utf8')
      expect(() => { JSON.parse(content) }).not.toThrow()
    }
    await mkdir(join(root, 'output'))
    await writeFile(join(root, 'output', 'candidate.json'), await readFile(example))
    const language = process.platform === 'win32' ? 'powershell' : 'bash'
    const commands = body.split('```' + language + '\n')[1]!.split('```')[0]!.trim().split('\n')
    const session = Session.create(SessionId('archify-shell-example'))
    const environment = mounted.shellEnv.collect({
      session, name: 'shell', callId: ToolCallId('archify-example'), arguments: {},
      agent: { id: NativeAgentId('archify-shell-example'), scope: mounted.scope },
      signal: new AbortController().signal,
      appendEvent: async (type, data, ...options) => session.append(type, data, ...options),
    })
    for (const command of commands) {
      const result = spawnSync(process.platform === 'win32' ? 'pwsh' : 'bash',
        process.platform === 'win32' ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command], {
          cwd: root,
          encoding: 'utf8',
          timeout: 30_000,
          env: { ...process.env, ...environment, ARCHIFY_UPDATE_CHECK_DISABLED: '1' },
        })
      expect(result.error).toBeUndefined()
      expect(result.status, result.stderr || result.stdout).toBe(0)
      if (command.includes(' deliver ')) {
        expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, validation: { checksPassed: 9, errors: 0, warnings: 0 } })
      }
    }
    expect(await readFile(join(root, 'output', 'diagram.html'), 'utf8')).toContain('<svg')
  }, 60_000)

  it('discovers and unloads the pinned Archify Skill through its built-in provider', async () => {
    const cwd = await testDirectory()
    const mounted = await mountArchify()
    cleanups.push(() => mounted.host.stop())
    const lookups = { scope: mounted.scope, cwd }
    const matches = (await mounted.skills.list(lookups)).filter(skill => skill.name === 'archify')
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({
      provider: 'archify',
      invocation: { modelInvocable: false, userInvocable: true },
    })
    const definition = await mounted.skills.get('archify', lookups)
    expect(definition?.provider).toBe('archify')
    expect(definition?.content).toContain('node bin/archify.mjs deliver')

    await mounted.remove()
    expect((await mounted.skills.list(lookups)).some(skill => skill.name === 'archify')).toBe(false)
  })

  it('generates showcase JSON and HTML in a Unicode path and records both through present', async () => {
    const root = await testDirectory()
    const specification = join(root, 'RSH 集成方案.json')
    const artifact = join(root, 'RSH 方案设计图.html')
    await writeFile(specification, await readFile(example))

    const delivered = archify('deliver', 'architecture', specification, artifact, '--quality', 'showcase', '--json')
    expect(delivered.status, delivered.stderr || delivered.stdout).toBe(0)
    const receipt = JSON.parse(delivered.stdout) as {
      ok?: boolean
      validation?: { checksPassed?: number; errors?: number; warnings?: number }
    }
    expect(receipt).toMatchObject({
      ok: true,
      validation: { checksPassed: 9, errors: 0, warnings: 0 },
    })
    expect((await readFile(artifact, 'utf8'))).toContain('<svg')

    const { agent, session, registry } = await mountPresent(root)
    session.append('turn/start', { turn: 1 })
    const call: NativeToolExecution = {
      session, agent, turn: 1,
      appendEvent: async (type, data, ...options) => session.append(type, data, ...options),
      signal: new AbortController().signal,
      callId: ToolCallId(`archify-call-${++callNumber}`),
      name: 'present',
      arguments: {
        files: [
          { path: 'RSH 集成方案.json', description: 'Validated Archify specification' },
          { path: 'RSH 方案设计图.html', description: 'Interactive architecture diagram' },
        ],
      },
    }
    const result = await registry.execute(call)
    await registry.acceptResult(call, result)
    expect(result.isError).toBe(false)
    expect(session.snapshotEvents().find(event => event.type === 'deliverables/presented')?.data.files).toEqual([
      { path: 'RSH 集成方案.json', description: 'Validated Archify specification' },
      { path: 'RSH 方案设计图.html', description: 'Interactive architecture diagram' },
    ])
  })

  it('keeps the candidate and existing output when delivery validation fails', async () => {
    const root = await testDirectory()
    const candidate = join(root, '待修复.json')
    const artifact = join(root, '已存在.html')
    await writeFile(candidate, '{"meta":{"quality_profile":"showcase"}}\n')
    await writeFile(artifact, 'KEEP_EXISTING_OUTPUT\n')

    const delivered = archify('deliver', 'architecture', candidate, artifact, '--quality', 'showcase', '--json')
    expect(delivered.status).toBe(1)
    expect(JSON.parse(delivered.stdout)).toMatchObject({ ok: false, stage: 'render' })
    expect(await readFile(candidate, 'utf8')).toContain('quality_profile')
    expect(await readFile(artifact, 'utf8')).toBe('KEEP_EXISTING_OUTPUT\n')
  })
})
