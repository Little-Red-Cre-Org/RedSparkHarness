/**
 * Strict schemas and domain types for Stage-1 read-only RSI policy loading.
 *
 * @module @redspark/rsh-rsi-policy/types
 */

import type { SessionId } from '@redspark/rsh-session/native'
import { z } from 'zod'

/** Closed set of mutable policy fields permitted in Stage 1. */
export const RSI_MUTABLE_POLICY_FIELDS = [
  'checklist',
  'contextPreferences',
  'toolGuidance',
] as const

/** One Stage-1 mutable policy field name. */
export type RsiMutablePolicyField = typeof RSI_MUTABLE_POLICY_FIELDS[number]

/** Maximum manifest file size in bytes (64 KiB). */
export const DEFAULT_MAX_MANIFEST_BYTES = 65_536
/** Maximum policy snapshot file size in bytes (32 KiB). */
export const DEFAULT_MAX_POLICY_BYTES = 32_768
/** Maximum experience snapshot file size in bytes (32 KiB). */
export const DEFAULT_MAX_EXPERIENCE_BYTES = 32_768
/** Maximum registry/ref/revocation metadata file size in bytes (64 KiB). */
export const DEFAULT_MAX_METADATA_BYTES = 65_536

const HEX64 = /^[0-9a-f]{64}$/u
const GEN_ID = /^g[0-9]{4,}$/u
const WORKSPACE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u
const ISO_TIMESTAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-][0-9]{2}:[0-9]{2})$/u

/**
 * Count Unicode code points (scalar values), matching Python `len(str)` across BMP and non-BMP characters.
 * @param value - decoded UTF-8 string to measure.
 * @returns number of Unicode code points in `value`.
 */
export function unicodeCodePointLength(value: string): number {
  let count = 0
  for (const _ of value) count += 1
  return count
}

function boundedCodePointString(maxCodePoints: number, minCodePoints = 0) {
  return z.string().refine(
    (value) => {
      const len = unicodeCodePointLength(value)
      return len >= minCodePoints && len <= maxCodePoints
    },
    {
      message: minCodePoints > 0
        ? `String must be ${minCodePoints} to ${maxCodePoints} Unicode code points`
        : `String must be at most ${maxCodePoints} Unicode code points`,
    },
  )
}

/**
 * Validate a relative POSIX-style artifact or hint path without drive letters, backslashes, NULs, or dot segments.
 * @param value - candidate path string.
 * @param allowTrailingSlash - permit directory-style trailing `/` (for workspace priority prefixes only).
 * @returns true when `value` stays cleanly relative across POSIX and Windows path rules.
 */
export function isSafeRelativePath(value: string, allowTrailingSlash = false): boolean {
  if (value.length === 0 || unicodeCodePointLength(value) > 256 || /[\0\\]/u.test(value)) return false
  if (value.startsWith('/') || /^[A-Za-z]:/u.test(value)) return false
  const hasTrailingSlash = value.endsWith('/')
  if (hasTrailingSlash && !allowTrailingSlash) return false
  const trimmed = hasTrailingSlash ? value.slice(0, -1) : value
  if (trimmed.length === 0) return false
  return trimmed.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..')
}

const SafeRelativeFilePathSchema = z.string().refine(
  value => isSafeRelativePath(value, false),
  { message: 'Path must be a bounded relative POSIX file path without drive prefixes, backslashes, or dot segments' },
)

const SafeRelativePreferencePathSchema = z.string().refine(
  value => isSafeRelativePath(value, true),
  { message: 'Path must be a bounded relative POSIX path without drive prefixes, backslashes, or dot segments' },
)

/** Zod schema validating Stage-1 mutable policy field names. */
export const MutablePolicyFieldSchema = z.enum(RSI_MUTABLE_POLICY_FIELDS)

const UniqueAllowedFieldsSchema = z.array(MutablePolicyFieldSchema).min(1).refine(
  fields => new Set(fields).size === fields.length,
  { message: 'allowedFields must not contain duplicate entries' },
)

/** Zod schema validating an Ed25519 trusted signer entry. */
export const TrustedSignerSchema = z.object({
  keyId: boundedCodePointString(128, 1),
  algorithm: z.literal('ed25519'),
  publicKeyPem: boundedCodePointString(4096, 1),
}).strict()

/** One trusted Ed25519 public key entry in the user-controlled registry. */
export type TrustedSigner = z.infer<typeof TrustedSignerSchema>

