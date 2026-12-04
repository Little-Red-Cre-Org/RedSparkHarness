/** Plain-Node measurements of active request history and cold tool-heavy continuation. */

import { performance } from 'node:perf_hooks'
import { scheduler } from 'node:timers/promises'
import { dirname } from 'node:path'
import { createUserMessage, LlmAdapter, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@redspark/rsh-llm/native'
import { SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import { JsonlSessionBackend } from '@redspark/rsh-session-persistence-jsonl/native'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { BENCHMARK_ROUTE, startBenchmarkHost } from './native-host.ts'
import { PARENT_ID, response, resultText, syntheticHistory, TIME_ZERO, WORKLOAD } from './workload.ts'

/** Raw timing and retained-memory report from one isolated backend process. */
export interface ContinuationReport {
  readonly totalMs: number
  readonly resumeMs: number
  readonly turnsMs: number
  readonly flushMs: number
  readonly cpuUserMs: number
  readonly cpuSystemMs: number
  readonly retainedHeapMb: number
  readonly peakRssMb: number
  readonly requests: number
  readonly toolCalls: number
  readonly events: number
}

class SyntheticAdapter extends LlmAdapter {
  requests = 0
  private replies = 0
  constructor(private readonly toolsPerTurn: number) { super() }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    const tools = this.toolsPerTurn > 0 && this.requests % 2 === 0 ? this.toolsPerTurn : 0
    this.requests++
    const reply = response(100_000 + this.replies++, tools)
    yield* reply.chunks
  }
}

async function collectHeap(): Promise<number> {
  if (globalThis.gc === undefined) throw new Error('backend benchmark requires --expose-gc')
  globalThis.gc()
  await scheduler.yield()
  globalThis.gc()
  return process.memoryUsage().heapUsed / 1_048_576
}

async function seed(root: string): Promise<void> {
  const storage = new JsonlSessionBackend({ root, compression: 'zstd' })
  try {
    const writer = await storage.create({
      version: SESSION_FORMAT_VERSION, id: PARENT_ID, createdAt: TIME_ZERO, cwd: dirname(root), isSeeded: false,
    })
    try {
      await writer.append(syntheticHistory(WORKLOAD.historyTurns))
      await writer.flush()
    } finally { await writer.close() }
  } finally { await storage.close() }
}

async function measure(root: string, scenario: string): Promise<ContinuationReport> {
  const toolHeavy = scenario === 'tool-continuation'
  const adapter = new SyntheticAdapter(toolHeavy ? WORKLOAD.toolsPerLiveTurn : 0)
  const request = { route: BENCHMARK_ROUTE, id: PARENT_ID, resume: true }
  const signal = new AbortController().signal
  let toolCalls = 0
  const { host, rootExecution, app, active } = await startBenchmarkHost({
    cwd: dirname(root), root, model: adapter,
    tool: {
      schema: {
        name: 'bench_tool', description: 'Read a bounded synthetic module.',
        parameters: { type: 'object', properties: { ordinal: { type: 'number' } }, required: ['ordinal'] },
      },
      isConcurrencySafe: () => true,
      async execute(call) {
        const ordinal = (call.arguments as { ordinal: number }).ordinal
        toolCalls++
        return { content: [{ type: 'text', text: resultText(ordinal) }], isError: false }
      },
    },
  })
  let releaseResident: (() => void) | undefined
  const stopObserving = active.onAttached(async (owner) => {
    if (owner.session.id === PARENT_ID) releaseResident = owner.retain()
  })
  const runTurn = async (text: string): Promise<void> => {
    const result = await app.executeTurn({ ...request, message: createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'user' },
    }) }, signal)
    if (result.exitCode !== 0) throw new Error('Native continuation benchmark turn failed')
  }
  try {
    if (!toolHeavy) {
      await runTurn('Warm the synthetic conversation.')
      adapter.requests = 0
    }
    const beforeHeap = await collectHeap()
    const cpuStart = process.cpuUsage()
    const start = performance.now()
    const turns = toolHeavy ? WORKLOAD.continuationTurns : WORKLOAD.requestTurns
    let resumed = start
    if (toolHeavy) {
      const resumedAt = Promise.withResolvers<number>()
      const stop = active.onAttached(async (owner) => {
        if (owner.session.id === PARENT_ID) resumedAt.resolve(performance.now())
      })
      try {
        await runTurn('Continue synthetic task 0')
        resumed = await resumedAt.promise
      } finally { await stop() }
    }
    for (let turn = toolHeavy ? 1 : 0; turn < turns; turn++) {
      await runTurn('Continue synthetic task ' + String(turn))
    }
    const turnsDone = performance.now()
    const events = await rootExecution.maintenance(request, async (owner) => {
      await owner.flush()
      return owner.session.seq
    }, signal)
    const end = performance.now()
    const cpu = process.cpuUsage(cpuStart)
    const retainedHeapMb = (await collectHeap()) - beforeHeap
    if (adapter.requests !== (toolHeavy ? WORKLOAD.continuationTurns * 2 : WORKLOAD.requestTurns)
      || toolCalls !== (toolHeavy ? WORKLOAD.continuationTurns * WORKLOAD.toolsPerLiveTurn : 0)) {
      throw new Error('backend benchmark did not complete every requested model/tool step')
    }
    return {
      totalMs: end - start, resumeMs: resumed - start, turnsMs: turnsDone - resumed, flushMs: end - turnsDone,
      cpuUserMs: cpu.user / 1_000, cpuSystemMs: cpu.system / 1_000,
      retainedHeapMb, peakRssMb: process.resourceUsage().maxRSS / 1_024,
      requests: adapter.requests, toolCalls, events,
    }
  } finally {
    releaseResident?.()
    try { await stopObserving() } finally { await host.stop() }
  }
}

assertBuiltBenchmarkRuntime(import.meta.url, Object.fromEntries([
  '@redspark/rsh-native-headless/native', '@redspark/rsh-session/native', '@redspark/rsh-llm/native',
  '@redspark/rsh-native-tools/native', '@redspark/rsh-session-persistence-jsonl/native',
].map(name => [name, import.meta.resolve(name)])))
const [root, scenario] = process.argv.slice(2)
if (root === undefined || scenario === undefined || !['seed', 'request-history', 'tool-continuation'].includes(scenario)) {
  throw new Error('usage: agent-continuation.worker.js <root> <seed|request-history|tool-continuation>')
}
if (scenario === 'seed') {
  await seed(root)
  process.stdout.write(JSON.stringify({ seeded: true }) + '\n')
} else {
  process.stdout.write(JSON.stringify(await measure(root, scenario)) + '\n')
}
