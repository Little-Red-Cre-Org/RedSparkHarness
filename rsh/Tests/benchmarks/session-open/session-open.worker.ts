/** Isolated worker for cold Session phase, first-history, and Agent-resume benchmarks. */

import { performance } from 'node:perf_hooks'
import { scheduler } from 'node:timers/promises'
import { agentPresetProjectionDefinition } from '@redspark/rsh-agent-presets'
import { turnBoundaryProjectionDefinition } from '@redspark/rsh-native-agent/turn-boundary'
import { interruptedTurnClosers, Session, SessionId, SessionLogOffset } from '@redspark/rsh-session/native'
import { NativeSessionProjectionRegistry } from '@redspark/rsh-session-projection/native'
import { sessionStatsProjectionDefinition } from '@redspark/rsh-session-stats'
import { registerSessionTitleProjections } from '@redspark/rsh-session-title'
import { turnOutlineProjectionDefinition } from '@redspark/rsh-session-turn-outline'
import { registerTokenMeterProjections } from '@redspark/rsh-token-meter'
import { readNativeSessionHistory } from '@redspark/rsh-native-session-execution/read-history'
import { JsonlSessionBackend } from '@redspark/rsh-session-persistence-jsonl/native'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { BENCHMARK_ROUTE, startBenchmarkHost } from '../agent-continuation/native-host.ts'
import { SYNTHETIC_SESSION_CWD, SYNTHETIC_SESSION_ID } from './session-open.constants.ts'

/** Worker scenario selected by the parent benchmark. */
export type SessionOpenBenchmarkScenario =
  | 'phase-migrate'
  | 'phase-steady'
  | 'first-history'
  | 'agent-resume'

/** One post-GC process memory observation. */
export interface BenchmarkMemorySnapshot {
  readonly heapUsedMb: number
  readonly externalMb: number
  readonly arrayBuffersMb: number
  readonly rssMb: number
  readonly peakRssMb: number
}

/** Memory retained by one benchmark endpoint relative to its initialized Host. */
export interface BenchmarkMemoryDelta {
  readonly heapUsedMb: number
  readonly externalMb: number
  readonly arrayBuffersMb: number
  readonly rssMb: number
}

/** Timings and memory emitted by one isolated scenario. */
export interface SessionOpenWorkerReport {
  readonly scenario: SessionOpenBenchmarkScenario
  readonly totalMs: number
  readonly phases?: {
    readonly openMs: number
    readonly readMs: number
    readonly sessionRestoreMs: number
    readonly projectionMs: number
  }
  readonly cpuUserMs: number
  readonly cpuSystemMs: number
  readonly events: number
  readonly beforeGc: BenchmarkMemorySnapshot
  readonly afterGc: BenchmarkMemorySnapshot
  readonly retained: BenchmarkMemoryDelta
}

function megabytes(bytes: number): number {
  return Math.round(bytes / 104_857.6) / 10
}

function memorySnapshot(): BenchmarkMemorySnapshot {
  const memory = process.memoryUsage()
  return {
    heapUsedMb: megabytes(memory.heapUsed),
    externalMb: megabytes(memory.external),
    arrayBuffersMb: megabytes(memory.arrayBuffers),
    rssMb: megabytes(memory.rss),
    peakRssMb: Math.round(process.resourceUsage().maxRSS / 102.4) / 10,
  }
}

async function collectGarbage(): Promise<BenchmarkMemorySnapshot> {
  const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc
  if (gc === undefined) throw new Error('Session opening benchmark requires --expose-gc')
  gc()
  await scheduler.yield()
  gc()
  return memorySnapshot()
}

function memoryDelta(
  before: BenchmarkMemorySnapshot,
  after: BenchmarkMemorySnapshot,
): BenchmarkMemoryDelta {
  return {
    heapUsedMb: Math.round((after.heapUsedMb - before.heapUsedMb) * 10) / 10,
    externalMb: Math.round((after.externalMb - before.externalMb) * 10) / 10,
    arrayBuffersMb: Math.round((after.arrayBuffersMb - before.arrayBuffersMb) * 10) / 10,
    rssMb: Math.round((after.rssMb - before.rssMb) * 10) / 10,
  }
}

/** Owns the initialized reader and the endpoint retained through the final GC sample. */
class SessionBenchmarkHost {
  private retained: unknown

  private constructor(
    private readonly storage: JsonlSessionBackend,
    private readonly projections: NativeSessionProjectionRegistry,
    private readonly scenario: SessionOpenBenchmarkScenario,
    private readonly program: Awaited<ReturnType<typeof startBenchmarkHost>> | undefined,
  ) {}

