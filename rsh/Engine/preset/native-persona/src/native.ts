/** Persona prompt sections scoped to an Agent preset. */
import { z } from 'zod'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import {
  PERSONA_PREFIX_ORDER, PERSONA_PREFIX_SECTION, PERSONA_SUFFIX_ORDER, PERSONA_SUFFIX_SECTION,
} from '@redspark/rsh-native-prompt'
import type {} from '@redspark/rsh-native-prompt/native'

/** Profile persona templates and prompt policy. */
export interface PersonaConfig {
  /** Profile prefix rendered in the deployment persona slot. */
  readonly prefix: string
  /** Profile suffix rendered after first-party guidance. */
  readonly suffix?: string | undefined
  /** Render the prefix as the complete system prompt. */
  readonly complete?: boolean | undefined
  /** Include dynamic runtime-context snapshots in this scope. */
  readonly includeRuntimeContext?: boolean | undefined
}

/**
 * Validate a Native persona row.
 * @param input - untrusted profile fields.
 * @returns copied persona text and prompt behavior.
 */
export function resolveNativePersonaConfig(input: unknown): PersonaConfig {
  return z.object({
    prefix: z.string(),
    suffix: z.string().optional(),
    complete: z.boolean().optional(),
    includeRuntimeContext: z.boolean().optional(),
  }).strict().parse(input)
}

/** Host installer. The row requires the preset scope's prompt registry. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-native-persona',
  targets: ['host'],
  requires: ['promptSections'],
  provides: [],
  resolve(input) {
    const config = resolveNativePersonaConfig(input)
    return (context) => {
      const registry = context.require('promptSections')
      context.effect(registry.register({
        name: PERSONA_PREFIX_SECTION,
        order: PERSONA_PREFIX_ORDER,
        text: () => config.prefix,
        ...(config.complete === true ? { complete: true } : {}),
      }, context.scope))
      context.effect(registry.register({
        name: PERSONA_SUFFIX_SECTION,
        order: PERSONA_SUFFIX_ORDER,
        text: () => config.suffix ?? '',
      }, context.scope))
      if (config.includeRuntimeContext === false) context.effect(registry.suppressRuntimeContext(context.scope))
    }
  },
}
