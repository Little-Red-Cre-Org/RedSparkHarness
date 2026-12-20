/**
 * Configuration parsing and defaults for `@redspark/rsh-task-evidence`.
 *
 * @module @redspark/rsh-task-evidence/config
 */

import { join, resolve } from 'node:path'
import { resolveRshHome } from '@redspark/rsh-home-paths'
import { z } from 'zod'
import { DEFAULT_MAX_EVIDENCE_METADATA_BYTES } from './types.ts'

const configSchema = z.object({
  enabled: z.boolean().default(false),
  rshHome: z.string().min(1).optional(),
  evidenceRoot: z.string().min(1).optional(),
  grantsPath: z.string().min(1).optional(),
  revocationsPath: z.string().min(1).optional(),
  assertionsDir: z.string().min(1).optional(),
  runsDir: z.string().min(1).optional(),
  maxMetadataBytes: z.number().int().min(1024).max(1_048_576).optional(),
}).strict()

/** Normalized runtime settings for explicitly authorized post-task evidence export. */
export interface ResolvedTaskEvidenceConfig {
  readonly enabled: boolean
  readonly rshHome: string
  readonly evidenceRoot: string
  readonly grantsPath: string
  readonly revocationsPath: string
  readonly assertionsDir: string
  readonly runsDir: string
  readonly maxMetadataBytes: number
}

/**
 * Validate and normalize profile configuration for `@redspark/rsh-task-evidence`.
 * Defaults `enabled` to `false` so post-task export never activates unrequested.
 * @param input - raw plugin installation configuration from `rsh.profile.json` or patch overlays.
 * @returns immutable normalized settings.
 */
export function parseTaskEvidenceConfig(input?: unknown): ResolvedTaskEvidenceConfig {
  const parsed = configSchema.parse(input ?? {})
  const rshHome = resolveRshHome(parsed.rshHome)
  const evidenceRoot = parsed.evidenceRoot === undefined
    ? join(rshHome, 'rsi', 'evidence')
    : resolve(parsed.evidenceRoot)
  const grantsPath = parsed.grantsPath === undefined
    ? join(evidenceRoot, 'grants.json')
    : resolve(parsed.grantsPath)
  const revocationsPath = parsed.revocationsPath === undefined
    ? join(evidenceRoot, 'revocations.json')
    : resolve(parsed.revocationsPath)
  const assertionsDir = parsed.assertionsDir === undefined
    ? join(evidenceRoot, 'assertions')
    : resolve(parsed.assertionsDir)
  const runsDir = parsed.runsDir === undefined
    ? join(evidenceRoot, 'runs')
    : resolve(parsed.runsDir)
  return Object.freeze({
    enabled: parsed.enabled,
    rshHome,
    evidenceRoot,
    grantsPath,
    revocationsPath,
    assertionsDir,
    runsDir,
    maxMetadataBytes: parsed.maxMetadataBytes ?? DEFAULT_MAX_EVIDENCE_METADATA_BYTES,
  })
}