/** Zod schema validating an optional trusted starting anchor for `refs/stable.json`. */
export const TrustedStableAnchorSchema = z.object({
  revision: z.number().int().min(1),
  manifestDigest: z.string().regex(HEX64),
}).strict()

/** Zod schema validating an optional trusted starting anchor for `refs/revoked.json`. */
export const TrustedRevokedAnchorSchema = z.object({
  revision: z.number().int().min(1),
  canonicalDigest: z.string().regex(HEX64),
}).strict()

/** Zod schema validating one workspace entry in the trusted registry. */
export const TrustedWorkspaceEntrySchema = z.object({
  workspaceId: z.string().regex(WORKSPACE_ID),
  workspaceRoot: z.string().min(1),
  storeRoot: z.string().min(1),
  enabled: z.boolean(),
  trustedSigners: z.array(TrustedSignerSchema).min(1),
  trustedApprovers: z.array(boundedCodePointString(128, 1)).min(1),
  allowedFields: UniqueAllowedFieldsSchema,
  minStableRevision: z.number().int().min(1).default(1),
  minRevokedRevision: z.number().int().min(1).optional(),
  trustedStableAnchor: TrustedStableAnchorSchema.optional(),
  trustedRevokedAnchor: TrustedRevokedAnchorSchema.optional(),
  revokedGenerations: z.array(z.string().regex(GEN_ID)).default([]),
  revokedManifestDigests: z.array(z.string().regex(HEX64)).default([]),
  revokedSignerKeyIds: z.array(boundedCodePointString(128, 1)).default([]),
}).strict()

/** One workspace registration binding `workspaceRoot` to its isolated `storeRoot` and signers. */
export type TrustedWorkspaceEntry = z.infer<typeof TrustedWorkspaceEntrySchema>

/** Zod schema validating `$RSH_HOME/rsi/trusted-workspaces.json`. */
export const TrustedWorkspaceRegistrySchema = z.object({
  schemaVersion: z.literal(1),
  workspaces: z.array(TrustedWorkspaceEntrySchema),
}).strict()

/** Top-level user-controlled trusted workspace registry document. */
export type TrustedWorkspaceRegistry = z.infer<typeof TrustedWorkspaceRegistrySchema>

const SignerStampSchema = z.object({
  keyId: boundedCodePointString(128, 1),
  algorithm: z.literal('ed25519'),
  signedAt: z.string().regex(ISO_TIMESTAMP),
}).strict()

const ApproverStampSchema = z.object({
  id: boundedCodePointString(128, 1),
  mode: z.enum(['manual', 'auto']),
  approvedAt: z.string().regex(ISO_TIMESTAMP),
}).strict()

const SnapshotPointerSchema = z.object({
  digest: z.string().regex(HEX64),
  path: SafeRelativeFilePathSchema,
}).strict()

/** Zod schema validating `generations/<id>/manifest.v1.json`. */
export const GenerationManifestV1Schema = z.object({
  schemaVersion: z.literal(1),
  workspaceId: z.string().regex(WORKSPACE_ID),
  generationId: z.string().regex(GEN_ID),
  parentGenerationId: z.string().regex(GEN_ID).nullable(),
  parentManifestDigest: z.string().regex(HEX64).nullable(),
  kind: z.enum(['base', 'auto', 'manual', 'import']),
  createdAt: z.string().regex(ISO_TIMESTAMP),
  policySnapshot: SnapshotPointerSchema,
  experienceSnapshot: SnapshotPointerSchema.nullable(),
  allowedFields: UniqueAllowedFieldsSchema,
  compatibleRange: z.object({
    minSessionFormat: z.number().int().min(1),
    maxSessionFormat: z.number().int().min(1),
    minPolicySchemaVersion: z.number().int().min(1),
    maxPolicySchemaVersion: z.number().int().min(1),
  }).strict(),
  lastUsableGenerationId: z.string().regex(GEN_ID).nullable(),
  verification: z.object({
    verdictId: boundedCodePointString(128, 1),
    passed: z.boolean(),
    evaluatedAt: z.string().regex(ISO_TIMESTAMP),
    summary: boundedCodePointString(1024).optional(),
  }).strict(),
  signer: SignerStampSchema,
  approver: ApproverStampSchema,
  manifestDigest: z.string().regex(HEX64),
  signature: boundedCodePointString(512, 1),
}).strict().superRefine((doc, ctx) => {
  const hasParentId = doc.parentGenerationId !== null
  const hasParentDigest = doc.parentManifestDigest !== null
  if (hasParentId !== hasParentDigest) {
    ctx.addIssue({
      code: 'custom',
      message: 'parentGenerationId and parentManifestDigest must both be set or both be null',
    })
  }
  if (doc.compatibleRange.minSessionFormat > doc.compatibleRange.maxSessionFormat) {
    ctx.addIssue({
      code: 'custom',
      message: 'compatibleRange session format range is reversed',
    })
  }
  if (doc.compatibleRange.minPolicySchemaVersion > doc.compatibleRange.maxPolicySchemaVersion) {
    ctx.addIssue({
      code: 'custom',
      message: 'compatibleRange policy schema range is reversed',
    })
  }
})