  static async create(root: string, scenario: SessionOpenBenchmarkScenario): Promise<SessionBenchmarkHost> {
    const program = scenario === 'agent-resume' ? await startBenchmarkHost({
      cwd: SYNTHETIC_SESSION_CWD, root,
      model: {
        resolveModel: async (provider, id) => ({ provider, id, name: id }),
        async * stream() { throw new Error('Session opening benchmark cannot dispatch a model turn') },
      },
    }) : undefined
    const projections = new NativeSessionProjectionRegistry()
    projections.register(turnBoundaryProjectionDefinition)
    projections.register(agentPresetProjectionDefinition)
    registerSessionTitleProjections(projections)
    projections.register(sessionStatsProjectionDefinition)
    projections.register(turnOutlineProjectionDefinition)
    registerTokenMeterProjections(projections)
    return new SessionBenchmarkHost(new JsonlSessionBackend({ root, compression: 'zstd' }), projections, scenario, program)
  }

  async measure(): Promise<SessionOpenWorkerReport> {
    const beforeGc = await collectGarbage()
    const started = performance.now()
    const cpuStarted = process.cpuUsage()
    const measured = await this.runScenario()
    const totalMs = performance.now() - started
    const cpu = process.cpuUsage(cpuStarted)
    if (this.retained === undefined) throw new Error(`${this.scenario} did not retain its measured endpoint`)
    const afterGc = await collectGarbage()
    return {
      scenario: this.scenario,
      totalMs,
      ...measured.phases === undefined ? {} : { phases: measured.phases },
      cpuUserMs: cpu.user / 1_000,
      cpuSystemMs: cpu.system / 1_000,
      events: measured.events,
      beforeGc,
      afterGc,
      retained: memoryDelta(beforeGc, afterGc),
    }
  }

  async dispose(): Promise<void> {
    this.retained = undefined
    try { await this.program?.host.stop() } finally { await this.storage.close() }
  }

  private runScenario(): Promise<{
    readonly events: number
    readonly phases?: SessionOpenWorkerReport['phases']
  }> {
    switch (this.scenario) {
      case 'phase-migrate':
      case 'phase-steady':
        return this.measurePhases()
      case 'first-history':
        return this.measureFirstHistory()
      case 'agent-resume':
        return this.measureAgentResume()
    }
  }

  private async measurePhases(): Promise<{
    readonly events: number
    readonly phases: NonNullable<SessionOpenWorkerReport['phases']>
  }> {
    let phaseStarted = performance.now()
    const handle = await this.storage.open(SessionId(SYNTHETIC_SESSION_ID), 'read')
    const openMs = performance.now() - phaseStarted
    phaseStarted = performance.now()
    const read = await handle.read()
    await handle.close()
    const readMs = performance.now() - phaseStarted
    phaseStarted = performance.now()
    const events = [...read.events, ...interruptedTurnClosers(read.events)]
    const session = Session.fromRestore(handle.header.id, events, handle.header, handle.inheritedEventCount, read.eventState)
    const sessionRestoreMs = performance.now() - phaseStarted
    phaseStarted = performance.now()
    const projection = this.projections.observe({ session, header: session.header,
      inheritedEventCount: handle.inheritedEventCount, checkpoint: {}, events, baseSeq: SessionLogOffset(0) })
    const projectionMs = performance.now() - phaseStarted
    this.retained = { session, projection }
    return {
      events: session.seq,
      phases: { openMs, readMs, sessionRestoreMs, projectionMs },
    }
  }

  private async measureFirstHistory(): Promise<{ readonly events: number }> {
    const history = await readNativeSessionHistory(SessionId(SYNTHETIC_SESSION_ID), {
      active: { owners: () => [], owner: () => undefined },
      persistence: this.storage,
      maxHistoryEvents: 100_000,
      label: 'session opening benchmark',
      onCleanupFailure: () => {},
    }, new AbortController().signal)
    this.retained = history
    return { events: history.events.length }
  }

  private async measureAgentResume(): Promise<{ readonly events: number }> {
    if (this.program === undefined) throw new Error('Native Session benchmark requires a root executor')
    return this.program.rootExecution.maintenance({
      route: BENCHMARK_ROUTE, id: SessionId(SYNTHETIC_SESSION_ID), resume: true,
    }, async (owner) => {
      this.retained = { agent: owner.agent, session: owner.session }
      return { events: owner.session.seq }
    }, new AbortController().signal)
  }
}

assertBuiltBenchmarkRuntime(import.meta.url, {
  '@redspark/rsh-session-persistence-jsonl/native': import.meta.resolve('@redspark/rsh-session-persistence-jsonl/native'),
})

const [root, scenarioValue] = process.argv.slice(2)
const scenarios: readonly SessionOpenBenchmarkScenario[] = [
  'phase-migrate',
  'phase-steady',
  'first-history',
  'agent-resume',
]
if (root === undefined || !scenarios.includes(scenarioValue as SessionOpenBenchmarkScenario)) {
  throw new Error('usage: session-open.worker.js <root> <phase-migrate|phase-steady|first-history|agent-resume>')
}
const scenario = scenarioValue as SessionOpenBenchmarkScenario
const host = await SessionBenchmarkHost.create(root, scenario)
let report: SessionOpenWorkerReport
try {
  report = await host.measure()
} finally {
  await host.dispose()
}
process.stdout.write(`${JSON.stringify(report)}\n`)
