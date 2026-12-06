/**
 * Native compaction Provider: automatic step-boundary pressure compaction
 * through each active Session owner's pre-step admission, and explicit idle
 * compaction for `/compact`, with a durable transaction bracket around the replaced span.
 *
 * @module @redspark/rsh-compaction-basic/native
 */

import { ManualCompactionError, publishNativeCompactionProvider } from '@redspark/rsh-compaction/native'
import type {
  CompactionResult, CompactionTrigger, NativeCompactionOperations, NativeCompactionOwner,
} from '@redspark/rsh-compaction/native'
import type { CommandId } from '@redspark/rsh-commands/brand'
import type { NativePlugin, NativeScope } from '@redspark/rsh-native-runtime'
import type { NativeModel } from '@redspark/rsh-native-model-execution'
import type { NativeModelExecution, NativeModelRecoveryRequest } from '@redspark/rsh-native-model-execution'
import type {} from '@redspark/rsh-native-model-execution/native'
import { CONTEXT_WINDOW_EXCEEDED_CODE } from '@redspark/rsh-llm/native'
import type { Session } from '@redspark/rsh-session/native'
import type {
  NativeActiveSessionOperations, NativeActiveSessionOwner, NativeStepAdmissionHook,
} from '@redspark/rsh-native-session-execution'
import type { NativeTokenMeterOperations } from '@redspark/rsh-token-meter/native'
import type { NativeToolResultPrunerOperations } from '@redspark/rsh-compaction-tool-result-pruner/native'
import { resolveConfig, resolveTargetPolicy } from './config.ts'
import {
  compactForStepPressure, compactForTrigger, compactIdleSurface, compactTurnRegion, routedTarget, summarizeConversation,
} from './policy.ts'
import type { RegionDependencies } from './region.ts'
import type { BasicCompactionConfig, ResolvedConfig } from './types.ts'

export type {
  BasicCompactionConfig,
  CompactionPolicyConfig,
  ModelCompactPolicyConfig,
  ResolvedCompactSpec,
  ResolvedConfig,
  ResolvedRetention,
  ResolvedTargetPolicy,
} from './types.ts'

/** Default ascending pre-step admission priority of automatic pressure compaction. */
const DEFAULT_ADMISSION_ORDER = 100

/** Native installation config: the shared backend policy plus the admission priority. */
export interface NativeBasicCompactionConfig extends BasicCompactionConfig {
  /** Finite ascending pre-step admission priority; lower values compact before later hooks. Defaults to `100`. */
  admissionOrder?: number
}

/** Validated native configuration. */
export interface ResolvedNativeBasicCompactionConfig {
  readonly compaction: ResolvedConfig
  readonly admissionOrder: number
}

/**
 * Validate native compaction configuration.
 * @param input - raw installation config.
 * @returns the resolved backend policy and admission priority.
 * @throws when the input is not a plain object, a key is unknown, or a value is invalid.
 */
export function resolveNativeBasicCompactionConfig(input: unknown): ResolvedNativeBasicCompactionConfig {
  if (input === undefined) return { compaction: resolveConfig(), admissionOrder: DEFAULT_ADMISSION_ORDER }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('compaction-basic: native configuration must be an object')
  }
  const { admissionOrder = DEFAULT_ADMISSION_ORDER, ...policy } = input as NativeBasicCompactionConfig
  if (typeof admissionOrder !== 'number' || !Number.isFinite(admissionOrder)) {
    throw new Error('BasicCompactionConfig: admissionOrder must be a finite number')
  }
  return { compaction: resolveConfig(policy), admissionOrder }
}

/** Native services the Provider reads. */
export interface NativeBasicCompactionServices {
  readonly model: NativeModel
  readonly modelExecution?: NativeModelExecution | undefined
  readonly tokenMeter: NativeTokenMeterOperations
  readonly activeSessions: NativeActiveSessionOperations
  readonly toolResultPruner?: NativeToolResultPrunerOperations | undefined
}

/**
 * Native compaction Provider. It never opens turns or Session writers: every
 * append goes through the supplied owner, and automatic compaction runs only
 * inside the Program's own pre-step admission.
 */
export class NativeBasicCompaction implements NativeCompactionOperations {
  private readonly warnedPressureConfigTargets = new Set<string>()
  private readonly hooks = new Map<NativeActiveSessionOwner, () => Promise<void>>()
  private readonly exemptions = new Set<NativeScope>()
  private readonly overflowRetries = new WeakMap<Session, { turn: number; step: number; retries: number }>()
  private readonly pressureHolds = new WeakMap<Session, number>()
  private readonly pressureShutdown = new AbortController()
  private readonly pressureInflight = new Set<Promise<unknown>>()

