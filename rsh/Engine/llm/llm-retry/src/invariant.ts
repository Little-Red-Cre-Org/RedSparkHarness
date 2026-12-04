/** Package-owned durable retry-event invariants. @module @redspark/rsh-llm-retry/invariant */

import type { SessionEvent } from '@redspark/rsh-session/native'
import type { LlmFailure } from '@redspark/rsh-llm/native'
import { MAX_TIMER_DELAY_MS } from '@redspark/rsh-timeout'
import type { InvariantFailure, NativeInvariantRegistry } from '@redspark/rsh-invariants/native'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import { providerForOpenStep } from './history.ts'
import type {} from './types.ts'

const PACKAGE_NAME = '@redspark/rsh-llm-retry'

/** Validate the complete provider-neutral failure payload at the durable boundary. */
function validateFailure(value: unknown, fail: InvariantFailure): asserts value is LlmFailure {
  if (typeof value !== 'object' || value === null) {
    fail('llm/retry failure must be an object')
  }
  const failure = value as Partial<LlmFailure>
  if (typeof failure.message !== 'string' || failure.message.length === 0) {
    fail('llm/retry failure.message must be a non-empty string')
  }
  if (typeof failure.code !== 'string' || failure.code.length === 0) {
    fail('llm/retry failure.code must be a non-empty string')
  }
  if (failure.status !== undefined
    && (!Number.isInteger(failure.status) || failure.status < 100 || failure.status > 599)) {
    fail('llm/retry failure.status must be an integer from 100 through 599 when present')
  }
  if (failure.providerRetryAfterMs !== undefined
    && (!Number.isFinite(failure.providerRetryAfterMs) || failure.providerRetryAfterMs <= 0)) {
    fail('llm/retry failure.providerRetryAfterMs must be a positive finite number when present')
  }
  if (failure.requestId !== undefined
    && (typeof failure.requestId !== 'string' || failure.requestId.length === 0)) {
    fail('llm/retry failure.requestId must be a non-empty string when present')
  }
}

/** Validate one retry record against the currently open request step. */
function validateRetry(
  history: readonly SessionEvent[],
  event: SessionEvent<'llm/retry'>,
  fail: InvariantFailure,
): void {
  const { retryId, turn, step, provider, mode, policyKey, retry, delayMs } = event.data
  if (typeof retryId !== 'string' || retryId.length === 0) {
    fail('llm/retry retryId must be a non-empty string')
  }
  const failure: unknown = event.data.failure
  validateFailure(failure, fail)
  if (!Number.isSafeInteger(retry) || retry < 1) {
    fail('llm/retry retry must be a positive safe integer')
  }
  if (typeof provider !== 'string' || provider.length === 0) {
    fail('llm/retry provider must be a non-empty string')
  }
  if (typeof policyKey !== 'string' || policyKey.length === 0) {
    fail('llm/retry policyKey must be a non-empty string')
  }
  switch (mode) {
    case 'normal': {
      const { maxRetries } = event.data
      if (!Number.isSafeInteger(maxRetries) || maxRetries < 1 || retry > maxRetries) {
        fail(`llm/retry retry ${retry} must not exceed a positive safe maxRetries ${maxRetries}`)
      }
      break
    }
    case 'always':
      if ('maxRetries' in event.data) fail('llm/retry always mode must omit maxRetries')
      break
    default:
      fail(`llm/retry mode must be normal or always, got ${String(mode)}`)
  }
  if (typeof delayMs !== 'number' || !Number.isFinite(delayMs)
    || delayMs < 0 || delayMs > MAX_TIMER_DELAY_MS) {
    fail(`llm/retry delayMs must be a finite number within 0..${MAX_TIMER_DELAY_MS}`)
  }

  const turnBoundary = history.findLast(prior =>
    prior.type === 'turn/start' || prior.type === 'turn/end')
  if (turnBoundary?.type !== 'turn/start') {
    fail('llm/retry must be appended inside an open turn')
  }
  if (turn !== turnBoundary.data.turn) {
    fail(`llm/retry names turn ${turn}, but the open turn is ${turnBoundary.data.turn}`)
  }

  const stepBoundary = history.findLast(prior =>
    prior.type === 'step/start' || prior.type === 'step/end')
  if (stepBoundary?.type !== 'step/start') {
    fail('llm/retry must be appended inside an open step')
  }
  if (step !== stepBoundary.data.step || turn !== stepBoundary.data.turn) {
    fail(`llm/retry names turn ${turn}/step ${step}, but the open step is ${stepBoundary.data.turn}/${stepBoundary.data.step}`)
  }
  const routedProvider = providerForOpenStep(history, turn, step)
  if (routedProvider !== provider) {
    fail(`llm/retry provider ${provider} does not match the failed request provider ${String(routedProvider)}`)
  }

  const priorPolicyRetry = history.findLast((prior): prior is SessionEvent<'llm/retry'> =>
    prior.type === 'llm/retry'
    && prior.data.turn === turn
    && prior.data.step === step
    && prior.data.provider === provider
    && prior.data.policyKey === policyKey)
  const expectedRetry = (priorPolicyRetry?.data.retry ?? 0) + 1
  if (retry !== expectedRetry) {
    fail(`llm/retry retry ${retry} must equal provider policy retry ${expectedRetry}`)
  }
  if (priorPolicyRetry !== undefined && priorPolicyRetry.data.retryId !== retryId) {
    fail('llm/retry must preserve retryId across one provider-policy chain')
  }
  if (priorPolicyRetry === undefined && history.some(prior =>
    (prior.type === 'llm/retry' || prior.type === 'llm/retry-started')
    && prior.data.retryId === retryId)) {
    fail(`llm/retry retryId ${JSON.stringify(retryId)} is already owned by another chain`)
  }
}