/** Signed immutable generation manifest (`GenerationManifest v1`). */
export type GenerationManifestV1 = z.infer<typeof GenerationManifestV1Schema>

/** Zod schema validating `refs/stable.json`. */
export const StableRefV1Schema = z.object({
  schemaVersion: z.literal(1),
  workspaceId: z.string().regex(WORKSPACE_ID),
  generation: z.string().regex(GEN_ID),
  manifestDigest: z.string().regex(HEX64),
  revision: z.number().int().min(1),
  updatedAt: z.string().regex(ISO_TIMESTAMP),
  by: boundedCodePointString(128, 1),
  reason: boundedCodePointString(1024),
  signer: SignerStampSchema,
  signature: boundedCodePointString(512, 1),
}).strict()

/** Signed live-generation pointer (`StableRef v1`). */
export type StableRefV1 = z.infer<typeof StableRefV1Schema>

/** Zod schema validating optional signed `refs/revoked.json`. */
export const RevokedRegistryV1Schema = z.object({
  schemaVersion: z.literal(1),
  workspaceId: z.string().regex(WORKSPACE_ID),
  revision: z.number().int().min(1),
  updatedAt: z.string().regex(ISO_TIMESTAMP),
  revokedGenerations: z.array(z.string().regex(GEN_ID)),
  revokedManifestDigests: z.array(z.string().regex(HEX64)),
  revokedSignerKeyIds: z.array(boundedCodePointString(128, 1)),
  reason: boundedCodePointString(1024),
  signer: SignerStampSchema,
  signature: boundedCodePointString(512, 1),
}).strict()

/** Signed store revocation list (`RevokedRegistry v1`). */
export type RevokedRegistryV1 = z.infer<typeof RevokedRegistryV1Schema>

/** Zod schema validating `contextPreferences` inside `policy.json`. */
export const ContextPreferencesSchema = z.object({
  preferredInstructionFiles: z.array(SafeRelativeFilePathSchema).max(32).optional(),
  prioritizePaths: z.array(SafeRelativePreferencePathSchema).max(32).optional(),
  focusHints: z.array(boundedCodePointString(512, 1)).max(16).optional(),
}).strict()

/** Advisory context-ordering and focus hints within existing readable workspace scope. */
export type ContextPreferences = z.infer<typeof ContextPreferencesSchema>

/** Zod schema validating `generations/<id>/policy.json`. */
export const PolicySnapshotV1Schema = z.object({
  schemaVersion: z.literal(1),
  checklist: z.array(boundedCodePointString(512, 1)).max(32).optional(),
  contextPreferences: ContextPreferencesSchema.optional(),
  toolGuidance: z.record(boundedCodePointString(128, 1), boundedCodePointString(1024, 1)).refine(
    notes => Object.keys(notes).length > 0,
    { message: 'toolGuidance must not be empty' },
  ).optional(),
}).strict().refine(
  doc => doc.checklist !== undefined || doc.contextPreferences !== undefined || doc.toolGuidance !== undefined,
  { message: 'policy.json must contain at least one Stage-1 policy field' },
)

/** Validated Stage-1 policy snapshot (`PolicySnapshot v1`). */
export type PolicySnapshotV1 = z.infer<typeof PolicySnapshotV1Schema>

/** Zod schema validating one entry in `experience.json`. */
export const ExperienceEntrySchema = z.object({
  id: boundedCodePointString(128, 1),
  title: boundedCodePointString(256, 1).optional(),
  summary: boundedCodePointString(2048, 1),
  sourceGenerationId: z.string().regex(GEN_ID).optional(),
}).strict()

