import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assertEd25519SpkiPublicKey,
  canonicalJson,
  computeManifestV1Digest,
  manifestV1SigningMessage,
  refV1SigningMessage,
  revokedV1SigningMessage,
  sha256Hex,
  verifyEd25519Signature,
} from '../../src/canonical.ts'
import { parseStrictJsonObject } from '../../src/strict-json.ts'
import { ExperienceSnapshotV1Schema, GenerationManifestV1Schema, PolicySnapshotV1Schema } from '../../src/types.ts'

const base = dirname(fileURLToPath(import.meta.url))
const keyDoc = JSON.parse(readFileSync(join(base, 'public-keys/signer-test-1.pub.json'), 'utf8')) as {
  publicKeyPem: string
}
assert.equal('privateKeyPem' in keyDoc, false, 'Public fixture must never carry a private key')
assertEd25519SpkiPublicKey(keyDoc.publicKeyPem)

// Verify canonical JSON cross-language parity (EN + ZH + non-BMP + PUA + numeric keys)
const vecDoc = JSON.parse(readFileSync(join(base, 'positive/canonical-vector.json'), 'utf8')) as {
  input: unknown
  canonical: string
  sha256: string
}
const tsCanonical = canonicalJson(vecDoc.input)
assert.equal(tsCanonical, vecDoc.canonical, 'Cross-language canonicalJson mismatch on non-BMP/PUA/numeric keys')
assert.equal(sha256Hex(Buffer.from(tsCanonical, 'utf8')), vecDoc.sha256, 'Canonical vector SHA-256 mismatch')

const expected = JSON.parse(readFileSync(join(base, 'positive/expected-digests.json'), 'utf8')) as Record<string, {
  manifestDigest: string
  policyDigest: string
  experienceDigest: string
}>

for (const genId of ['g0001', 'g0002']) {
  const manifest = parseStrictJsonObject(
    readFileSync(join(base, `positive/store/generations/${genId}/manifest.v1.json`)),
    { asciiKeysOnly: true },
  )
  const policyBytes = readFileSync(join(base, `positive/store/generations/${genId}/policy.json`))
  parseStrictJsonObject(policyBytes, { asciiKeysOnly: false })
  const expBytes = readFileSync(join(base, `positive/store/generations/${genId}/experience.json`))
  const expDoc = parseStrictJsonObject(expBytes, { asciiKeysOnly: true })
  assert.equal(ExperienceSnapshotV1Schema.safeParse(expDoc).success, true, `${genId} experience.json failed schema validation`)
  assert.equal(Array.isArray(expDoc.entries) && expDoc.entries.length > 0, true, `${genId} experience.json must include non-empty entries`)

  const tsManifestDigest = computeManifestV1Digest(manifest)
  const tsPolicyDigest = sha256Hex(policyBytes)
  const tsExpDigest = sha256Hex(expBytes)

  assert.equal(tsManifestDigest, expected[genId].manifestDigest, `${genId} manifestDigest mismatch`)
  assert.equal(tsPolicyDigest, expected[genId].policyDigest, `${genId} policyDigest mismatch`)
  assert.equal(tsExpDigest, expected[genId].experienceDigest, `${genId} experienceDigest mismatch`)
  assert.equal(
    verifyEd25519Signature(
      manifestV1SigningMessage(tsManifestDigest),
      String(manifest.signature),
      keyDoc.publicKeyPem,
    ),
    true,
    `${genId} manifest signature failed`,
  )
}

for (const refFile of ['positive/ref-a-rev1.json', 'positive/ref-b-rev2.json', 'positive/ref-a-rev3-rollback.json']) {
  const refDoc = parseStrictJsonObject(readFileSync(join(base, refFile)), { asciiKeysOnly: true })
  assert.equal(
    verifyEd25519Signature(refV1SigningMessage(refDoc), String(refDoc.signature), keyDoc.publicKeyPem),
    true,
    `${refFile} signature failed`,
  )
}

const revokedDoc = parseStrictJsonObject(
  readFileSync(join(base, 'negative/revoked-generation/store/refs/revoked.json')),
  { asciiKeysOnly: true },
)
assert.equal(
  verifyEd25519Signature(revokedV1SigningMessage(revokedDoc), String(revokedDoc.signature), keyDoc.publicKeyPem),
  true,
  'revoked.json signature failed',
)

const badSigManifest = parseStrictJsonObject(
  readFileSync(join(base, 'negative/bad-signature/store/generations/g0001/manifest.v1.json')),
  { asciiKeysOnly: true },
)
assert.equal(
  verifyEd25519Signature(
    manifestV1SigningMessage(String(badSigManifest.manifestDigest)),
    String(badSigManifest.signature),
    keyDoc.publicKeyPem,
  ),
  false,
  'bad-signature must fail verification',
)

// Verify all strict JSON anomaly vectors reject
for (const [file, asciiOnly] of [
  ['duplicate-key.json', true],
  ['invalid-utf8.bin', true],
  ['lone-surrogate.json', true],
  ['unsafe-integer.json', true],
  ['float-number.json', true],
  ['special-key.json', true],
  ['non-ascii-metadata-key.json', true],
] as const) {
  assert.throws(
    () => parseStrictJsonObject(readFileSync(join(base, 'negative/parser-anomalies', file)), {
      asciiKeysOnly: asciiOnly,
    }),
    `Expected strict JSON parser to reject ${file}`,
  )
}

// Verify validly-signed parity negative vectors fail schema validation cleanly
{
  const dupManifest = parseStrictJsonObject(
    readFileSync(join(base, 'negative/duplicate-allowed-fields/store/generations/g0001/manifest.v1.json')),
    { asciiKeysOnly: true },
  )
  assert.equal(computeManifestV1Digest(dupManifest), String(dupManifest.manifestDigest))
  assert.equal(
    verifyEd25519Signature(
      manifestV1SigningMessage(String(dupManifest.manifestDigest)),
      String(dupManifest.signature),
      keyDoc.publicKeyPem,
    ),
    true,
    'duplicate-allowed-fields fixture should carry a valid Ed25519 signature',
  )
  assert.equal(GenerationManifestV1Schema.safeParse(dupManifest).success, false, 'Must reject duplicate allowedFields')

  const emptyManifest = parseStrictJsonObject(
    readFileSync(join(base, 'negative/empty-policy/store/generations/g0001/manifest.v1.json')),
    { asciiKeysOnly: true },
  )
  const emptyPolicy = parseStrictJsonObject(
    readFileSync(join(base, 'negative/empty-policy/store/generations/g0001/policy.json')),
    { asciiKeysOnly: false },
  )
  assert.equal(
    verifyEd25519Signature(
      manifestV1SigningMessage(String(emptyManifest.manifestDigest)),
      String(emptyManifest.signature),
      keyDoc.publicKeyPem,
    ),
    true,
    'empty-policy fixture should carry a valid Ed25519 signature',
  )
  assert.equal(PolicySnapshotV1Schema.safeParse(emptyPolicy).success, false, 'Must reject empty schemaVersion-only policy.json')
}

console.log('Cross-language TypeScript verification passed for all positive, non-BMP/numeric, and negative golden fixtures!')
