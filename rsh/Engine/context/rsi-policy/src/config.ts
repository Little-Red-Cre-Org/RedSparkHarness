/**
 * Configuration parsing and defaults for `@redspark/rsh-rsi-policy`.
 *
 * @module @redspark/rsh-rsi-policy/config
 */

import { resolve } from 'node:path'
import { resolveRshHome } from '@redspark/rsh-home-paths'
import { z } from 'zod'
import {
  DEFAULT_MAX_EXPERIENCE_BYTES,
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_POLICY_BYTES,
} from './types.ts'

const configSchema = z.object({
  enabled: z.boolean().default(false),
  rshHome: z.string().min(1).optional(),
  registryPath: z.string().min(1).optional(),
  trustedStoreRoots: z.array(z.string().min(1)).optional(),
  maxManifestBytes: z.number().int().min(1024).max(1_048_576).optional(),
  maxPolicyBytes: z.number().int().min(512).max(1_048_576).optional(),
  maxExperienceBytes: z.number().int().min(512).max(1_048_576).optional(),
}).strict()

/** Normalized runtime settings for read-only RSI policy resolution. */
export interface ResolvedRsiPolicyConfig {
  readonly enabled: boolean
  readonly rshHome: string
  readonly registryPath: string | undefined
  readonly trustedStoreRoots: readonly string[]
  readonly maxManifestBytes: number
  readonly maxPolicyBytes: number
  readonly maxExperienceBytes: number
}

/**
 * Validate and normalize profile configuration for `@redspark/rsh-rsi-policy`.
 * Defaults `enabled` to `false` so policy loading is strictly opt-in.
 * @param input - raw plugin installation configuration from `rsh.profile.json` or patch overlays.
 * @returns immutable normalized settings.
 */
export function parseRsiPolicyConfig(input?: unknown): ResolvedRsiPolicyConfig {
  const parsed = configSchema.parse(input ?? {})
  const rshHome = resolveRshHome(parsed.rshHome)
  const trustedStoreRoots = (parsed.trustedStoreRoots ?? []).map(root => resolve(root))
  return Object.freeze({
    enabled: parsed.enabled,
    rshHome,
    registryPath: parsed.registryPath === undefined ? undefined : resolve(parsed.registryPath),
    trustedStoreRoots: Object.freeze(trustedStoreRoots),
    maxManifestBytes: parsed.maxManifestBytes ?? DEFAULT_MAX_MANIFEST_BYTES,
    maxPolicyBytes: parsed.maxPolicyBytes ?? DEFAULT_MAX_POLICY_BYTES,
    maxExperienceBytes: parsed.maxExperienceBytes ?? DEFAULT_MAX_EXPERIENCE_BYTES,
  })
}
