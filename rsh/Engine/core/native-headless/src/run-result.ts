/** Process-local delivery facts observed by the one-shot Headless CLI. */
import type { NativeCliExit } from '@redspark/rsh-native-runtime'
import type { SessionEvent, SessionId } from '@redspark/rsh-session/native'
import type { HeadlessDelivery, undeliveredOutputs } from './delivery.ts'
import type { EvidenceObservation, ReviewEvidenceCheck, ReviewFailure } from './intermediate-review.ts'
import type { DeliveryCheckResult } from './delivery-checks.ts'

type AgentEndReason = 'completed' | 'aborted' | 'blocked' | 'error' | 'max-tokens' | 'interrupted'
type ReviewStatus =
  | { status: 'skipped' | 'passed' }
  | ({ status: 'failed'; phase: 'preflight' | 'delivery' } & ReviewFailure)

const agentEndReasons: ReadonlySet<string> = new Set<AgentEndReason>([
  'completed', 'aborted', 'blocked', 'error', 'max-tokens', 'interrupted',
])

/** Accumulate known run facts for the CLI exit reporter without retaining model or error text. */
export class HeadlessRunReport {
  private sessionId: SessionId | undefined
  private turn: number | undefined
  private agentEnd: { turn: number; reason: string } | undefined
  private readonly agentEnds: { turn: number; reason: string }[] = []
  agentExitCode?: number
  runMs?: number
  additionalRootProcesses?: 'completed' | 'failed'
  outputFailures?: ReturnType<typeof undeliveredOutputs>
  reviewEvidence: readonly EvidenceObservation[] | undefined
  readonly reviewAttempts: Extract<ReviewEvidenceCheck, { phase: 'delivery' }>[] = []
  review: ReviewStatus = { status: 'skipped' }
  readonly checkAttempts: (DeliveryCheckResult & { attempt: number })[] = []
  readonly repairs: { elapsedMs?: number }[] = []

  constructor(private readonly delivery: HeadlessDelivery) {}

  /**
   * Observe the current invocation's admitted turn and end, excluding restored historical closers.
   * @param id - exact root Session ID for the observed event.
   * @param event - accepted Session event.
   */
  observe(id: SessionId, event: SessionEvent): void {
    if (event.type === 'turn/start') {
      this.sessionId = id
      this.turn = event.data.turn
      this.agentEnd = undefined
    } else if (event.type === 'turn/end' && event.data.turn === this.turn && agentEndReasons.has(event.data.reason.kind)) {
      this.agentEnd = { turn: event.data.turn, reason: event.data.reason.kind }
      this.agentEnds.push(this.agentEnd)
    }
  }

  /**
   * Render the terminal record using the CLI's selected process exit status.
   * @param exit - launcher-observed exit, timing and cleanup facts.
   * @returns the JSON record without a trailing newline.
   */
  serialize(exit: NativeCliExit): string {
    const interrupted = exit.signal !== undefined || this.agentEnd?.reason === 'aborted' || this.agentEnd?.reason === 'interrupted'
    const failures = this.outputFailures
    const requiredOutputs = this.delivery.requiredOutputPaths.length === 0 ? undefined : {
      status: failures === undefined ? 'skipped' : failures.length === 0 ? 'passed' : 'failed',
      paths: this.delivery.requiredOutputPaths,
      ...failures?.length ? { failures } : {},
    }
    const intermediateReview = this.delivery.intermediateReview === undefined ? undefined
      : { path: this.delivery.intermediateReview.reportPath, ...this.review, evidence: this.reviewEvidence,
        ...this.reviewAttempts.length === 0 ? {} : {
          attempts: this.reviewAttempts, repairCount: this.repairs.length, repairs: this.repairs, agentEnds: this.agentEnds,
        } }
    return JSON.stringify({
      code: 'HEADLESS_RUN_RESULT', version: 1,
      exitCode: exit.exitCode, outcome: interrupted ? 'interrupted' : exit.exitCode === 0 ? 'success' : 'failure',
      sessionId: this.sessionId, agentEnd: this.agentEnd, agentExitCode: this.agentExitCode,
      signal: exit.signal, exception: exit.exception,
      cleanup: { host: exit.cleanup, additionalRootProcesses: this.additionalRootProcesses },
      timingMs: { total: exit.elapsedMs, run: this.runMs, shutdown: exit.shutdownMs },
      requiredOutputs, intermediateReview,
      ...this.delivery.deliveryChecks.length === 0 ? {} : {
        deliveryChecks: { attempts: this.checkAttempts, repairCount: this.repairs.length,
          repairs: this.repairs, agentEnds: this.agentEnds },
      },
    })
  }
}
