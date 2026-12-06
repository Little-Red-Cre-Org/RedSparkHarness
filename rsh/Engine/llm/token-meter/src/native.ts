/** Native token-meter Definition and Provider over the shared replay estimator. */
import type { EpochHeader, Session } from '@redspark/rsh-session/native'
import type { Message } from '@redspark/rsh-llm/native'
import { NativeScope, type NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-native-model-execution/native'
import type {} from '@redspark/rsh-session-projection/native'
import type { TokenMeasurement } from './meter-types.ts'
import { ReplayTokenMeter } from './meter-core.ts'
import { registerTokenMeterProjections } from './register-projections.ts'

/** Durable replay metering without another Session writer. */
export interface NativeTokenMeterOperations {
  /** @param session - actual authoritative Session.
   * @param requestHeader - optional recorded envelope override.
   * @returns detached measurement distinguishing provider and estimated baselines.
   */
  measure(session: Session, requestHeader?: EpochHeader): TokenMeasurement
  /**
   * @param message - model-visible message.
   * @returns fixed-heuristic content and framing tokens.
   */
  estimateMessage(message: Message): number
}

const publishedMeters = new WeakMap<NativeScope, NativeTokenMeterOperations>()

/**
 * Publish the token meter visible to the current Host scope.
 * @param scope - Provider installation scope.
 * @param meter - current read-only meter.
 * @returns removal of this exact publication.
 */
export function publishNativeTokenMeter(scope: NativeScope, meter: NativeTokenMeterOperations): () => void {
  publishedMeters.set(scope, meter)
  return () => { if (publishedMeters.get(scope) === meter) publishedMeters.delete(scope) }
}

/**
 * Read the nearest published token meter.
 * @param scope - Agent or installation scope.
 * @returns the current meter, or `undefined` when this scope has none.
 */
export function nativeTokenMeterProvider(scope: NativeScope): NativeTokenMeterOperations | undefined {
  for (let current: NativeScope | undefined = scope; current !== undefined; current = current.parent) {
    const meter = publishedMeters.get(current)
    if (meter !== undefined) return meter
  }
  return undefined
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices { tokenMeter: NativeTokenMeterOperations }
}

/** Install one read-only replay estimator over the selected model's request pricing. */
export const plugin: NativePlugin = {
  apiVersion: 1, name: '@redspark/rsh-token-meter', targets: ['host'],
  requires: ['model'], optional: ['sessionProjections'], provides: ['tokenMeter'],
  resolve(input) {
    if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input) || Object.keys(input).length !== 0)) {
      throw new Error('token-meter: native configuration must be empty')
    }
    return (context) => {
      const model = context.require('model')
      const projections = context.optional('sessionProjections')
      if (projections !== undefined) context.own(registerTokenMeterProjections(projections))
      const meter = new ReplayTokenMeter({ imageRequestPricing: (provider, id) => model.imageRequestPricing?.(provider, id) })
      context.effect(publishNativeTokenMeter(context.scope, meter))
      context.provide('tokenMeter', meter)
    }
  },
}

export type { TokenMeasurement, TokenMeasurementBaseline } from './meter-types.ts'

export { deriveContextPressure } from './usage-projection.ts'
export { estimateContent, estimateMessage, estimateToolsTokens, ROLE_OVERHEAD } from './estimate.ts'