/** Zod schema validating `generations/<id>/experience.json`. */
export const ExperienceSnapshotV1Schema = z.object({
  schemaVersion: z.literal(1),
  summary: boundedCodePointString(4096),
  entries: z.array(ExperienceEntrySchema).max(64),
}).strict()

/** Verified experience snapshot whose SHA-256 digest is pinned without prompt auto-injection. */
export type ExperienceSnapshotV1 = z.infer<typeof ExperienceSnapshotV1Schema>

/** Durable `policy/applied` audit event payload (`PolicyApplied v1`). Never records prompts, keys, or source code. */
export interface PolicyAppliedEventData {
  readonly schemaVersion: 1
  readonly sessionId: SessionId
  readonly workspaceId: string | null
  readonly status: 'applied' | 'baseline' | 'inherited'
  readonly generationId: string | null
  readonly revision: number | null
  readonly manifestDigest: string | null
  readonly policyDigest: string | null
  readonly experienceDigest: string | null
  readonly allowedFields: readonly RsiMutablePolicyField[]
  readonly signerKeyId: string | null
  readonly approverId: string | null
  readonly parentSessionId?: SessionId
  readonly degradeReason?: string
}

/** Verified policy snapshot pinned to a live or restored Session. */
export interface PinnedPolicySnapshot {
  readonly workspaceId: string
  readonly generationId: string
  readonly revision: number | null
  readonly manifestDigest: string
  readonly policyDigest: string
  readonly experienceDigest: string | null
  readonly allowedFields: readonly RsiMutablePolicyField[]
  readonly signerKeyId: string
  readonly approverId: string
  readonly policy: PolicySnapshotV1
}

/** Outcome of resolving policy state for a root, child, or resumed Session. */
export type ResolvedSessionPolicy =
  | { readonly kind: 'disabled' }
  | { readonly kind: 'baseline'; readonly workspaceId: string | null; readonly reason: string }
  | { readonly kind: 'applied'; readonly snapshot: PinnedPolicySnapshot; readonly inheritedFrom?: SessionId }

/** Machine-readable failure reason codes for fail-closed policy rejection. */
export type RsiPolicyErrorCode =
  | 'POLICY_DISABLED_FOR_PINNED_SESSION'
  | 'REGISTRY_INVALID'
  | 'WORKSPACE_UNTRUSTED'
  | 'SYMLINK_FORBIDDEN'
  | 'STORE_PATH_UNTRUSTED'
  | 'REF_INVALID'
  | 'ROLLBACK_OR_REPLAY'
  | 'REVOKED'
  | 'REVOKED_STATE_TAMPERED'
  | 'MANIFEST_MISSING_OR_LEGACY'
  | 'MANIFEST_INVALID'
  | 'SIGNATURE_INVALID'
  | 'DIGEST_MISMATCH'
  | 'INCOMPATIBLE_RANGE'
  | 'DISALLOWED_FIELD'
  | 'OVERSIZED_ARTIFACT'
  | 'VERIFICATION_REQUIRED'
  | 'PINNED_MISMATCH'

/** Fail-loud error thrown when a trusted policy artifact or pinned resume fails verification. */
export class RsiPolicyVerificationError extends Error {
  /**
   * @param code - machine-readable policy verification failure code.
   * @param message - human-readable diagnostic explaining the refusal.
   */
  constructor(
    public readonly code: RsiPolicyErrorCode,
    message: string,
  ) {
    super(`rsi-policy [${code}]: ${message}`)
    this.name = 'RsiPolicyVerificationError'
  }
}

/** Profile configuration for `@redspark/rsh-rsi-policy`. Defaults to `enabled: false`. */
export interface RsiPolicyConfig {
  /** Master switch; defaults to `false`. */
  readonly enabled: boolean
  /** Override for `$RSH_HOME` when locating the default trusted registry and store root. */
  readonly rshHome?: string
  /** Explicit override for the trusted workspace registry path (must stay inside a trusted user root). */
  readonly registryPath?: string
  /** Additional user-controlled root directories allowed to host `storeRoot` values. */
  readonly trustedStoreRoots?: readonly string[]
  /** Override max bytes per manifest file. */
  readonly maxManifestBytes?: number
  /** Override max bytes per policy snapshot file. */
  readonly maxPolicyBytes?: number
  /** Override max bytes per experience snapshot file. */
  readonly maxExperienceBytes?: number
}
