/** Cold catalog observations of persisted fork children with tool-heavy inherited histories. */

import { performance } from 'node:perf_hooks'
import { dirname } from 'node:path'
import { plugin as filesystem } from '@redspark/rsh-fs-local/native'
import { plugin as appPlugin } from '@redspark/rsh-native-headless/native'
import { plugin as agentsPlugin } from '@redspark/rsh-native-agent/native'
import { plugin as executionPlugin } from '@redspark/rsh-native-session-execution/native'
import { plugin as modelExecutionPlugin } from '@redspark/rsh-native-model-execution/native'
import { plugin as toolsPlugin } from '@redspark/rsh-native-tools/native'
import { plugin as promptsPlugin } from '@redspark/rsh-native-prompt/native'
import type { StreamChunk } from '@redspark/rsh-llm/native'
import { NativeHost, NativeScope, resolveInstallation, type NativeApplication, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as subagentsPlugin } from '@redspark/rsh-native-subagent/native'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@redspark/rsh-session/native'
import { JsonlSessionBackend, plugin as storagePlugin } from '@redspark/rsh-session-persistence-jsonl/native'
import { SUBAGENT_DESCRIPTOR_VERSION } from '@redspark/rsh-subagent-protocol'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { PARENT_ID, response, syntheticHistory, TIME_ZERO, WORKLOAD } from './workload.ts'

/** Two complete catalog reads in one fresh Host, with every child observation released. */
export interface CatalogReport {
  readonly totalMs: number
  readonly firstMs: number
  readonly repeatMs: number
  readonly cpuUserMs: number
  readonly cpuSystemMs: number
  readonly children: number
  readonly peakRssMb: number
}

async function seed(storage: JsonlSessionBackend, cwd: string): Promise<void> {
  const parent = await storage.create({ version: SESSION_FORMAT_VERSION, id: PARENT_ID,
    createdAt: TIME_ZERO, cwd, isSeeded: false }, {})
  try { await parent.flush() } finally { await parent.close() }
  const inherited = syntheticHistory(WORKLOAD.childHistoryTurns)
  for (let child = 0; child < WORKLOAD.children; child++) {
    const id = SessionId('bench-child-' + String(child))
    const events: SessionEvent[] = [
      ...inherited,
      { type: 'session/end-seed', seq: SessionSeq(inherited.length), time: TIME_ZERO + inherited.length, data: { inherited: true } },
      { type: 'subagent/descriptor', seq: SessionSeq(inherited.length + 1), time: TIME_ZERO + inherited.length + 1, data: {
        version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'continuable', provider: 'spawn', label: 'Synthetic child ' + String(child),
      } },
    ]
    const handle = await storage.create({
      version: SESSION_FORMAT_VERSION, id, createdAt: TIME_ZERO + child, cwd,
      parentSession: PARENT_ID, isSeeded: true, origin: 'subagent', delegationDepth: 1,
    }, { inheritedEventCount: SessionLogOffset(inherited.length) })
    try {
      await handle.append(events)
      await handle.flush()
    } finally { await handle.close() }
  }
}

async function run(root: string, mode: string): Promise<CatalogReport | { seeded: true }> {
  const cwd = dirname(root)
  if (mode === 'seed') {
    const storage = new JsonlSessionBackend({ root, compression: 'zstd' })
    try { await seed(storage, cwd) } finally { await storage.close() }
    return { seeded: true }
  }
  const scope = new NativeScope()
  let app: NativeApplication | undefined
  let report: CatalogReport | undefined
  let modelStep = 0
  const fixture: NativePlugin = {
    apiVersion: 1, name: 'catalog-benchmark', targets: ['host'],
    requires: ['application', 'tools', 'subagents'], provides: [],
    resolve: () => (context) => {
      app = context.require('application')
      const subagents = context.require('subagents')
      context.effect(context.require('tools').register({
        schema: { name: 'bench_tool', description: 'Measure the complete child catalog.', parameters: { type: 'object' } },
        async execute(call) {
          const request = { agent: call.agent, session: call.session, scope: 'children' as const }
          const cpuStart = process.cpuUsage()
          const start = performance.now()
          const first = await subagents.list(request, call.signal)
          const firstDone = performance.now()
          const repeated = await subagents.list(request, call.signal)
          const end = performance.now()
          const cpu = process.cpuUsage(cpuStart)
          if (first.length !== WORKLOAD.children || repeated.length !== WORKLOAD.children
            || [...first, ...repeated].some(row => row.kind !== 'child')) {
            throw new Error('child-catalog benchmark did not reach the complete healthy catalog')
          }
          report = {
            totalMs: end - start, firstMs: firstDone - start, repeatMs: end - firstDone,
            cpuUserMs: cpu.user / 1_000, cpuSystemMs: cpu.system / 1_000,
            children: first.length, peakRssMb: process.resourceUsage().maxRSS / 1_024,
          }
          return { content: [{ type: 'text', text: 'Catalog measured.' }], isError: false }
        },
      }, scope))
    },
  }
  const model: NativePlugin = {
    apiVersion: 1, name: 'catalog-benchmark-model', targets: ['host'], requires: [], provides: ['model'],
    resolve: () => (context) => {
      context.provide('model', {
        resolveModel: async (provider, id) => ({ provider, id, name: id }),
        async * stream(): AsyncIterable<StreamChunk> {
          yield* response(100_000 + modelStep, modelStep++ === 0 ? 1 : 0).chunks
        },
      })
    },
  }
  const host = new NativeHost(resolveInstallation([
    { plugin: filesystem, scope, config: { cwd } },
    { plugin: appPlugin, scope, config: { cwd, provider: 'bench', model: 'bench', systemPrompt: 'List synthetic children.', maxSteps: 2 } },
    { plugin: agentsPlugin, scope, config: undefined }, { plugin: executionPlugin, scope, config: undefined },
    { plugin: modelExecutionPlugin, scope, config: undefined }, { plugin: toolsPlugin, scope, config: undefined },
    { plugin: promptsPlugin, scope, config: undefined }, { plugin: subagentsPlugin, scope, config: { providerName: 'spawn' } },
    { plugin: storagePlugin, scope, config: { root, compression: 'zstd' } },
    { plugin: fixture, scope, config: undefined }, { plugin: model, scope, config: undefined },
  ], 'host'))
  try {
    await host.start()
    const selected = app
    if (selected === undefined) throw new Error('Native catalog benchmark requires a Headless application')
    const exit = await host.run(scope, { kind: 'benchmark-catalog' }, invocation =>
      selected.run(['--resume', PARENT_ID, 'List the synthetic child catalog.'], invocation.signal))
    if (exit !== 0 || report === undefined) throw new Error('Native catalog benchmark returned no complete observation')
    return report
  } finally { await host.stop() }
}

assertBuiltBenchmarkRuntime(import.meta.url, Object.fromEntries([
  '@redspark/rsh-native-headless/native', '@redspark/rsh-native-subagent/native',
  '@redspark/rsh-session-persistence-jsonl/native',
].map(name => [name, import.meta.resolve(name)])))
const [root, mode] = process.argv.slice(2)
if (root === undefined || (mode !== 'seed' && mode !== 'catalog')) {
  throw new Error('usage: child-catalog.worker.js <root> <seed|catalog>')
}
process.stdout.write(JSON.stringify(await run(root, mode)) + '\n')
