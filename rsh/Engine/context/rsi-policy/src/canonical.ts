/**
 * Cross-language deterministic canonical JSON, SHA-256 digest, and Ed25519 SPKI verification.
 *
 * Production code holds verification primitives only; private signing keys live exclusively
 * in offline test fixtures or the external approver tool.
 *
 * @module @redspark/rsh-rsi-policy/canonical
 */

import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { hasLoneSurrogate } from './strict-json.ts'

/** Domain prefix prepended before verifying `manifest.v1.json` signatures. */
export const MANIFEST_V1_SIGNATURE_DOMAIN = 'rsh-rsi-manifest-v1\n'

/** Domain prefix prepended before verifying `refs/stable.json` signatures. */
export const REF_V1_SIGNATURE_DOMAIN = 'rsh-rsi-ref-v1\n'

/** Domain prefix prepended before verifying `refs/revoked.json` signatures. */
export const REVOKED_V1_SIGNATURE_DOMAIN = 'rsh-rsi-revoked-v1\n'

const FORBIDDEN_CANONICAL_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Compare two strings by Unicode code point order (matching Python `sort_keys=True`),
 * ensuring identical ordering across non-BMP characters (`U+10000..U+10FFFF`) and BMP `U+E000..U+FFFF`.
 * @param left - left string.
 * @param right - right string.
 * @returns negative, zero, or positive comparison result.
 */
export function compareUnicodeCodePoints(left: string, right: string): number {
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    const cpLeft = left.codePointAt(i) as number
    const cpRight = right.codePointAt(j) as number
    if (cpLeft !== cpRight) return cpLeft < cpRight ? -1 : 1
    i += cpLeft > 0xffff ? 2 : 1
    j += cpRight > 0xffff ? 2 : 1
  }
  return left.length - right.length
}

function serializeCanonicalValue(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'string') {
    if (hasLoneSurrogate(value)) {
      throw new TypeError('rsi-policy: lone UTF-16 surrogate cannot be canonicalized')
    }
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
      throw new TypeError(`rsi-policy: number ${String(value)} must be a safe integer in canonical JSON`)
    }
    return String(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => serializeCanonicalValue(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>)
      .filter(key => (value as Record<string, unknown>)[key] !== undefined)
      .sort(compareUnicodeCodePoints)
    const parts: string[] = []
    for (const key of keys) {
      if (FORBIDDEN_CANONICAL_KEYS.has(key)) {
        throw new TypeError(`rsi-policy: forbidden special key ${JSON.stringify(key)} in canonical JSON`)
      }
      if (hasLoneSurrogate(key)) {
        throw new TypeError('rsi-policy: lone UTF-16 surrogate key cannot be canonicalized')
      }
      const entryValue = (value as Record<string, unknown>)[key]
      parts.push(`${JSON.stringify(key)}:${serializeCanonicalValue(entryValue)}`)
    }
    return `{${parts.join(',')}}`
  }
  throw new TypeError(`rsi-policy: unsupported value type ${typeof value} in canonical JSON`)
}

/**
 * Serialize a JSON-compatible value deterministically across Python and Node.js.
 * Object keys are sorted by Unicode code point (bypassing ECMAScript array-index key
 * reordering), whitespace is omitted, and UTF-8 strings are emitted without ASCII escaping
 * (`ensure_ascii=False` parity).
 * @param value - JSON-compatible value to canonicalize.
 * @returns canonical compact JSON string.
 */
export function canonicalJson(value: unknown): string {
  return serializeCanonicalValue(value)
}

/**
 * Compute lowercase SHA-256 hex digest of UTF-8 text or raw bytes.
 * @param input - UTF-8 text or raw byte buffer.
 * @returns 64-character lowercase SHA-256 hex digest.
 */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

/**
 * Compute the canonical `manifestDigest` for a `GenerationManifest v1` object by
 * excluding `manifestDigest` and `signature`.
 * @param manifest - parsed manifest object.
 * @returns 64-character lowercase SHA-256 hex digest.
 */