  /**
   * @param services - selected model, token meter, active owners and optional pruner.
   * @param config - resolved backend policy and admission priority.
   */
  constructor(
    private readonly services: NativeBasicCompactionServices,
    private readonly config: ResolvedNativeBasicCompactionConfig,
  ) {}

  /**
   * Register automatic pressure compaction on every current and future active owner.
   * @returns removal of lifecycle observers after accepted callbacks and hooks drain.
   */
  attach(): () => Promise<void> {
    const { activeSessions } = this.services
    const recoveryLifetime = new AbortController()
    const recoveries = new Set<Promise<unknown>>()
    let closing = false
    const installHook = (owner: NativeActiveSessionOwner): void => {
      if (this.hooks.has(owner)) return
      this.hooks.set(owner, owner.beforeStep(this.admission(owner), this.config.admissionOrder))
    }
    const releases = [
      activeSessions.onAttached((owner) => {
        installHook(owner)
        return Promise.resolve()
      }),
      activeSessions.onDetached(async (owner) => {
        const release = this.hooks.get(owner)
        await release?.()
        if (this.hooks.get(owner) === release) this.hooks.delete(owner)
      }),
    ]
    for (const owner of activeSessions.owners()) installHook(owner)
    const removeRecovery = this.config.compaction.auto ? this.services.modelExecution?.onRecovery(async (request, next) => {
      if (closing) return undefined
      if (request.signal.aborted || request.failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE) return next()
      const owner = activeSessions.owners().find(candidate => candidate.session === request.session)
      const target = routedTarget(request.session)
      if (owner === undefined || target === undefined) return undefined
      const state = this.overflowRetries.get(request.session)
      const retries = state?.turn === request.turn && state.step === request.step ? state.retries : 0
      const policy = resolveTargetPolicy(this.config.compaction, target)
      if (retries >= policy.maxOverflowRetries) return undefined

      const generation = request.session.surface.replaceGeneration
      const signal = AbortSignal.any([request.signal, recoveryLifetime.signal])
      const operation = this.recoverOverflow(request, owner, retries, generation, signal)
      const tracked = operation.finally(() => recoveries.delete(tracked))
      recoveries.add(tracked)
      return tracked
    }) : undefined
    return async () => {
      closing = true
      recoveryLifetime.abort(new Error('compaction-basic: native Provider disposed'))
      this.pressureShutdown.abort(new Error('compaction-basic: native Provider disposed'))
      const pressure = [...this.pressureInflight]
      removeRecovery?.()
      const observers = await Promise.allSettled(releases.map(async (release) => { await release() }))
      const hooks = await Promise.allSettled([...this.hooks.values()].map(async (release) => { await release() }))
      const recoveryResults = await Promise.allSettled([...recoveries])
      const pressureResults = await Promise.allSettled(pressure)
      this.hooks.clear()
      const failures = [...observers, ...hooks, ...recoveryResults, ...pressureResults]
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failures.length > 0) {
        throw new AggregateError(failures.map(failure => failure.reason as unknown), 'compaction-basic: hook cleanup failed')
      }
    }
  }

  private async recoverOverflow(
    request: NativeModelRecoveryRequest,
    owner: NativeActiveSessionOwner,
    retries: number,
    generation: number,
    signal: AbortSignal,
  ): Promise<{ readonly kind: 'retry' } | undefined> {
    try {
      const result = await this.compactIfNeeded(owner, 'context-overflow', signal)
      signal.throwIfAborted()
      if (request.session.surface.replaceGeneration <= generation) return undefined
      this.overflowRetries.set(request.session, { turn: request.turn, step: request.step, retries: retries + 1 })
      if (result !== null) {
        console.info(`compaction (context overflow recovery): shadowed ${result.shadowedSeqs.length} surface nodes `
          + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`)
      }
      return { kind: 'retry' }
    } catch (error: unknown) {
      if (signal.aborted) return undefined
      if (request.session.surface.replaceGeneration > generation) {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`compaction-basic: context-overflow compaction failed after durable surface progress: ${message}; retrying from the replacement surface`)
        this.overflowRetries.set(request.session, { turn: request.turn, step: request.step, retries: retries + 1 })
        return { kind: 'retry' }
      }
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`compaction-basic: context-overflow compaction failed: ${message}; preserving the original request error`)
      return undefined
    }
  }

  /** @inheritdoc */
  exempt(scope: NativeScope): () => void {
    this.exemptions.add(scope)
    return () => { this.exemptions.delete(scope) }
  }

  /** @inheritdoc */
  holdAutomaticPressure(session: Session): () => void {
    this.pressureHolds.set(session, (this.pressureHolds.get(session) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const remaining = (this.pressureHolds.get(session) ?? 0) - 1
      if (remaining <= 0) this.pressureHolds.delete(session)
      else this.pressureHolds.set(session, remaining)
    }
  }

  /** @inheritdoc */
  async stepPressure(owner: NativeCompactionOwner, signal: AbortSignal): Promise<CompactionResult | null> {
    const effective = AbortSignal.any([signal, this.pressureShutdown.signal])
    const operation = this.runStepPressure(owner, effective)
    this.pressureInflight.add(operation)
    try { return await operation }
    finally { this.pressureInflight.delete(operation) }
  }

  private runStepPressure(owner: NativeCompactionOwner, signal: AbortSignal): Promise<CompactionResult | null> {
    if (!this.config.compaction.auto || this.exempted(owner) || signal.aborted) return Promise.resolve(null)
    return compactForStepPressure(
      () => this.compactIfNeeded(owner, 'pressure', signal),
      signal,
      this.warnedPressureConfigTargets,
      (message) => {
        if (this.pressureShutdown.signal.aborted) return
        console.warn(`compaction-basic: ${message}`)
      },
    )
  }

  /** @inheritdoc */
  async compactIfNeeded(owner: NativeCompactionOwner, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null> {
    if (this.exempted(owner)) return null
    const { model, tokenMeter, toolResultPruner } = this.services
    return compactForTrigger(this.config.compaction, {
      session: owner.session,
      meter: tokenMeter,
      prune: toolResultPruner === undefined ? undefined : () => { toolResultPruner.pruneSession(owner) },
      contextWindow: async (target, abort) => {
        if (model.resolveModel !== undefined) {
          return (await model.resolveModel(target.provider, target.model, abort)).context?.contextWindow
        }
        const recorded = owner.session.requestContext()
        return recorded?.provider === target.provider && recorded.model === target.model ? recorded.contextWindow : undefined
      },
      compactRegion: (start, end, abort) => compactTurnRegion(this.regionDependencies(), owner, start, end, owner, abort),
    }, trigger, signal)
  }

  /** @inheritdoc */
  async compactNow(owner: NativeCompactionOwner, signal: AbortSignal, sourceCommandId?: CommandId): Promise<CompactionResult | null> {
    signal.throwIfAborted()
    if (this.exempted(owner)) return null
    if (!owner.writerAvailable) {
      throw new ManualCompactionError('busy', 'manual compaction requires the live Session writer')
    }
    return compactIdleSurface(this.regionDependencies(), owner, owner, () => owner.flush(), signal, sourceCommandId)
  }

  /** Compact before the remaining admission chain; failures warn once per target and never block the step. */
  private exempted(owner: NativeCompactionOwner): boolean {
    const scope = (owner as NativeCompactionOwner & { readonly agent?: { readonly scope: NativeScope } }).agent?.scope
    if (scope === undefined) return false
    for (const exempt of this.exemptions) if (exempt.contains(scope)) return true
    return false
  }

  private admission(owner: NativeActiveSessionOwner): NativeStepAdmissionHook {
    return async (context, next) => {
      if (this.exempted(owner) || this.pressureHolds.has(owner.session)) return await next()
      const effective = AbortSignal.any([context.signal, this.pressureShutdown.signal])
      await compactForStepPressure(
        () => this.compactIfNeeded(owner, 'pressure', effective),
        effective,
        this.warnedPressureConfigTargets,
        (message) => { console.warn(`compaction-basic: ${message}`) },
      )
      return await next()
    }
  }

  /** Bind the selected meter and model stream for one transaction. */
  private regionDependencies(): RegionDependencies<NativeCompactionOwner> {
    const { model, tokenMeter } = this.services
    return {
      meter: tokenMeter,
      summarize: (input, owner, signal) =>
        summarizeConversation(this.config.compaction, options => model.stream(options), input, { session: owner.session }, signal),
    }
  }
}

/** Install the native compaction Provider over the selected model and token meter. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-compaction-basic', targets: ['host'],
  requires: ['model', 'tokenMeter', 'activeSessions'], optional: ['modelExecution', 'toolResultPruner'], provides: ['compaction'],
  resolve(input) {
    const config = resolveNativeBasicCompactionConfig(input)
    return (context) => {
      const engine = new NativeBasicCompaction({
        model: context.require('model'),
        modelExecution: context.optional('modelExecution'),
        tokenMeter: context.require('tokenMeter'),
        activeSessions: context.require('activeSessions'),
        toolResultPruner: context.optional('toolResultPruner'),
      }, config)
      if (config.compaction.auto) context.effect(engine.attach())
      context.effect(publishNativeCompactionProvider(context.scope, engine))
      context.provide('compaction', engine)
    }
  },
}
