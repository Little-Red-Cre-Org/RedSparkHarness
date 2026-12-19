/**
 * Read-only, fail-closed Stage-1 RSI policy snapshot loader and verifier.
 *
 * @module @redspark/rsh-rsi-policy
 */

export {
  MANIFEST_V1_SIGNATURE_DOMAIN,
  REF_V1_SIGNATURE_DOMAIN,
  REVOKED_V1_SIGNATURE_DOMAIN,
  assertEd25519SpkiPublicKey,
  canonicalJson,
  compareUnicodeCodePoints,
  computeManifestV1Digest,
  manifestV1SigningMessage,
  refV1SigningMessage,
  revokedV1SigningMessage,
  sha256Hex,
  verifyEd25519Signature,
} from './canonical.ts'
export {
  hasLoneSurrogate,
  parseStrictJsonObject,
  StrictJsonSyntaxError,
  type StrictJsonParseOptions,
} from './strict-json.ts'
export { parseRsiPolicyConfig, type ResolvedRsiPolicyConfig } from './config.ts'
export {
  renderClearedPolicyContextMessage,
  renderPolicyContextMessage,
  RSI_POLICY_CONTEXT_SOURCE,
} from './render.ts'
export {
  buildPolicyAppliedEventData,
  resolveExistingSessionPolicy,
  resolveInheritedSessionPolicy,
  resolveNewRootSessionPolicy,
} from './store-reader.ts'
export {
  ContextPreferencesSchema,
  DEFAULT_MAX_EXPERIENCE_BYTES,
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_METADATA_BYTES,
  DEFAULT_MAX_POLICY_BYTES,
  ExperienceEntrySchema,
  ExperienceSnapshotV1Schema,
  GenerationManifestV1Schema,
  isSafeRelativePath,
  MutablePolicyFieldSchema,
  PolicySnapshotV1Schema,
  RevokedRegistryV1Schema,
  RSI_MUTABLE_POLICY_FIELDS,
  RsiPolicyVerificationError,
  StableRefV1Schema,
  TrustedRevokedAnchorSchema,
  TrustedSignerSchema,
  TrustedStableAnchorSchema,
  TrustedWorkspaceEntrySchema,
  TrustedWorkspaceRegistrySchema,
  unicodeCodePointLength,
  type ContextPreferences,
  type ExperienceSnapshotV1,
  type GenerationManifestV1,
  type PinnedPolicySnapshot,
  type PolicyAppliedEventData,
  type PolicySnapshotV1,
  type ResolvedSessionPolicy,
  type RevokedRegistryV1,
  type RsiMutablePolicyField,
  type RsiPolicyConfig,
  type RsiPolicyErrorCode,
  type StableRefV1,
  type TrustedSigner,
  type TrustedWorkspaceEntry,
  type TrustedWorkspaceRegistry,
} from './types.ts'
