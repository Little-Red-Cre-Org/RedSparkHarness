import { describe, expect, it } from 'vitest'
import type { NativeRalphConfig } from '../src/native.ts'
import { resolveNativeRalphConfig } from '../src/native.ts'
import { readRunResult, renderRoundFailure, resolveMaxRounds, stopReasonError } from '../src/runtime.ts'

const CONTINUE = {
  status: 'continue',
  summary: 'Implemented the first slice.',
  evidence: ['Focused tests pass.'],
  nextSteps: ['Implement the second slice.'],
  blocker: '',
}

const COMPLETE = {
  status: 'complete',
  summary: 'The objective is complete.',
  evidence: ['All required gates pass.'],
  nextSteps: [],
  blocker: '',
}

const BLOCKED = {
  status: 'blocked',
  summary: 'No local work can progress.',
  evidence: ['The required remote service is unavailable.'],
  nextSteps: ['Retry after service recovery.'],
  blocker: 'The required remote service is unavailable.',
}

describe('Ralph workflow results', () => {
  it('preserves each valid terminal report', () => {
    const complete = { status: 'complete', roundsStarted: 1, report: COMPLETE }
    const blocked = { status: 'blocked', roundsStarted: 1, report: BLOCKED }
    const limit = { status: 'budget-limited', roundsStarted: 2, report: CONTINUE }
    expect(readRunResult(complete, 2, 16_384)).toEqual(complete)
    expect(readRunResult(blocked, 2, 16_384)).toEqual(blocked)
    expect(readRunResult(limit, 2, 16_384)).toEqual(limit)
    const failure = readRunResult({ status: 'round-failed', roundsStarted: 2, lastReport: CONTINUE }, 2, 16_384)
    if (failure.status !== 'round-failed') throw new Error('Expected a child failure')
    expect(renderRoundFailure(failure, 16_384)).toContain(CONTINUE.summary)
  })

  it('rejects invalid reports before returning a model-visible result', () => {
    const cases: { value: unknown; message: string; config?: Partial<NativeRalphConfig> }[] = [
      { value: null, message: 'malformed terminal result' },
      { value: { status: 'complete', roundsStarted: 0, report: COMPLETE }, message: 'malformed terminal result' },
      { value: { status: 'complete', roundsStarted: 3, report: COMPLETE }, message: 'malformed terminal result', config: { maxRounds: 2 } },
      { value: { status: 'mystery', roundsStarted: 1, report: COMPLETE }, message: 'unknown terminal status' },
      { value: { status: 'budget-limited', roundsStarted: 1, report: CONTINUE }, message: 'before the round limit', config: { maxRounds: 2 } },
      { value: { status: 'complete', roundsStarted: 1, report: null }, message: 'malformed round report' },
      { value: { status: 'complete', roundsStarted: 1, report: COMPLETE, extra: true }, message: 'malformed terminal result' },
      { value: { status: 'blocked', roundsStarted: 1, report: BLOCKED, extra: true }, message: 'malformed terminal result' },
      { value: { status: 'budget-limited', roundsStarted: 1, report: CONTINUE, extra: true }, message: 'malformed terminal result', config: { maxRounds: 1 } },
      { value: { status: 'complete', roundsStarted: 1, report: { ...COMPLETE, status: 'continue' } }, message: 'malformed round report' },
      { value: { status: 'budget-limited', roundsStarted: 1, report: { ...CONTINUE, nextSteps: [] } }, message: 'invalid continuing report', config: { maxRounds: 1 } },
      { value: { status: 'complete', roundsStarted: 1, report: { ...COMPLETE, evidence: [] } }, message: 'invalid completion report' },
      { value: { status: 'blocked', roundsStarted: 1, report: { ...BLOCKED, blocker: '' } }, message: 'invalid blocked report' },
      { value: { status: 'complete', roundsStarted: 1, report: { ...COMPLETE, summary: 'x'.repeat(500) } }, message: 'oversized handoff', config: { maxHandoffChars: 100 } },
      { value: { status: 'round-failed', roundsStarted: 1 }, message: 'malformed terminal result' },
      { value: { status: 'round-failed', roundsStarted: 1, lastReport: CONTINUE }, message: 'invalid first-round failure' },
      { value: { status: 'round-failed', roundsStarted: 2, lastReport: null }, message: 'without its last handoff', config: { maxRounds: 2 } },
      { value: { status: 'round-failed', roundsStarted: 2, lastReport: { ...CONTINUE, nextSteps: [] } }, message: 'invalid continuing report', config: { maxRounds: 2 } },
    ]
    for (const { value, message, config } of cases) {
      expect(() => readRunResult(value, config?.maxRounds ?? 256, config?.maxHandoffChars ?? 16_384)).toThrow(message)
    }
  })

  it('uses explicit provider names and a bounded round ceiling', () => {
    const routes = { workflowProvider: 'worker-thread', subagentProvider: 'spawn' }
    expect(resolveNativeRalphConfig(routes)).toMatchObject({ ...routes, maxRounds: 256 })
    expect(() => resolveNativeRalphConfig({ ...routes, workflowProvider: ' worker-thread' })).toThrow(/normalized/)
    expect(() => resolveNativeRalphConfig({ ...routes, maxRounds: 0 })).toThrow()
    expect(resolveMaxRounds(undefined, 8)).toBe(8)
    expect(() => resolveMaxRounds(9, 8)).toThrow()
  })

  it('preserves cancellation and execution error messages', () => {
    expect(stopReasonError({ stopReason: 'cancelled', value: null, agentsStarted: 0, error: 'parent interrupted' })).toContain('parent interrupted')
    expect(stopReasonError({ stopReason: 'error', value: null, agentsStarted: 0, error: 'child failed' })).toContain('child failed')
  })
})