/** Validate one wait-complete transition against its scheduled attempt. */
function validateStarted(
  history: readonly SessionEvent[],
  event: SessionEvent<'llm/retry-started'>,
  fail: InvariantFailure,
): void {
  const { retryId, turn, step, retry } = event.data
  if (typeof retryId !== 'string' || retryId.length === 0) {
    fail('llm/retry-started retryId must be a non-empty string')
  }
  const scheduled = history.findLast((prior): prior is SessionEvent<'llm/retry'> =>
    prior.type === 'llm/retry' && prior.data.retryId === retryId && prior.data.retry === retry)
  if (scheduled === undefined) fail('llm/retry-started pairs no prior scheduled attempt')
  if (scheduled.data.turn !== turn || scheduled.data.step !== step) {
    fail('llm/retry-started turn/step must match its scheduled attempt')
  }
  if (history.some(prior => prior.type === 'llm/retry-started'
    && prior.data.retryId === retryId && prior.data.retry === retry)) {
    fail('llm/retry-started repeats one scheduled attempt')
  }
}

/**
 * Validate loaded retry attempts and correlate new retry facts with their accepted prefix.
 * @param invariants - selected Native diagnostics registry.
 * @param activeSessions - exact active Session owners.
 * @returns removal of owner observers and append guards.
 */
export function registerInvariant(
  invariants: NativeInvariantRegistry,
  activeSessions: NativeActiveSessionOperations,
): Promise<() => Promise<void>> {
  return invariants.register(PACKAGE_NAME, (host, fail) => {
    const watched = new Map<NativeActiveSessionOwner, () => void>()
    const attach = (owner: NativeActiveSessionOwner): void => {
      const session = owner.session
      if (watched.has(owner)) return
      // oxlint-disable-next-line typescript/no-deprecated -- Replay the resident prefix before enabling the append guard.
      const events = session.snapshotEvents()
      for (const [index, event] of events.entries()) {
        if (event.type === 'llm/retry') validateRetry(events.slice(0, index), event, fail)
        else if (event.type === 'llm/retry-started') validateStarted(events.slice(0, index), event, fail)
      }
      watched.set(owner, session.onBeforeAppend((event, prior) => {
        if (event.type === 'llm/retry') validateRetry(prior, event, fail)
        else if (event.type === 'llm/retry-started') validateStarted(prior, event, fail)
      }))
    }
    host.own(() => {
      for (const release of watched.values()) release()
      watched.clear()
    })
    host.own(activeSessions.onAttached((owner) => { attach(owner) }))
    host.own(activeSessions.onDetached((owner) => {
      watched.get(owner)?.()
      watched.delete(owner)
    }))
    for (const owner of activeSessions.owners()) attach(owner)
  })
}