export function computeManifestV1Digest(manifest: Readonly<Record<string, unknown>>): string {
  const { manifestDigest: _digest, signature: _signature, ...payload } = manifest
  return sha256Hex(Buffer.from(canonicalJson(payload), 'utf8'))
}

/**
 * Build the exact signed byte payload for a `GenerationManifest v1` signature.
 * @param manifestDigest - 64-character SHA-256 hex digest of the canonical manifest body.
 * @returns UTF-8 bytes passed to Ed25519 sign/verify.
 */
export function manifestV1SigningMessage(manifestDigest: string): Buffer {
  return Buffer.from(`${MANIFEST_V1_SIGNATURE_DOMAIN}${manifestDigest}`, 'utf8')
}

/**
 * Build the exact signed byte payload for a `StableRef v1` pointer (`refs/stable.json`).
 * Excludes `signature`.
 * @param ref - parsed ref object.
 * @returns UTF-8 bytes passed to Ed25519 sign/verify.
 */
export function refV1SigningMessage(ref: Readonly<Record<string, unknown>>): Buffer {
  const { signature: _signature, ...payload } = ref
  return Buffer.from(`${REF_V1_SIGNATURE_DOMAIN}${canonicalJson(payload)}`, 'utf8')
}

/**
 * Build the exact signed byte payload for a `RevokedRegistry v1` (`refs/revoked.json`).
 * Excludes `signature`.
 * @param revoked - parsed revocation object.
 * @returns UTF-8 bytes passed to Ed25519 sign/verify.
 */
export function revokedV1SigningMessage(revoked: Readonly<Record<string, unknown>>): Buffer {
  const { signature: _signature, ...payload } = revoked
  return Buffer.from(`${REVOKED_V1_SIGNATURE_DOMAIN}${canonicalJson(payload)}`, 'utf8')
}

/**
 * Validate and parse an Ed25519 SPKI public key PEM.
 * Rejects private keys, non-SPKI PEM blocks, and non-Ed25519 key types.
 * @param publicKeyPem - PEM-encoded Ed25519 SPKI public key.
 * @returns validated Node `KeyObject` of type `'public'` and algorithm `'ed25519'`.
 */
export function assertEd25519SpkiPublicKey(publicKeyPem: string): KeyObject {
  if (typeof publicKeyPem !== 'string') {
    throw new TypeError('rsi-policy: signer key must be a PEM string')
  }
  const trimmed = publicKeyPem.trim()
  if (
    !trimmed.startsWith('-----BEGIN PUBLIC KEY-----')
    || !trimmed.endsWith('-----END PUBLIC KEY-----')
    || trimmed.includes('PRIVATE KEY')
  ) {
    throw new TypeError('rsi-policy: signer key must be an Ed25519 SPKI PUBLIC KEY PEM')
  }
  const publicKey = createPublicKey({ key: trimmed, format: 'pem', type: 'spki' })
  if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519') {
    throw new TypeError('rsi-policy: signer key must be an Ed25519 SPKI public key')
  }
  return publicKey
}

/**
 * Verify a base64-encoded Ed25519 signature against a strict SPKI PEM public key.
 * Returns `false` on any malformed key, private key PEM, malformed base64, or signature mismatch.
 * @param message - exact signed UTF-8 byte payload.
 * @param signatureBase64 - base64-encoded 64-byte Ed25519 signature.
 * @param publicKeyPem - SPKI PEM Ed25519 public key.
 * @returns true only when the signature cryptographically validates.
 */
export function verifyEd25519Signature(
  message: Uint8Array,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  if (typeof signatureBase64 !== 'string' || signatureBase64.length === 0) return false
  try {
    const sigBytes = Buffer.from(signatureBase64, 'base64')
    if (sigBytes.length !== 64 || sigBytes.toString('base64') !== signatureBase64) return false
    const publicKey = assertEd25519SpkiPublicKey(publicKeyPem)
    return verify(null, message, publicKey, sigBytes)
  } catch {
    return false
  }
}
