import { generateKeyPairSync, sign } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  cpSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionId, type SessionEvent } from '@redspark/rsh-session/native'
import {
  ContextPreferencesSchema,
  DEFAULT_MAX_EXPERIENCE_BYTES,
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_METADATA_BYTES,
  DEFAULT_MAX_POLICY_BYTES,
  ExperienceEntrySchema,
  ExperienceSnapshotV1Schema,
  GenerationManifestV1Schema,
  MANIFEST_V1_SIGNATURE_DOMAIN,
  MutablePolicyFieldSchema,
  PolicySnapshotV1Schema,
  REF_V1_SIGNATURE_DOMAIN,
  REVOKED_V1_SIGNATURE_DOMAIN,
  RevokedRegistryV1Schema,
  RSI_MUTABLE_POLICY_FIELDS,
  RSI_POLICY_CONTEXT_SOURCE,
  RsiPolicyVerificationError,
  StableRefV1Schema,
  StrictJsonSyntaxError,
  TrustedRevokedAnchorSchema,
  TrustedSignerSchema,
  TrustedStableAnchorSchema,
  TrustedWorkspaceEntrySchema,
  TrustedWorkspaceRegistrySchema,
  assertEd25519SpkiPublicKey,
  buildPolicyAppliedEventData,
  canonicalJson,
  compareUnicodeCodePoints,
  computeManifestV1Digest,
  hasLoneSurrogate,
  isSafeRelativePath,
  manifestV1SigningMessage,
  parseRsiPolicyConfig,
  parseStrictJsonObject,
  refV1SigningMessage,
  renderClearedPolicyContextMessage,
  renderPolicyContextMessage,
  resolveExistingSessionPolicy,
  resolveInheritedSessionPolicy,
  resolveNewRootSessionPolicy,
  revokedV1SigningMessage,
  sha256Hex,
  unicodeCodePointLength,
  verifyEd25519Signature,
} from '../src/index.ts'
import { NativeRsiPolicy, plugin as rsiPolicyPlugin } from '../src/native.ts'

const FIXTURE_ROOT = fileURLToPath(new URL('../fixtures/protocol-v1', import.meta.url))
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeEd25519TestPair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
}

function signBase64(privateKeyPem: string, message: Uint8Array): string {
  return sign(null, message, privateKeyPem).toString('base64')
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function makeSignedStoreFixture(opts: {
  rshHome: string
  workspaceRoot: string
  workspaceId?: string
  keyPair: { publicKey: string; privateKey: string }
  allowedFields?: ('checklist' | 'contextPreferences' | 'toolGuidance')[]
  enabled?: boolean
  registryOverrides?: Record<string, unknown>
}) {
  const workspaceId = opts.workspaceId ?? 'ws-test'
  const storeRoot = join(opts.rshHome, 'rsi', 'stores', workspaceId)
  const allowedFields = opts.allowedFields ?? ['checklist', 'contextPreferences', 'toolGuidance']

  const writeGen = (
    genId: string,
    parentGenerationId: string | null,
    parentManifestDigest: string | null,
    policy: Record<string, unknown>,
    experience: Record<string, unknown> | null,
    manifestOverrides: Record<string, unknown> = {},
  ) => {
    const genDir = join(storeRoot, 'generations', genId)
    mkdirSync(genDir, { recursive: true })
    const policyBytes = Buffer.from(`${JSON.stringify(policy, null, 2)}\n`, 'utf8')
    writeFileSync(join(genDir, 'policy.json'), policyBytes)
    let expPointer: { digest: string; path: string } | null = null
    if (experience !== null) {
      const expBytes = Buffer.from(`${JSON.stringify(experience, null, 2)}\n`, 'utf8')
      writeFileSync(join(genDir, 'experience.json'), expBytes)
      expPointer = { digest: sha256Hex(expBytes), path: 'experience.json' }
    }
    const manifestBody: Record<string, unknown> = {
      schemaVersion: 1,
      workspaceId,
      generationId: genId,
      parentGenerationId,
      parentManifestDigest,
      kind: parentGenerationId === null ? 'base' : 'manual',
      createdAt: '2026-12-16T10:00:00Z',
      policySnapshot: { digest: sha256Hex(policyBytes), path: 'policy.json' },
      experienceSnapshot: expPointer,
      allowedFields,
      compatibleRange: {
        minSessionFormat: 3,
        maxSessionFormat: 3,
        minPolicySchemaVersion: 1,
        maxPolicySchemaVersion: 1,
      },
      lastUsableGenerationId: parentGenerationId,
      verification: {
        verdictId: `verdict-${genId}`,
        passed: true,
        evaluatedAt: '2026-12-16T10:00:00Z',
      },
      signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:00:00Z' },
      approver: { id: 'approver-1', mode: 'manual', approvedAt: '2026-12-16T10:00:00Z' },
      ...manifestOverrides,
    }
    const digest = computeManifestV1Digest(manifestBody)
    const signature = signBase64(opts.keyPair.privateKey, manifestV1SigningMessage(digest))
    const manifest = { ...manifestBody, manifestDigest: digest, signature }
    writeJson(join(genDir, 'manifest.v1.json'), manifest)
    return { manifest, digest, policyDigest: sha256Hex(policyBytes), experienceDigest: expPointer?.digest ?? null }
  }

  const writeStableRef = (
    genId: string,
    manifestDigest: string,
    revision: number,
    reason = `set ${genId} rev ${revision}`,
  ) => {
    const refBody = {
      schemaVersion: 1,
      workspaceId,
      generation: genId,
      manifestDigest,
      revision,
      updatedAt: '2026-12-16T10:01:00Z',
      by: 'manual-test',
      reason,
      signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:01:00Z' },
    }
    const signature = signBase64(opts.keyPair.privateKey, refV1SigningMessage(refBody))
    writeJson(join(storeRoot, 'refs', 'stable.json'), { ...refBody, signature })
  }

  const writeRevokedRef = (
    revision: number,
    revokedGenerations: string[],
    revokedManifestDigests: string[] = [],
    revokedSignerKeyIds: string[] = [],
  ) => {
    const body = {
      schemaVersion: 1,
      workspaceId,
      revision,
      updatedAt: '2026-12-16T10:02:00Z',
      revokedGenerations,
      revokedManifestDigests,
      revokedSignerKeyIds,
      reason: `revoke rev ${revision}`,
      signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:02:00Z' },
    }
    const signature = signBase64(opts.keyPair.privateKey, revokedV1SigningMessage(body))
    writeJson(join(storeRoot, 'refs', 'revoked.json'), { ...body, signature })
  }

  writeJson(join(opts.rshHome, 'rsi', 'trusted-workspaces.json'), {
    schemaVersion: 1,
    workspaces: [
      {
        workspaceId,
        workspaceRoot: opts.workspaceRoot,
        storeRoot,
        enabled: opts.enabled ?? true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: opts.keyPair.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields,
        ...opts.registryOverrides,
      },
    ],
  })

  return { workspaceId, storeRoot, writeGen, writeStableRef, writeRevokedRef }
}

describe('strict RFC 8259 JSON parser and canonicalization', () => {
  it('parses valid EN/ZH/non-BMP/numeric-key JSON and matches Python canonical vector', () => {
    const vector = JSON.parse(readFileSync(join(FIXTURE_ROOT, 'positive/canonical-vector.json'), 'utf8')) as {
      input: unknown
      canonical: string
      sha256: string
    }
    const serialized = canonicalJson(vector.input)
    expect(serialized).toBe(vector.canonical)
    expect(sha256Hex(Buffer.from(serialized, 'utf8'))).toBe(vector.sha256)
    expect(compareUnicodeCodePoints('\ue000', '\u{1f600}')).toBeLessThan(0)
    expect(compareUnicodeCodePoints('ab', 'a')).toBeGreaterThan(0)
  })

  it('rejects invalid UTF-8, BOM, lone surrogates, duplicate decoded keys, unsafe integers, and special keys', () => {
    const anomalyDir = join(FIXTURE_ROOT, 'negative/parser-anomalies')
    for (const file of [
      'duplicate-key.json',
      'invalid-utf8.bin',
      'lone-surrogate.json',
      'unsafe-integer.json',
      'float-number.json',
      'special-key.json',
      'non-ascii-metadata-key.json',
    ]) {
      expect(() => parseStrictJsonObject(readFileSync(join(anomalyDir, file)), {
        asciiKeysOnly: true,
      })).toThrow(StrictJsonSyntaxError)
    }

    expect(() => parseStrictJsonObject(Buffer.from('\ufeff{"a":1}', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":"\\uD800\\u0041"}', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":"\\uDC00"}', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":"\\uZZZZ"}', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":"\\x"}', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":"\x01"}', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":-0}', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":01}', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":1} trailing', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('[]', 'utf8'))).toThrow(StrictJsonSyntaxError)
    expect(() => parseStrictJsonObject(Buffer.from('{"a":{"b":1}}', 'utf8'), { maxDepth: 1 })).toThrow(StrictJsonSyntaxError)

    const validNonBmp = parseStrictJsonObject(Buffer.from('{"k":"\\uD83D\\uDE80","arr":[true,false,null,"\\b\\f\\n\\r\\t\\/\\\\\\""]}', 'utf8'))
    expect(validNonBmp.k).toBe('🚀')
    expect(hasLoneSurrogate('\ud800')).toBe(true)
    expect(hasLoneSurrogate('\udc00')).toBe(true)
    expect(hasLoneSurrogate('🚀')).toBe(false)
    expect(() => canonicalJson('\ud800')).toThrow(TypeError)
    expect(() => canonicalJson({ ['\ud800']: 1 })).toThrow(TypeError)
    expect(() => canonicalJson(1.5)).toThrow(TypeError)
    expect(() => canonicalJson(Symbol('x'))).toThrow(TypeError)
    expect(() => canonicalJson(Object.defineProperty({}, 'constructor', { value: 1, enumerable: true }))).toThrow(TypeError)
  })
})

describe('Ed25519 SPKI public key enforcement and golden fixture verification', () => {
  it('accepts SPKI public keys and rejects private keys and non-Ed25519 keys', () => {
    const pair = makeEd25519TestPair()
    const rsa = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    expect(assertEd25519SpkiPublicKey(pair.publicKey).type).toBe('public')
    expect(() => assertEd25519SpkiPublicKey(pair.privateKey)).toThrow(TypeError)
    expect(() => assertEd25519SpkiPublicKey(rsa.publicKey)).toThrow(TypeError)
    expect(() => assertEd25519SpkiPublicKey('not-a-pem')).toThrow(TypeError)

    const msg = Buffer.from(`${MANIFEST_V1_SIGNATURE_DOMAIN}${'a'.repeat(64)}`, 'utf8')
    const sig = signBase64(pair.privateKey, msg)
    expect(verifyEd25519Signature(msg, sig, pair.publicKey)).toBe(true)
    expect(verifyEd25519Signature(msg, sig, pair.privateKey)).toBe(false)
    expect(verifyEd25519Signature(msg, 'not-base64', pair.publicKey)).toBe(false)
    expect(verifyEd25519Signature(msg, '', pair.publicKey)).toBe(false)
  })

  it('verifies public golden fixtures (no private keys shipped) and rejects negative fixtures', async () => {
    const pubDoc = JSON.parse(readFileSync(join(FIXTURE_ROOT, 'public-keys/signer-test-1.pub.json'), 'utf8')) as {
      keyId: string
      algorithm: 'ed25519'
      publicKeyPem: string
    }
    expect('privateKeyPem' in pubDoc).toBe(false)

    const sandbox = makeTempDir('rsi-golden-')
    const rshHome = join(sandbox, 'rsh-home')
    const workspaceRoot = join(sandbox, 'workspace')
    mkdirSync(workspaceRoot, { recursive: true })
    const storeRoot = join(rshHome, 'rsi', 'stores', 'ws-golden-en-zh')
    cpSync(join(FIXTURE_ROOT, 'positive/store'), storeRoot, { recursive: true })

    writeJson(join(rshHome, 'rsi', 'trusted-workspaces.json'), {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'ws-golden-en-zh',
        workspaceRoot,
        storeRoot,
        enabled: true,
        trustedSigners: [pubDoc],
        trustedApprovers: ['approver-test-1'],
        allowedFields: ['checklist', 'contextPreferences', 'toolGuidance'],
      }],
    })

    const cfg = parseRsiPolicyConfig({ enabled: true, rshHome })
    const resA1 = await resolveNewRootSessionPolicy(cfg, workspaceRoot)
    expect(resA1.kind).toBe('applied')
    if (resA1.kind === 'applied') {
      expect(resA1.snapshot.generationId).toBe('g0001')
      expect(resA1.snapshot.revision).toBe(1)
    }

    // Advance pointer to B2 and then rollback to A3
    cpSync(join(FIXTURE_ROOT, 'positive/ref-b-rev2.json'), join(storeRoot, 'refs/stable.json'))
    const resB2 = await resolveNewRootSessionPolicy(cfg, workspaceRoot)
    expect(resB2.kind).toBe('applied')
    if (resB2.kind === 'applied') expect(resB2.snapshot.generationId).toBe('g0002')

    cpSync(join(FIXTURE_ROOT, 'positive/ref-a-rev3-rollback.json'), join(storeRoot, 'refs/stable.json'))
    const resA3 = await resolveNewRootSessionPolicy(cfg, workspaceRoot)
    expect(resA3.kind).toBe('applied')
    if (resA3.kind === 'applied') {
      expect(resA3.snapshot.generationId).toBe('g0001')
      expect(resA3.snapshot.revision).toBe(3)
    }

    // Replay old rev1 pointer after A3 -> must reject
    cpSync(join(FIXTURE_ROOT, 'positive/ref-a-rev1.json'), join(storeRoot, 'refs/stable.json'))
    await expect(resolveNewRootSessionPolicy(cfg, workspaceRoot)).rejects.toMatchObject({
      code: 'ROLLBACK_OR_REPLAY',
    })

    // Test every negative fixture store
    const negativeCases: readonly [string, string][] = [
      ['legacy-unsigned', 'MANIFEST_MISSING_OR_LEGACY'],
      ['bad-signature', 'SIGNATURE_INVALID'],
      ['tampered-policy', 'DIGEST_MISMATCH'],
      ['disallowed-field', 'DISALLOWED_FIELD'],
      ['revoked-generation', 'REVOKED'],
      ['duplicate-allowed-fields', 'MANIFEST_INVALID'],
      ['empty-policy', 'DISALLOWED_FIELD'],
    ]
    for (const [negName, expectedCode] of negativeCases) {
      const negSandbox = makeTempDir(`rsi-neg-${negName}-`)
      const negHome = join(negSandbox, 'home')
      const negWs = join(negSandbox, 'ws')
      mkdirSync(negWs, { recursive: true })
      const negStore = join(negHome, 'rsi', 'stores', 'ws-golden-en-zh')
      cpSync(join(FIXTURE_ROOT, 'negative', negName, 'store'), negStore, { recursive: true })
      writeJson(join(negHome, 'rsi', 'trusted-workspaces.json'), {
        schemaVersion: 1,
        workspaces: [{
          workspaceId: 'ws-golden-en-zh',
          workspaceRoot: negWs,
          storeRoot: negStore,
          enabled: true,
          trustedSigners: [pubDoc],
          trustedApprovers: ['approver-test-1'],
          allowedFields: ['checklist', 'contextPreferences', 'toolGuidance'],
        }],
      })
      const negCfg = parseRsiPolicyConfig({ enabled: true, rshHome: negHome })
      await expect(resolveNewRootSessionPolicy(negCfg, negWs)).rejects.toMatchObject({ code: expectedCode })
    }
  })
})

describe('anti-rollback watermarks, revocation persistence, resume pinning, and isolation', () => {
  it('refuses revocation deletion, downgrade, same-rev content swap, and rollback to revoked generation', async () => {
    const sandbox = makeTempDir('rsi-rev-')
    const rshHome = join(sandbox, 'home')
    const ws = join(sandbox, 'ws')
    mkdirSync(ws, { recursive: true })
    const keyPair = makeEd25519TestPair()
    const fixture = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })

    const g1 = fixture.writeGen('g0001', null, null, { schemaVersion: 1, checklist: ['A'] }, { schemaVersion: 1, summary: 'expA', entries: [] })
    const g2 = fixture.writeGen('g0002', 'g0001', g1.digest, { schemaVersion: 1, checklist: ['B'] }, { schemaVersion: 1, summary: 'expB', entries: [] })
    fixture.writeStableRef('g0001', g1.digest, 1)

    const cfg = parseRsiPolicyConfig({ enabled: true, rshHome })
    expect((await resolveNewRootSessionPolicy(cfg, ws)).kind).toBe('applied')

    // Move to B2, then revoke g0002 at rev 1
    fixture.writeStableRef('g0002', g2.digest, 2)
    expect((await resolveNewRootSessionPolicy(cfg, ws)).kind).toBe('applied')
    fixture.writeRevokedRef(1, ['g0002'], [g2.digest])
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED' })

    // Deleting refs/revoked.json must NOT resurrect g0002
    rmSync(join(fixture.storeRoot, 'refs', 'revoked.json'))
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })

    // Re-writing same rev 1 with empty list (same revision, different content) must fail
    fixture.writeRevokedRef(1, [], [])
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })

    // Advancing rev 2 while dropping g0002 (resurrection attempt) must fail
    fixture.writeRevokedRef(2, [], [])
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })

    // Valid rev 2 keeping g0002, rolling back stable to g0001 at rev 3 succeeds; rolling back to g0002 at rev 4 fails
    fixture.writeRevokedRef(2, ['g0002'], [g2.digest])
    fixture.writeStableRef('g0001', g1.digest, 3)
    const rolledBack = await resolveNewRootSessionPolicy(cfg, ws)
    expect(rolledBack.kind).toBe('applied')

    fixture.writeStableRef('g0002', g2.digest, 4)
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED' })
  })

  it('pins resume for historical A during B, B after A3, unpinned baseline, and refuses disabled/revoked', async () => {
    const sandbox = makeTempDir('rsi-resume-')
    const rshHome = join(sandbox, 'home')
    const ws = join(sandbox, 'ws')
    mkdirSync(ws, { recursive: true })
    const keyPair = makeEd25519TestPair()
    const fixture = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })

    const g1 = fixture.writeGen('g0001', null, null, { schemaVersion: 1, checklist: ['A-item'] }, { schemaVersion: 1, summary: 'EXP_A', entries: [] })
    const g2 = fixture.writeGen('g0002', 'g0001', g1.digest, { schemaVersion: 1, checklist: ['B-item'] }, { schemaVersion: 1, summary: 'EXP_B', entries: [] })
    fixture.writeStableRef('g0001', g1.digest, 1)

    const cfgEnabled = parseRsiPolicyConfig({ enabled: true, rshHome })
    const cfgDisabled = parseRsiPolicyConfig({ enabled: false, rshHome })

    const sessionAId = SessionId('sess-a')
    const sessionBId = SessionId('sess-b')
    const resA = await resolveNewRootSessionPolicy(cfgEnabled, ws)
    expect(resA.kind).toBe('applied')
    if (resA.kind !== 'applied') throw new Error('expected applied')

    const eventA: SessionEvent = {
      type: 'policy/applied',
      seq: 0 as never,
      time: 1,
      data: buildPolicyAppliedEventData(sessionAId, resA),
    }

    // Move stable to B2
    fixture.writeStableRef('g0002', g2.digest, 2)
    const resB = await resolveNewRootSessionPolicy(cfgEnabled, ws)
    expect(resB.kind).toBe('applied')
    if (resB.kind !== 'applied') throw new Error('expected applied')

    const eventB: SessionEvent = {
      type: 'policy/applied',
      seq: 0 as never,
      time: 2,
      data: buildPolicyAppliedEventData(sessionBId, resB),
    }

    // Resume A while B2 is live -> must keep g0001!
    const resumedA = await resolveExistingSessionPolicy(cfgEnabled, [eventA], ws)
    expect(resumedA.kind).toBe('applied')
    if (resumedA.kind === 'applied') expect(resumedA.snapshot.generationId).toBe('g0001')

    // Child spawned from A while B2 is live -> must inherit g0001!
    const childA = await resolveInheritedSessionPolicy(cfgEnabled, resA.snapshot, sessionAId, ws)
    expect(childA.kind).toBe('applied')
    if (childA.kind === 'applied') {
      expect(childA.snapshot.generationId).toBe('g0001')
      expect(childA.inheritedFrom).toBe(sessionAId)
    }

    // Rollback stable to A3, then resume B -> must keep g0002!
    fixture.writeStableRef('g0001', g1.digest, 3)
    const resumedB = await resolveExistingSessionPolicy(cfgEnabled, [eventB], ws)
    expect(resumedB.kind).toBe('applied')
    if (resumedB.kind === 'applied') expect(resumedB.snapshot.generationId).toBe('g0002')

    // Disable policy: new session uses disabled/baseline, resuming pinned A refuses silently dropping policy
    expect((await resolveNewRootSessionPolicy(cfgDisabled, ws)).kind).toBe('disabled')
    await expect(resolveExistingSessionPolicy(cfgDisabled, [eventA], ws)).rejects.toMatchObject({
      code: 'POLICY_DISABLED_FOR_PINNED_SESSION',
    })

    // Unpinned historical baseline session stays baseline
    const oldBaselineEvent: SessionEvent = { type: 'turn/start', seq: 0 as never, time: 1, data: { turn: 1 } }
    const resumedOld = await resolveExistingSessionPolicy(cfgEnabled, [oldBaselineEvent], ws)
    expect(resumedOld).toEqual({ kind: 'baseline', workspaceId: null, reason: 'existing-unpinned-session' })

    // Revoking g0002 blocks resuming B
    fixture.writeRevokedRef(1, ['g0002'], [g2.digest])
    await expect(resolveExistingSessionPolicy(cfgEnabled, [eventB], ws)).rejects.toMatchObject({ code: 'REVOKED' })
  })

  it('enforces cross-repo isolation, symlinks, private key rejection in registry, store boundary, and prompt rendering', async () => {
    const sandbox = makeTempDir('rsi-sec-')
    const rshHome = join(sandbox, 'home')
    const ws = join(sandbox, 'ws')
    const rogueRepo = join(sandbox, 'rogue-repo')
    mkdirSync(ws, { recursive: true })
    mkdirSync(join(rogueRepo, '.rsi', 'store', 'refs'), { recursive: true })
    writeJson(join(rogueRepo, '.rsi', 'store', 'refs', 'stable.json'), { fake: true })

    const keyPair = makeEd25519TestPair()
    const fixture = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    const g1 = fixture.writeGen('g0001', null, null, {
      schemaVersion: 1,
      checklist: ['CHECK_ONE'],
      contextPreferences: { preferredInstructionFiles: ['AGENTS.md'], prioritizePaths: ['src/'], focusHints: ['FOCUS_ONE'] },
      toolGuidance: { read_file: 'GUIDANCE_READ', bash: 'GUIDANCE_BASH' },
    }, {
      schemaVersion: 1,
      summary: 'DO_NOT_LEAK_EXPERIENCE',
      entries: [],
    })
    fixture.writeStableRef('g0001', g1.digest, 1)

    const cfg = parseRsiPolicyConfig({ enabled: true, rshHome })

    // Rogue repo with .rsi/store is ignored (unregistered -> baseline)
    const rogueRes = await resolveNewRootSessionPolicy(cfg, rogueRepo)
    expect(rogueRes).toEqual({ kind: 'baseline', workspaceId: null, reason: 'workspace-unregistered' })

    // Nested .git repo inside trusted workspace must NOT inherit parent workspace policy
    const nestedClone = join(ws, 'nested-clone')
    mkdirSync(join(nestedClone, '.git'), { recursive: true })
    expect(await resolveNewRootSessionPolicy(cfg, nestedClone)).toEqual({
      kind: 'baseline',
      workspaceId: null,
      reason: 'workspace-unregistered',
    })

    // Prompt rendering never leaks experience text and respects allowedTools filter
    const loaded = await resolveNewRootSessionPolicy(cfg, ws)
    expect(loaded.kind).toBe('applied')
    if (loaded.kind === 'applied') {
      const rendered = renderPolicyContextMessage(loaded.snapshot, ['read_file'])
      expect(rendered).toBeDefined()
      const text = rendered?.content[0]?.type === 'text' ? rendered.content[0].text : ''
      expect(text).toContain('CHECK_ONE')
      expect(text).toContain('FOCUS_ONE')
      expect(text).toContain('GUIDANCE_READ')
      expect(text).not.toContain('GUIDANCE_BASH')
      expect(text).not.toContain('DO_NOT_LEAK_EXPERIENCE')
    }

    // Symlink at stable.json is rejected
    const realStable = join(fixture.storeRoot, 'refs', 'stable.json')
    const linkTarget = join(sandbox, 'outside-stable.json')
    writeFileSync(linkTarget, readFileSync(realStable))
    rmSync(realStable)
    symlinkSync(linkTarget, realStable)
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })

    // Registry containing private key PEM as publicKeyPem is rejected
    writeJson(join(rshHome, 'rsi', 'trusted-workspaces.json'), {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'ws-test',
        workspaceRoot: ws,
        storeRoot: fixture.storeRoot,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.privateKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    // Plugin registration smoke
    const ac = new AbortController()
    let provided: NativeRsiPolicy | undefined
    const installer = rsiPolicyPlugin.resolve({ enabled: false, rshHome })
    await installer({
      signal: ac.signal,
      provide(_name: string, service: NativeRsiPolicy) { provided = service },
    } as never)
    expect(provided?.enabled).toBe(false)
    expect(await provided?.resolveNewRoot(ws)).toEqual({ kind: 'disabled' })
    ac.abort()
    await expect(provided?.resolveNewRoot(ws)).rejects.toThrow('disposed')
    await expect(provided?.resolveExisting([], ws)).rejects.toThrow('disposed')
    await expect(provided?.resolveInherited({
      workspaceId: 'ws-test',
      generationId: 'g0001',
      revision: 1,
      manifestDigest: 'a'.repeat(64),
      policyDigest: 'a'.repeat(64),
      experienceDigest: null,
      allowedFields: ['checklist'],
      signerKeyId: 'signer-1',
      approverId: 'approver-1',
      policy: { schemaVersion: 1 },
    }, SessionId('p'), ws)).rejects.toThrow('disposed')
  })

  it('covers exhaustive config, parser, canonical, render, registry, anchor, manifest, and boundary error branches', async () => {
    // Index barrel runtime exports & defaults
    expect([
      ContextPreferencesSchema,
      DEFAULT_MAX_EXPERIENCE_BYTES,
      DEFAULT_MAX_MANIFEST_BYTES,
      DEFAULT_MAX_METADATA_BYTES,
      DEFAULT_MAX_POLICY_BYTES,
      ExperienceEntrySchema,
      ExperienceSnapshotV1Schema,
      GenerationManifestV1Schema,
      MutablePolicyFieldSchema,
      PolicySnapshotV1Schema,
      REF_V1_SIGNATURE_DOMAIN,
      REVOKED_V1_SIGNATURE_DOMAIN,
      RevokedRegistryV1Schema,
      RSI_MUTABLE_POLICY_FIELDS,
      RSI_POLICY_CONTEXT_SOURCE,
      StableRefV1Schema,
      TrustedRevokedAnchorSchema,
      TrustedSignerSchema,
      TrustedStableAnchorSchema,
      TrustedWorkspaceEntrySchema,
      TrustedWorkspaceRegistrySchema,
      RsiPolicyVerificationError,
    ].every(Boolean)).toBe(true)

    expect(parseRsiPolicyConfig().enabled).toBe(false)
    expect(parseRsiPolicyConfig({
      enabled: true,
      registryPath: './custom-reg.json',
      trustedStoreRoots: ['./store-root'],
    }).trustedStoreRoots).toHaveLength(1)

    // Canonical & strict JSON edge cases
    expect(compareUnicodeCodePoints('\u{1F680}a', '\u{1F680}b')).toBeLessThan(0)
    expect(() => assertEd25519SpkiPublicKey(123 as never)).toThrow(TypeError)
    for (const bad of [
      '{',
      '{1:2}',
      '{"a":"unterminated\\',
      '{"a":"\\u12',
      '{"a":"\\u12"}',
      '{"a":"\\uD800foo"}',
      '{"a":"\\uD800\\u0041"}',
      '{"a":',
      '{"a":tru}',
      '{"a":?}',
      '{"arr":[1 2]}',
      '{"a" 1}',
      '{"a":1 "b":2}',
      '{"a":-}',
      '{"a":"unterminated',
    ]) {
      expect(() => parseStrictJsonObject(Buffer.from(bad, 'utf8'))).toThrow(StrictJsonSyntaxError)
    }
    expect(parseStrictJsonObject(Buffer.from('{"empty":{},"emptyArr":[1, 2]}', 'utf8'))).toEqual({ empty: {}, emptyArr: [1, 2] })

    // Render empty/no-section and unsorted tool guidance branches
    expect(renderPolicyContextMessage({
      workspaceId: 'ws',
      generationId: 'g0001',
      revision: 1,
      manifestDigest: 'a'.repeat(64),
      policyDigest: 'a'.repeat(64),
      experienceDigest: null,
      allowedFields: ['checklist', 'contextPreferences', 'toolGuidance'],
      signerKeyId: 'signer-1',
      approverId: 'approver-1',
      policy: { schemaVersion: 1, checklist: [], contextPreferences: {}, toolGuidance: {} },
    })).toBeUndefined()
    const sortedGuidance = renderPolicyContextMessage({
      workspaceId: 'ws',
      generationId: 'g0001',
      revision: 1,
      manifestDigest: 'a'.repeat(64),
      policyDigest: 'a'.repeat(64),
      experienceDigest: null,
      allowedFields: ['toolGuidance'],
      signerKeyId: 'signer-1',
      approverId: 'approver-1',
      policy: { schemaVersion: 1, toolGuidance: { z_tool: 'Z', a_tool: 'A' } },
    })
    const gText = sortedGuidance?.content[0]?.type === 'text' ? sortedGuidance.content[0].text : ''
    expect(gText.indexOf('a_tool')).toBeLessThan(gText.indexOf('z_tool'))

    // Build workspace test harness
    const sandbox = makeTempDir('rsi-exhaustive-')
    const rshHome = join(sandbox, 'rsh-home')
    const ws = join(sandbox, 'ws')
    mkdirSync(join(ws, '.git'), { recursive: true })
    const keyPair = makeEd25519TestPair()
    const keyPair2 = makeEd25519TestPair()

    // Absent registry -> baseline(registry-absent)
    expect(await resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .toEqual({ kind: 'baseline', workspaceId: null, reason: 'registry-absent' })

    // Invalid registry JSON schema & duplicate workspaceId & duplicate workspaceRoot
    const customReg = join(sandbox, 'custom-reg.json')
    writeJson(customReg, { bad: true })
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome, registryPath: customReg }), ws))
      .rejects.toMatchObject({ code: 'REGISTRY_INVALID' })

    const regPath = join(rshHome, 'rsi', 'trusted-workspaces.json')
    writeJson(regPath, {
      schemaVersion: 1,
      workspaces: [
        {
          workspaceId: 'dup',
          workspaceRoot: ws,
          storeRoot: join(rshHome, 'rsi', 'stores', 'a'),
          enabled: true,
          trustedSigners: [{ keyId: 's1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
          trustedApprovers: ['a1'],
          allowedFields: ['checklist'],
        },
        {
          workspaceId: 'dup',
          workspaceRoot: join(sandbox, 'other'),
          storeRoot: join(rshHome, 'rsi', 'stores', 'b'),
          enabled: true,
          trustedSigners: [{ keyId: 's1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
          trustedApprovers: ['a1'],
          allowedFields: ['checklist'],
        },
      ],
    })
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .rejects.toMatchObject({ code: 'REGISTRY_INVALID' })

    mkdirSync(join(sandbox, 'ws-alias'), { recursive: true })
    const dupRootLink = join(sandbox, 'ws-alias-link')
    symlinkSync(ws, dupRootLink)
    writeJson(regPath, {
      schemaVersion: 1,
      workspaces: [
        {
          workspaceId: 'id-missing',
          workspaceRoot: join(sandbox, 'never-existed-dir'),
          storeRoot: join(rshHome, 'rsi', 'stores', 'missing'),
          enabled: true,
          trustedSigners: [{ keyId: 's1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
          trustedApprovers: ['a1'],
          allowedFields: ['checklist'],
        },
        {
          workspaceId: 'id-1',
          workspaceRoot: ws,
          storeRoot: join(rshHome, 'rsi', 'stores', 'a'),
          enabled: true,
          trustedSigners: [{ keyId: 's1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
          trustedApprovers: ['a1'],
          allowedFields: ['checklist'],
        },
        {
          workspaceId: 'id-2',
          workspaceRoot: dupRootLink,
          storeRoot: join(rshHome, 'rsi', 'stores', 'b'),
          enabled: true,
          trustedSigners: [{ keyId: 's1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
          trustedApprovers: ['a1'],
          allowedFields: ['checklist'],
        },
      ],
    })
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .rejects.toMatchObject({ code: 'REGISTRY_INVALID' })

    // Invalid workspaceRoot / cwd outside projectRoot -> unregistered baseline
    const fixture = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    const outsideDir = join(sandbox, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    expect(await resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), join(sandbox, 'missing-cwd')))
      .toEqual({ kind: 'baseline', workspaceId: null, reason: 'workspace-unregistered' })
    expect(await resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws, outsideDir))
      .toEqual({ kind: 'baseline', workspaceId: null, reason: 'workspace-unregistered' })

    // Workspace disabled in registry -> baseline(workspace-disabled)
    const disabledFix = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair, enabled: false })
    expect(await resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .toEqual({ kind: 'baseline', workspaceId: disabledFix.workspaceId, reason: 'workspace-disabled' })

    // Registry inside workspaceRoot, missing storeRoot, storeRoot inside workspaceRoot, symlink storeRoot, outside trustedStoreRoots
    const regInsideWs = join(ws, 'trusted-workspaces.json')
    writeJson(regInsideWs, {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'ws-test',
        workspaceRoot: ws,
        storeRoot: fixture.storeRoot,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome, registryPath: regInsideWs }), ws))
      .rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })

    rmSync(fixture.storeRoot, { recursive: true, force: true })
    makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    rmSync(fixture.storeRoot, { recursive: true, force: true })
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })

    const insideStore = join(ws, 'bad-store')
    mkdirSync(insideStore, { recursive: true })
    writeJson(regPath, {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'ws-test',
        workspaceRoot: ws,
        storeRoot: insideStore,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })

    const untrustedOutsideStore = join(sandbox, 'untrusted-store')
    mkdirSync(untrustedOutsideStore, { recursive: true })
    writeJson(regPath, {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'ws-test',
        workspaceRoot: ws,
        storeRoot: untrustedOutsideStore,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome, trustedStoreRoots: [join(sandbox, 'nonexistent')] }), ws))
      .rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })

    const linkStore = join(rshHome, 'rsi', 'stores', 'sym-store')
    mkdirSync(join(rshHome, 'rsi', 'stores'), { recursive: true })
    symlinkSync(untrustedOutsideStore, linkStore)
    writeJson(regPath, {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'ws-test',
        workspaceRoot: ws,
        storeRoot: linkStore,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })
    rmSync(linkStore, { force: true })

    // Re-create clean valid store & test refs/state/manifest failure modes
    const freshFix = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    const g1 = freshFix.writeGen('g0001', null, null, { schemaVersion: 1, checklist: ['OK'] }, { schemaVersion: 1, summary: 'exp', entries: [] })
    const cfg = parseRsiPolicyConfig({ enabled: true, rshHome })

    // Missing refs/stable.json
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REF_INVALID' })

    // Invalid schema refs/stable.json
    writeJson(join(freshFix.storeRoot, 'refs', 'stable.json'), { bad: 1 })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REF_INVALID' })

    // Directory instead of file at stable.json -> MANIFEST_INVALID, oversized -> OVERSIZED_ARTIFACT
    rmSync(join(freshFix.storeRoot, 'refs', 'stable.json'))
    mkdirSync(join(freshFix.storeRoot, 'refs', 'stable.json'), { recursive: true })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'MANIFEST_INVALID' })
    rmSync(join(freshFix.storeRoot, 'refs', 'stable.json'), { recursive: true })

    // Wrong workspaceId, untrusted signer, bad sig on stable.json
    const writeCustomStable = (overrides: Record<string, unknown>, sigKey = keyPair.privateKey) => {
      const body = {
        schemaVersion: 1,
        workspaceId: 'ws-test',
        generation: 'g0001',
        manifestDigest: g1.digest,
        revision: 1,
        updatedAt: '2026-12-16T10:01:00Z',
        by: 'manual-test',
        reason: 'r',
        signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:01:00Z' },
        ...overrides,
      }
      writeJson(join(freshFix.storeRoot, 'refs', 'stable.json'), {
        ...body,
        signature: signBase64(sigKey, refV1SigningMessage(body)),
      })
    }
    writeCustomStable({ workspaceId: 'other-ws' })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })

    writeCustomStable({ signer: { keyId: 'unknown-signer', algorithm: 'ed25519', signedAt: '2026-12-16T10:01:00Z' } })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    writeCustomStable({}, keyPair2.privateKey)
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    // Valid rev 1
    freshFix.writeStableRef('g0001', g1.digest, 1, 'initial')
    expect((await resolveNewRootSessionPolicy(cfg, ws)).kind).toBe('applied')

    // Same revision (1) with altered reason -> ROLLBACK_OR_REPLAY
    freshFix.writeStableRef('g0001', g1.digest, 1, 'tampered-reason')
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'ROLLBACK_OR_REPLAY' })

    // minStableRevision & trustedStableAnchor checks
    freshFix.writeStableRef('g0001', g1.digest, 2, 'rev2')
    makeSignedStoreFixture({
      rshHome,
      workspaceRoot: ws,
      keyPair,
      registryOverrides: { minStableRevision: 5 },
    })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'ROLLBACK_OR_REPLAY' })

    makeSignedStoreFixture({
      rshHome,
      workspaceRoot: ws,
      keyPair,
      registryOverrides: { trustedStableAnchor: { revision: 5, manifestDigest: g1.digest } },
    })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'ROLLBACK_OR_REPLAY' })

    freshFix.writeStableRef('g0001', g1.digest, 5, 'rev5')
    makeSignedStoreFixture({
      rshHome,
      workspaceRoot: ws,
      keyPair,
      registryOverrides: { trustedStableAnchor: { revision: 5, manifestDigest: 'b'.repeat(64) } },
    })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'ROLLBACK_OR_REPLAY' })

    // Reset with valid matching trustedStableAnchor & trustedRevokedAnchor (both at revision > anchor.revision)
    makeSignedStoreFixture({
      rshHome,
      workspaceRoot: ws,
      keyPair,
      registryOverrides: { trustedStableAnchor: { revision: 4, manifestDigest: g1.digest } },
    })
    expect((await resolveNewRootSessionPolicy(cfg, ws)).kind).toBe('applied')

    // Revocation anchors & tamper edge cases
    makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair, registryOverrides: { minRevokedRevision: 2 } })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })

    // Write bad/untrusted revoked refs
    writeJson(join(freshFix.storeRoot, 'refs', 'revoked.json'), { bad: 1 })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED' })

    const writeCustomRevoked = (overrides: Record<string, unknown>, sigKey = keyPair.privateKey) => {
      const body = {
        schemaVersion: 1,
        workspaceId: 'ws-test',
        revision: 1,
        updatedAt: '2026-12-16T10:02:00Z',
        revokedGenerations: [],
        revokedManifestDigests: [],
        revokedSignerKeyIds: [],
        reason: 'test',
        signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:02:00Z' },
        ...overrides,
      }
      writeJson(join(freshFix.storeRoot, 'refs', 'revoked.json'), {
        ...body,
        signature: signBase64(sigKey, revokedV1SigningMessage(body)),
      })
    }
    writeCustomRevoked({ workspaceId: 'wrong-ws' })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED' })
    writeCustomRevoked({ signer: { keyId: 'unknown', algorithm: 'ed25519', signedAt: '2026-12-16T10:02:00Z' } })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })
    writeCustomRevoked({}, keyPair2.privateKey)
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    // minRevokedRevision below & trustedRevokedAnchor below & digest mismatch
    writeCustomRevoked({ revision: 1 })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })

    makeSignedStoreFixture({
      rshHome,
      workspaceRoot: ws,
      keyPair,
      registryOverrides: { trustedRevokedAnchor: { revision: 2, canonicalDigest: 'c'.repeat(64) } },
    })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })
    writeCustomRevoked({ revision: 2 })
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })

    // Persist clean revoked rev 2 carrying a revoked digest & signer key, then downgrade rev 1, then drop digest/signer
    makeSignedStoreFixture({
      rshHome,
      workspaceRoot: ws,
      keyPair,
      registryOverrides: { trustedRevokedAnchor: { revision: 1, canonicalDigest: 'c'.repeat(64) } },
    })
    const dummyDigest = 'd'.repeat(64)
    freshFix.writeRevokedRef(2, [], [dummyDigest], ['revoked-key'])
    expect((await resolveNewRootSessionPolicy(cfg, ws)).kind).toBe('applied')
    makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    freshFix.writeRevokedRef(1, [], [dummyDigest], ['revoked-key'])
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })
    freshFix.writeRevokedRef(3, [], [], ['revoked-key'])
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })
    freshFix.writeRevokedRef(3, [], [dummyDigest], [])
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'REVOKED_STATE_TAMPERED' })

    // Assert revoked on manifestDigest & signerKeyId directly via pinned resume
    const cleanPinEvent = (genId = 'g0001', overrides: Record<string, unknown> = {}): SessionEvent => ({
      type: 'policy/applied',
      seq: 0 as never,
      time: 1,
      data: {
        schemaVersion: 1,
        sessionId: SessionId('pin-1'),
        workspaceId: 'ws-test',
        status: 'applied',
        generationId: genId,
        revision: 5,
        manifestDigest: g1.digest,
        policyDigest: g1.policyDigest,
        experienceDigest: g1.experienceDigest,
        allowedFields: ['checklist'],
        signerKeyId: 'signer-1',
        approverId: 'approver-1',
        ...overrides,
      },
    })
    freshFix.writeRevokedRef(3, [], [dummyDigest, g1.digest], ['revoked-key'])
    await expect(resolveExistingSessionPolicy(cfg, [cleanPinEvent()], ws)).rejects.toMatchObject({ code: 'REVOKED' })
    freshFix.writeRevokedRef(4, [], [dummyDigest, g1.digest], ['revoked-key', 'signer-2'])
    // Revoke signer-1 on rev 5 for a brand-new sandbox where only signer-1 signed g0001
    const s2Box = makeTempDir('rsi-manifest-errs-')
    const s2Home = join(s2Box, 'home')
    const s2Ws = join(s2Box, 'ws')
    mkdirSync(s2Ws, { recursive: true })
    const f2 = makeSignedStoreFixture({ rshHome: s2Home, workspaceRoot: s2Ws, keyPair })
    const g2a = f2.writeGen('g0001', null, null, { schemaVersion: 1, checklist: ['C'] }, null)
    const cfg2 = parseRsiPolicyConfig({ enabled: true, rshHome: s2Home })

    // Manifest error permutations via resolveExistingSessionPolicy / verifyAndLoadGeneration
    const pinEvent = (overrides: Record<string, unknown> = {}): SessionEvent => ({
      type: 'policy/applied',
      seq: 0 as never,
      time: 1,
      data: {
        schemaVersion: 1,
        sessionId: SessionId('pin-2'),
        workspaceId: 'ws-test',
        status: 'applied',
        generationId: 'g0001',
        revision: 1,
        manifestDigest: g2a.digest,
        policyDigest: g2a.policyDigest,
        experienceDigest: null,
        allowedFields: ['checklist'],
        signerKeyId: 'signer-1',
        approverId: 'approver-1',
        ...overrides,
      },
    })

    // Baseline pinned & corrupt pinned event & unpinned disabled & missing registry / wrong ws / disabled ws on resume & child
    expect(await resolveExistingSessionPolicy(cfg2, [pinEvent({ status: 'baseline', degradeReason: 'x' })], s2Ws))
      .toEqual({ kind: 'baseline', workspaceId: 'ws-test', reason: 'x' })
    expect(await resolveExistingSessionPolicy(cfg2, [pinEvent({ status: 'baseline', degradeReason: undefined })], s2Ws))
      .toEqual({ kind: 'baseline', workspaceId: 'ws-test', reason: 'pinned-baseline' })
    expect(await resolveExistingSessionPolicy(parseRsiPolicyConfig({ enabled: false, rshHome: s2Home }), [
      { type: 'turn/start', seq: 0 as never, time: 1, data: { turn: 1 } },
    ], s2Ws)).toEqual({ kind: 'disabled' })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: null })], s2Ws))
      .rejects.toMatchObject({ code: 'PINNED_MISMATCH' })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ workspaceId: 'other-ws' })], s2Ws))
      .rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent()], join(s2Box, 'unreg')))
      .rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })
    await expect(resolveExistingSessionPolicy(
      parseRsiPolicyConfig({ enabled: false, rshHome: s2Home }),
      [pinEvent()],
      s2Ws,
    )).rejects.toMatchObject({ code: 'POLICY_DISABLED_FOR_PINNED_SESSION' })

    const fakeParentSnap = {
      workspaceId: 'ws-test',
      generationId: 'g0001',
      revision: 1,
      manifestDigest: g2a.digest,
      policyDigest: g2a.policyDigest,
      experienceDigest: null,
      allowedFields: ['checklist'] as const,
      signerKeyId: 'signer-1',
      approverId: 'approver-1',
      policy: { schemaVersion: 1 as const, checklist: ['C'] },
    }
    await expect(resolveInheritedSessionPolicy(
      parseRsiPolicyConfig({ enabled: false, rshHome: s2Home }),
      fakeParentSnap,
      SessionId('p'),
      s2Ws,
    )).rejects.toMatchObject({ code: 'POLICY_DISABLED_FOR_PINNED_SESSION' })
    await expect(resolveInheritedSessionPolicy(cfg2, fakeParentSnap, SessionId('p'), join(s2Box, 'unreg')))
      .rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })
    makeSignedStoreFixture({ rshHome: s2Home, workspaceRoot: s2Ws, keyPair, enabled: false })
    await expect(resolveInheritedSessionPolicy(cfg2, fakeParentSnap, SessionId('p'), s2Ws))
      .rejects.toMatchObject({ code: 'POLICY_DISABLED_FOR_PINNED_SESSION' })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent()], s2Ws))
      .rejects.toMatchObject({ code: 'POLICY_DISABLED_FOR_PINNED_SESSION' })

    rmSync(join(s2Home, 'rsi', 'trusted-workspaces.json'))
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent()], s2Ws)).rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })
    await expect(resolveInheritedSessionPolicy(cfg2, fakeParentSnap, SessionId('p'), s2Ws)).rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })

    // Re-enable workspace in s2Home and verify bad genId / manifest checks
    makeSignedStoreFixture({ rshHome: s2Home, workspaceRoot: s2Ws, keyPair })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'bad-gen' })], s2Ws))
      .rejects.toMatchObject({ code: 'MANIFEST_INVALID' })

    // Oversized policy file -> OVERSIZED_ARTIFACT
    await expect(resolveExistingSessionPolicy(
      parseRsiPolicyConfig({ enabled: true, rshHome: s2Home, maxManifestBytes: 2048, maxPolicyBytes: 512, maxExperienceBytes: 512 }),
      [pinEvent()],
      s2Ws,
    )).resolves.toMatchObject({ kind: 'applied' })
    const gBig = f2.writeGen('g0002', null, null, { schemaVersion: 1, checklist: ['X'.repeat(600)] }, null)
    await expect(resolveExistingSessionPolicy(
      parseRsiPolicyConfig({ enabled: true, rshHome: s2Home, maxPolicyBytes: 512 }),
      [pinEvent({ generationId: 'g0002', manifestDigest: gBig.digest, policyDigest: gBig.policyDigest })],
      s2Ws,
    )).rejects.toMatchObject({ code: 'OVERSIZED_ARTIFACT' })

    // Invalid manifest schema & mismatched workspaceId / generationId / digest / approver / verification / range / digests / exp
    writeJson(join(f2.storeRoot, 'generations', 'g0003', 'manifest.v1.json'), { bad: true })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0003' })], s2Ws))
      .rejects.toMatchObject({ code: 'MANIFEST_INVALID' })

    const gMismatchWs = f2.writeGen('g0004', null, null, { schemaVersion: 1, checklist: ['A'] }, null, { workspaceId: 'ws-other' })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0004', manifestDigest: gMismatchWs.digest })], s2Ws))
      .rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })

    const gMismatchGen = f2.writeGen('g0005', null, null, { schemaVersion: 1, checklist: ['A'] }, null, { generationId: 'g0099' })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0005', manifestDigest: gMismatchGen.digest })], s2Ws))
      .rejects.toMatchObject({ code: 'MANIFEST_INVALID' })

    const gBadDigest = f2.writeGen('g0006', null, null, { schemaVersion: 1, checklist: ['A'] }, null)
    const m6Path = join(f2.storeRoot, 'generations', 'g0006', 'manifest.v1.json')
    const m6 = JSON.parse(readFileSync(m6Path, 'utf8')) as Record<string, unknown>
    m6.manifestDigest = 'f'.repeat(64)
    writeJson(m6Path, m6)
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0006', manifestDigest: gBadDigest.digest })], s2Ws))
      .rejects.toMatchObject({ code: 'DIGEST_MISMATCH' })

    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ manifestDigest: 'e'.repeat(64) })], s2Ws))
      .rejects.toMatchObject({ code: 'PINNED_MISMATCH' })

    const gUntrustedSigner = f2.writeGen('g0007', null, null, { schemaVersion: 1, checklist: ['A'] }, null, {
      signer: { keyId: 'unknown-s', algorithm: 'ed25519', signedAt: '2026-12-16T10:00:00Z' },
    })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0007', manifestDigest: gUntrustedSigner.digest })], s2Ws))
      .rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    const gUntrustedApprover = f2.writeGen('g0008', null, null, { schemaVersion: 1, checklist: ['A'] }, null, {
      approver: { id: 'evil-approver', mode: 'manual', approvedAt: '2026-12-16T10:00:00Z' },
    })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0008', manifestDigest: gUntrustedApprover.digest })], s2Ws))
      .rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })

    const gFailedVerify = f2.writeGen('g0009', null, null, { schemaVersion: 1, checklist: ['A'] }, null, {
      verification: { verdictId: 'v', passed: false, evaluatedAt: '2026-12-16T10:00:00Z' },
    })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0009', manifestDigest: gFailedVerify.digest })], s2Ws))
      .rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED' })

    const gBadRange = f2.writeGen('g0010', null, null, { schemaVersion: 1, checklist: ['A'] }, null, {
      compatibleRange: { minSessionFormat: 99, maxSessionFormat: 99, minPolicySchemaVersion: 1, maxPolicySchemaVersion: 1 },
    })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0010', manifestDigest: gBadRange.digest })], s2Ws))
      .rejects.toMatchObject({ code: 'INCOMPATIBLE_RANGE' })

    makeSignedStoreFixture({ rshHome: s2Home, workspaceRoot: s2Ws, keyPair, allowedFields: ['checklist'] })
    const gFieldNotAllowed = f2.writeGen('g0011', null, null, { schemaVersion: 1, checklist: ['A'] }, null, {
      allowedFields: ['toolGuidance'],
    })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0011', manifestDigest: gFieldNotAllowed.digest })], s2Ws))
      .rejects.toMatchObject({ code: 'DISALLOWED_FIELD' })
    makeSignedStoreFixture({ rshHome: s2Home, workspaceRoot: s2Ws, keyPair })

    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ policyDigest: 'a'.repeat(64) })], s2Ws))
      .rejects.toMatchObject({ code: 'PINNED_MISMATCH' })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ experienceDigest: 'a'.repeat(64) })], s2Ws))
      .rejects.toMatchObject({ code: 'PINNED_MISMATCH' })

    // Invalid policy schema & tampered experience digest & invalid experience schema
    const gBadPolicySchema = f2.writeGen('g0012', null, null, { schemaVersion: 1, checklist: 'not-array' }, null)
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0012', manifestDigest: gBadPolicySchema.digest, policyDigest: gBadPolicySchema.policyDigest })], s2Ws))
      .rejects.toMatchObject({ code: 'DISALLOWED_FIELD' })

    const gWithExp = f2.writeGen('g0013', null, null, { schemaVersion: 1, checklist: ['A'] }, { badExp: true })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({
      generationId: 'g0013',
      manifestDigest: gWithExp.digest,
      policyDigest: gWithExp.policyDigest,
      experienceDigest: gWithExp.experienceDigest,
    })], s2Ws)).rejects.toMatchObject({ code: 'MANIFEST_INVALID' })

    writeFileSync(join(f2.storeRoot, 'generations', 'g0013', 'experience.json'), '{"tampered":true}')
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({
      generationId: 'g0013',
      manifestDigest: gWithExp.digest,
      policyDigest: gWithExp.policyDigest,
      experienceDigest: gWithExp.experienceDigest,
    })], s2Ws)).rejects.toMatchObject({ code: 'DIGEST_MISMATCH' })

    // Inherited parentSessionId preserved on pinned resume
    const inheritedPin = pinEvent({ parentSessionId: SessionId('parent-root') })
    await expect(resolveExistingSessionPolicy(cfg2, [inheritedPin], s2Ws)).resolves.toMatchObject({
      kind: 'applied',
      inheritedFrom: SessionId('parent-root'),
    })

    // Malformed JSON syntax inside manifest.v1.json (parseStrictObject catch)
    mkdirSync(join(f2.storeRoot, 'generations', 'g0014'), { recursive: true })
    writeFileSync(join(f2.storeRoot, 'generations', 'g0014', 'manifest.v1.json'), '{bad')
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0014' })], s2Ws))
      .rejects.toMatchObject({ code: 'MANIFEST_INVALID' })

    // EACCES inside readBoundedRegularFile
    const m14Path = join(f2.storeRoot, 'generations', 'g0014', 'manifest.v1.json')
    chmodSync(m14Path, 0o000)
    try {
      await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({ generationId: 'g0014' })], s2Ws))
        .rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })
    } finally {
      chmodSync(m14Path, 0o600)
    }

    // Missing nested snapshot file & dot path escaping genDir
    const gMissingSub = f2.writeGen('g0015', null, null, { schemaVersion: 1, checklist: ['A'] }, null, {
      policySnapshot: { digest: 'a'.repeat(64), path: 'missing-sub/policy.json' },
    })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({
      generationId: 'g0015',
      manifestDigest: gMissingSub.digest,
      policyDigest: 'a'.repeat(64),
    })], s2Ws)).rejects.toMatchObject({ code: 'MANIFEST_MISSING_OR_LEGACY' })

    const gDotPath = f2.writeGen('g0016', null, null, { schemaVersion: 1, checklist: ['A'] }, null, {
      policySnapshot: { digest: 'a'.repeat(64), path: '.' },
    })
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent({
      generationId: 'g0016',
      manifestDigest: gDotPath.digest,
      policyDigest: 'a'.repeat(64),
    })], s2Ws)).rejects.toMatchObject({ code: 'MANIFEST_INVALID' })

    // Revoke by signerKeyId
    f2.writeRevokedRef(1, [], [], ['signer-1'])
    await expect(resolveExistingSessionPolicy(cfg2, [pinEvent()], s2Ws)).rejects.toMatchObject({ code: 'REVOKED' })

    // Corrupt persisted watermark state -> REGISTRY_INVALID
    const stateDir = join(s2Home, 'rsi', 'state')
    const stateFile = join(stateDir, `${sha256Hex(Buffer.from(`ws-test\0${f2.storeRoot}`, 'utf8')).slice(0, 32)}.json`)
    writeJson(stateFile, { schemaVersion: 1, workspaceId: 'other', storeRoot: f2.storeRoot, stable: null, revoked: null })
    await expect(resolveNewRootSessionPolicy(cfg2, s2Ws)).rejects.toMatchObject({ code: 'REGISTRY_INVALID' })
    writeJson(stateFile, { badState: true })
    await expect(resolveNewRootSessionPolicy(cfg2, s2Ws)).rejects.toMatchObject({ code: 'REGISTRY_INVALID' })

    // Symlink state file, non-dir storeRoot, symlinked rshHome baseDir, empty events
    rmSync(stateFile)
    const targetState = join(s2Box, 'target-state.json')
    writeJson(targetState, { schemaVersion: 1, workspaceId: 'ws-test', storeRoot: f2.storeRoot, stable: null, revoked: null })
    symlinkSync(targetState, stateFile)
    await expect(resolveNewRootSessionPolicy(cfg2, s2Ws)).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })
    rmSync(stateFile)

    const linkRshHome = join(s2Box, 'link-rsh-home')
    symlinkSync(s2Home, linkRshHome)
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome: linkRshHome }), s2Ws))
      .rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })

    const fileAsStore = join(s2Box, 'file-store')
    writeFileSync(fileAsStore, 'not-dir')
    const customRegFileStore = join(s2Box, 'reg-file-store.json')
    writeJson(customRegFileStore, {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'ws-test',
        workspaceRoot: s2Ws,
        storeRoot: fileAsStore,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    await expect(resolveNewRootSessionPolicy(
      parseRsiPolicyConfig({ enabled: true, rshHome: s2Home, registryPath: customRegFileStore, trustedStoreRoots: [fileAsStore] }),
      s2Ws,
    )).rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })

    // Empty events resolves as new root session (disabled when disabled)
    expect(await resolveExistingSessionPolicy(parseRsiPolicyConfig({ enabled: false, rshHome: s2Home }), [], s2Ws))
      .toEqual({ kind: 'disabled' })
  })

  it('rejects leaf and parent-directory symlinks across authorized stores and matches sentinel dev/ino on positive fd open', async () => {
    const sandbox = makeTempDir('rsi-symlink-paths-')
    const rshHome = join(sandbox, 'rsh-home')
    const ws = join(sandbox, 'ws')
    mkdirSync(join(ws, '.git'), { recursive: true })
    const keyPair = makeEd25519TestPair()
    const fixture = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    const policyBody = { schemaVersion: 1, checklist: ['SENTINEL_SAFE_ITEM'] }
    const g1 = fixture.writeGen('g0001', null, null, policyBody, { schemaVersion: 1, summary: 'exp', entries: [] })
    fixture.writeStableRef('g0001', g1.digest, 1)

    const cfg = parseRsiPolicyConfig({ enabled: true, rshHome })

    // 1. Leaf symlink (generations/g0001/policy.json -> external sentinel matching valid policy bytes)
    const outsideSentinel = join(sandbox, 'outside-policy-sentinel.json')
    writeFileSync(outsideSentinel, readFileSync(join(fixture.storeRoot, 'generations', 'g0001', 'policy.json')))
    const leafPolicyPath = join(fixture.storeRoot, 'generations', 'g0001', 'policy.json')
    rmSync(leafPolicyPath)
    symlinkSync(outsideSentinel, leafPolicyPath)

    // Positive control: direct fd open through the leaf symlink resolves the exact sentinel (dev, ino)
    const expectedLeafStat = statSync(outsideSentinel)
    const leafFd = openSync(leafPolicyPath, 'r')
    try {
      const fdStat = fstatSync(leafFd)
      expect(fdStat.dev).toBe(expectedLeafStat.dev)
      expect(fdStat.ino).toBe(expectedLeafStat.ino)
    } finally {
      closeSync(leafFd)
    }

    // Loader fails closed BEFORE opening leaf symlink
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })
    rmSync(leafPolicyPath)
    writeFileSync(leafPolicyPath, readFileSync(outsideSentinel))

    // 2. Parent directory symlink (generations/g0001 -> external dir; refs -> external refs dir)
    const outsideGenDir = join(sandbox, 'outside-gen-dir')
    cpSync(join(fixture.storeRoot, 'generations', 'g0001'), outsideGenDir, { recursive: true })
    rmSync(join(fixture.storeRoot, 'generations', 'g0001'), { recursive: true, force: true })
    symlinkSync(outsideGenDir, join(fixture.storeRoot, 'generations', 'g0001'))

    const expectedParentLeafStat = statSync(join(outsideGenDir, 'policy.json'))
    const parentFd = openSync(join(fixture.storeRoot, 'generations', 'g0001', 'policy.json'), 'r')
    try {
      const fdStat = fstatSync(parentFd)
      expect(fdStat.dev).toBe(expectedParentLeafStat.dev)
      expect(fdStat.ino).toBe(expectedParentLeafStat.ino)
    } finally {
      closeSync(parentFd)
    }

    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })
    rmSync(join(fixture.storeRoot, 'generations', 'g0001'))
    cpSync(outsideGenDir, join(fixture.storeRoot, 'generations', 'g0001'), { recursive: true })

    // 3. Parent refs/ directory symlink
    const outsideRefsDir = join(sandbox, 'outside-refs-dir')
    cpSync(join(fixture.storeRoot, 'refs'), outsideRefsDir, { recursive: true })
    rmSync(join(fixture.storeRoot, 'refs'), { recursive: true, force: true })
    symlinkSync(outsideRefsDir, join(fixture.storeRoot, 'refs'))
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })
    rmSync(join(fixture.storeRoot, 'refs'))
    cpSync(outsideRefsDir, join(fixture.storeRoot, 'refs'), { recursive: true })

    // Confirm real authorized non-symlinked store loads cleanly once symlinks are removed
    const cleanRes = await resolveNewRootSessionPolicy(cfg, ws)
    expect(cleanRes.kind).toBe('applied')
  })

  it('rejects explicit registryPath with upper-ancestor symlinks or workspace scope before opening fd and blocks drive paths', async () => {
    const sandbox = makeTempDir('rsi-reg-upper-link-')
    const rshHome = join(sandbox, 'rsh-home')
    const ws = join(sandbox, 'ws')
    mkdirSync(join(ws, '.git'), { recursive: true })
    mkdirSync(rshHome, { recursive: true })

    // Poisoned registry inside workspace .rsi/ (unreadable JSON so reading it would fail with REGISTRY_INVALID)
    const wsRsiDir = join(ws, '.rsi', 'nested')
    mkdirSync(wsRsiDir, { recursive: true })
    const wsRegTarget = join(wsRsiDir, 'trusted-workspaces.json')
    writeFileSync(wsRegTarget, '{ invalid-poison-must-never-be-read', 'utf8')
    // Also mark unreadable on POSIX to prove open() is never even attempted
    chmodSync(wsRegTarget, 0o000)

    try {
      const upperLink = join(sandbox, 'upper-link')
      symlinkSync(join(ws, '.rsi'), upperLink)
      const linkedRegPath = join(upperLink, 'nested', 'trusted-workspaces.json')

      // Positive control: opening through upperLink/nested/trusted-workspaces.json fails with EACCES at the target inode,
      // confirming the symlink chain points to ws/.rsi/nested/trusted-workspaces.json (dev/ino match when readable).
      chmodSync(wsRegTarget, 0o600)
      const expectedTargetStat = statSync(wsRegTarget)
      const fd = openSync(linkedRegPath, 'r')
      try {
        const fdStat = fstatSync(fd)
        expect(fdStat.dev).toBe(expectedTargetStat.dev)
        expect(fdStat.ino).toBe(expectedTargetStat.ino)
      } finally {
        closeSync(fd)
      }
      chmodSync(wsRegTarget, 0o000)

      await expect(resolveNewRootSessionPolicy(
        parseRsiPolicyConfig({ enabled: true, rshHome, registryPath: linkedRegPath }),
        ws,
      )).rejects.toMatchObject({ code: 'SYMLINK_FORBIDDEN' })

      await expect(resolveNewRootSessionPolicy(
        parseRsiPolicyConfig({ enabled: true, rshHome, registryPath: wsRegTarget }),
        ws,
      )).rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })
    } finally {
      chmodSync(wsRegTarget, 0o600)
    }

    // Cross-platform out-of-bounds relative paths (Windows drive letters, UNC/backslashes, dot segments)
    for (const badPath of ['C:policy.json', 'C:/policy.json', 'd:sub/policy.json', './policy.json', 'policy.json/', 'a\\b.json', 'sub/../policy.json', '.']) {
      expect(ContextPreferencesSchema.safeParse({ preferredInstructionFiles: [badPath] }).success).toBe(false)
    }
    expect(ContextPreferencesSchema.safeParse({ prioritizePaths: ['rsh/Engine/core/'] }).success).toBe(true)
    expect(ContextPreferencesSchema.safeParse({ prioritizePaths: ['C:/rsh/'] }).success).toBe(false)

    // Schema parity with export_v1.py: duplicate allowedFields and schemaVersion-only empty policy.json fail closed
    const keyPair = makeEd25519TestPair()
    const fixture = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    const gEmpty = fixture.writeGen('g0001', null, null, { schemaVersion: 1 }, null)
    fixture.writeStableRef('g0001', gEmpty.digest, 1)
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .rejects.toMatchObject({ code: 'DISALLOWED_FIELD' })

    const gBadDrivePath = fixture.writeGen('g0002', null, null, { schemaVersion: 1, checklist: ['OK'] }, null)
    const badManifestPath = join(fixture.storeRoot, 'generations', 'g0002', 'manifest.v1.json')
    const badManifest = JSON.parse(readFileSync(badManifestPath, 'utf8')) as Record<string, unknown>
    badManifest.policySnapshot = { digest: gBadDrivePath.policyDigest, path: 'C:policy.json' }
    badManifest.manifestDigest = computeManifestV1Digest(badManifest)
    badManifest.signature = signBase64(keyPair.privateKey, manifestV1SigningMessage(String(badManifest.manifestDigest)))
    writeJson(badManifestPath, badManifest)
    fixture.writeStableRef('g0002', String(badManifest.manifestDigest), 2)
    await expect(resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome }), ws))
      .rejects.toMatchObject({ code: 'MANIFEST_INVALID' })
  })

  it('re-verifies current signers, revocations, approvers, allowedFields, and artifact digests on child inheritance without switching to stable', async () => {
    const sandbox = makeTempDir('rsi-inherit-trust-')
    const rshHome = join(sandbox, 'rsh-home')
    const ws = join(sandbox, 'ws')
    mkdirSync(join(ws, '.git'), { recursive: true })
    const keyPair1 = makeEd25519TestPair()
    const keyPair2 = makeEd25519TestPair()
    const fixture = makeSignedStoreFixture({
      rshHome,
      workspaceRoot: ws,
      keyPair: keyPair1,
      allowedFields: ['checklist', 'toolGuidance'],
    })
    const g1 = fixture.writeGen(
      'g0001',
      null,
      null,
      { schemaVersion: 1, checklist: ['PARENT_A'], toolGuidance: { read_file: 'READ_A' } },
      { schemaVersion: 1, summary: 'expA', entries: [] },
      { allowedFields: ['checklist', 'toolGuidance'] },
    )
    const g2 = fixture.writeGen(
      'g0002',
      'g0001',
      g1.digest,
      { schemaVersion: 1, checklist: ['STABLE_B'], toolGuidance: { read_file: 'READ_B' } },
      null,
      { allowedFields: ['checklist', 'toolGuidance'] },
    )
    fixture.writeStableRef('g0001', g1.digest, 1)

    const cfg = parseRsiPolicyConfig({ enabled: true, rshHome })
    const rootRes = await resolveNewRootSessionPolicy(cfg, ws)
    expect(rootRes.kind).toBe('applied')
    if (rootRes.kind !== 'applied') throw new Error('expected applied parent snapshot')
    const parentSnapshot = rootRes.snapshot
    const parentId = SessionId('parent-root-a1')

    // Flip stable to B2 (rev 2); child still inherits A1 cleanly
    fixture.writeStableRef('g0002', g2.digest, 2)
    const cleanInherited = await resolveInheritedSessionPolicy(cfg, parentSnapshot, parentId, ws)
    expect(cleanInherited).toMatchObject({
      kind: 'applied',
      inheritedFrom: parentId,
      snapshot: { generationId: 'g0001', manifestDigest: g1.digest },
    })

    const writeRegistryWith = (opts: {
      signers: readonly { keyId: string; algorithm: 'ed25519'; publicKeyPem: string }[]
      approvers?: readonly string[]
      allowedFields?: readonly ('checklist' | 'contextPreferences' | 'toolGuidance')[]
    }) => {
      writeJson(join(rshHome, 'rsi', 'trusted-workspaces.json'), {
        schemaVersion: 1,
        workspaces: [{
          workspaceId: fixture.workspaceId,
          workspaceRoot: ws,
          storeRoot: fixture.storeRoot,
          enabled: true,
          trustedSigners: [...opts.signers],
          trustedApprovers: [...(opts.approvers ?? ['approver-1'])],
          allowedFields: [...(opts.allowedFields ?? ['checklist', 'toolGuidance'])],
        }],
      })
    }

    // 1. Remove old signer-1 -> rejects SIGNATURE_INVALID (never switches to stable B2)
    writeRegistryWith({ signers: [{ keyId: 'signer-2', algorithm: 'ed25519', publicKeyPem: keyPair2.publicKey }] })
    await expect(resolveInheritedSessionPolicy(cfg, parentSnapshot, parentId, ws))
      .rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    // 2. Restore signer-1 + add signer-2, then sign refs/revoked.json with new key signer-2 revoking g0001 -> REVOKED
    writeRegistryWith({
      signers: [
        { keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair1.publicKey },
        { keyId: 'signer-2', algorithm: 'ed25519', publicKeyPem: keyPair2.publicKey },
      ],
    })
    const revokedBody = {
      schemaVersion: 1 as const,
      workspaceId: fixture.workspaceId,
      revision: 1,
      updatedAt: '2026-12-16T12:00:00Z',
      revokedGenerations: ['g0001'],
      revokedManifestDigests: [],
      revokedSignerKeyIds: [],
      reason: 'Rotated key signer-2 revokes g0001',
      signer: { keyId: 'signer-2', algorithm: 'ed25519' as const, signedAt: '2026-12-16T12:00:00Z' },
    }
    writeJson(join(fixture.storeRoot, 'refs', 'revoked.json'), {
      ...revokedBody,
      signature: signBase64(keyPair2.privateKey, revokedV1SigningMessage(revokedBody)),
    })
    await expect(resolveInheritedSessionPolicy(cfg, parentSnapshot, parentId, ws))
      .rejects.toMatchObject({ code: 'REVOKED' })

    // Reset fresh state for approver / allowedFields / tamper checks
    rmSync(join(fixture.storeRoot, 'refs', 'revoked.json'))
    rmSync(join(rshHome, 'rsi', 'state'), { recursive: true, force: true })

    // 3. Approver removed -> WORKSPACE_UNTRUSTED
    writeRegistryWith({
      signers: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair1.publicKey }],
      approvers: ['other-approver'],
    })
    await expect(resolveInheritedSessionPolicy(cfg, parentSnapshot, parentId, ws))
      .rejects.toMatchObject({ code: 'WORKSPACE_UNTRUSTED' })

    // 4. Allowed fields narrowed -> DISALLOWED_FIELD
    writeRegistryWith({
      signers: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair1.publicKey }],
      allowedFields: ['checklist'],
    })
    await expect(resolveInheritedSessionPolicy(cfg, parentSnapshot, parentId, ws))
      .rejects.toMatchObject({ code: 'DISALLOWED_FIELD' })

    // Restore valid trust -> succeeds again, then test artifact tamper & missing artifact
    writeRegistryWith({ signers: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair1.publicKey }] })
    const policyPath = join(fixture.storeRoot, 'generations', 'g0001', 'policy.json')
    const savedPolicy = readFileSync(policyPath)
    writeFileSync(policyPath, '{"schemaVersion":1,"checklist":["TAMPERED"]}')
    await expect(resolveInheritedSessionPolicy(cfg, parentSnapshot, parentId, ws))
      .rejects.toMatchObject({ code: 'DIGEST_MISMATCH' })

    rmSync(policyPath)
    await expect(resolveInheritedSessionPolicy(cfg, parentSnapshot, parentId, ws))
      .rejects.toMatchObject({ code: 'MANIFEST_MISSING_OR_LEGACY' })
    writeFileSync(policyPath, savedPolicy)

    // NUL byte in registryPath and non-git parent workspaceRoot containing registryPath
    await expect(resolveNewRootSessionPolicy({ ...cfg, registryPath: join(sandbox, 'bad\0reg.json') }, ws))
      .rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })
    const nonGitWs = join(sandbox, 'non-git-ws')
    const nonGitSub = join(nonGitWs, 'sub')
    mkdirSync(nonGitSub, { recursive: true })
    const regInParentWs = join(nonGitWs, 'reg.json')
    writeJson(regInParentWs, {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: fixture.workspaceId,
        workspaceRoot: nonGitWs,
        storeRoot: fixture.storeRoot,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair1.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    await expect(resolveNewRootSessionPolicy(
      parseRsiPolicyConfig({ enabled: true, rshHome, registryPath: regInParentWs }),
      nonGitSub,
      nonGitWs,
    )).rejects.toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })

    const clearedMsg = renderClearedPolicyContextMessage(parentSnapshot)
    expect(clearedMsg.content[0]).toMatchObject({ type: 'text' })
  })

  it('distinguishes double-dot-prefixed subdirs from parent traversal while keeping repo-disjoint rejection', async () => {
    expect(isSafeRelativePath('..cache/policy.json')).toBe(true)
    expect(isSafeRelativePath('a/..b/c')).toBe(true)
    expect(isSafeRelativePath('..')).toBe(false)
    expect(isSafeRelativePath('../a')).toBe(false)
    expect(isSafeRelativePath('a/../b')).toBe(false)
    expect(isSafeRelativePath('a/..')).toBe(false)

    const sandbox = makeTempDir('rsi-dotdot-')
    const rshHome = join(sandbox, 'home')
    const ws = join(sandbox, 'ws')
    const dotDotSubdir = join(ws, '..work', 'nested')
    const siblingOutside = join(sandbox, '..other')
    mkdirSync(join(ws, '.git'), { recursive: true })
    mkdirSync(dotDotSubdir, { recursive: true })
    mkdirSync(siblingOutside, { recursive: true })
    const keyPair = makeEd25519TestPair()
    const fixture = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    const g1 = fixture.writeGen('g0001', null, null, { schemaVersion: 1, checklist: ['dotdot-ok'] }, null)
    fixture.writeStableRef('g0001', g1.digest, 1)
    const cfg = parseRsiPolicyConfig({ enabled: true, rshHome })

    // Subdirectory whose name starts with '..' inside workspace belongs to ws
    const loaded = await resolveNewRootSessionPolicy(cfg, dotDotSubdir)
    expect(loaded.kind).toBe('applied')
    if (loaded.kind !== 'applied') throw new Error('expected applied policy')
    expect(loaded.snapshot.generationId).toBe('g0001')
    expect(loaded.snapshot.policy.checklist).toEqual(['dotdot-ok'])

    // Real sibling directory outside workspace stays on baseline (unregistered)
    expect(await resolveNewRootSessionPolicy(cfg, siblingOutside)).toMatchObject({ kind: 'baseline' })

    // ..rsi and ..store inside workspace are treated as inside workspace and rejected as STORE_PATH_UNTRUSTED
    const regEntryFor = (storeRoot: string) => ({
      schemaVersion: 1,
      workspaces: [{
        workspaceId: fixture.workspaceId,
        workspaceRoot: ws,
        storeRoot,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    const expectUntrustedWith = async (run: Promise<unknown>, snippet: string) => {
      let caught: unknown
      try {
        await run
      } catch (err: unknown) {
        caught = err
      }
      expect(caught).toBeInstanceOf(RsiPolicyVerificationError)
      expect(caught).toMatchObject({ code: 'STORE_PATH_UNTRUSTED' })
      expect((caught as Error).message).toContain(snippet)
    }
    const assertInsideWorkspaceRejected = async (regDirName: string, storeDirName: string) => {
      const regInside = join(ws, regDirName, 'trusted-workspaces.json')
      writeJson(regInside, regEntryFor(fixture.storeRoot))
      await expectUntrustedWith(
        resolveNewRootSessionPolicy(parseRsiPolicyConfig({ enabled: true, rshHome, registryPath: regInside }), ws),
        'cannot reside inside workspace',
      )

      const storeInside = join(ws, storeDirName)
      mkdirSync(storeInside, { recursive: true })
      const regWithInRepoStore = join(rshHome, 'rsi', `trusted-inrepo-${storeDirName.replace(/[^a-z0-9]/giu, '_')}.json`)
      writeJson(regWithInRepoStore, regEntryFor(storeInside))
      await expectUntrustedWith(
        resolveNewRootSessionPolicy(
          parseRsiPolicyConfig({ enabled: true, rshHome, registryPath: regWithInRepoStore, trustedStoreRoots: [ws] }),
          ws,
        ),
        'must be strictly outside workspaceRoot',
      )
    }
    await assertInsideWorkspaceRejected('..rsi', '..store')

    // On POSIX, backslashes and drive-like colons are ordinary filename characters, so such dirs inside ws belong to ws
    if (process.platform !== 'win32') {
      for (const posixDirName of ['..\\work', 'C:dir', 'D:\\sub']) {
        const posixSubdir = join(ws, posixDirName, 'nested')
        mkdirSync(posixSubdir, { recursive: true })
        const posixLoaded = await resolveNewRootSessionPolicy(cfg, posixSubdir)
        expect(posixLoaded.kind).toBe('applied')
        if (posixLoaded.kind !== 'applied') throw new Error(`expected applied policy for ${posixDirName}`)
        expect(posixLoaded.snapshot.generationId).toBe('g0001')
      }
      await assertInsideWorkspaceRejected('..\\rsi', '..\\store')
      await assertInsideWorkspaceRejected('C:rsi', 'C:store')
    }

    // Nested Git subdirectory registration must still reject stores/registries anywhere under the enclosing Git root
    const gitRepoRoot = join(sandbox, 'git-repo')
    const nestedGitSubdir = join(gitRepoRoot, 'packages', 'sub')
    const emptySiblingStore = join(gitRepoRoot, 'empty-store-inside-git-root')
    mkdirSync(join(gitRepoRoot, '.git'), { recursive: true })
    mkdirSync(nestedGitSubdir, { recursive: true })
    mkdirSync(emptySiblingStore, { recursive: true })

    const makeNestedCfg = (regPath: string, storeRoot: string, workspaceRoot: string, trustedStoreRoots: string[]) => {
      writeJson(regPath, {
        schemaVersion: 1,
        workspaces: [{
          workspaceId: 'ws-git-boundary',
          workspaceRoot,
          storeRoot,
          enabled: true,
          trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
          trustedApprovers: ['approver-1'],
          allowedFields: ['checklist'],
        }],
      })
      return parseRsiPolicyConfig({ enabled: true, rshHome, registryPath: regPath, trustedStoreRoots })
    }

    const repoRootCfg = makeNestedCfg(
      join(rshHome, 'rsi', 'reg-git-root.json'),
      emptySiblingStore,
      gitRepoRoot,
      [gitRepoRoot],
    )
    await expectUntrustedWith(resolveNewRootSessionPolicy(repoRootCfg, nestedGitSubdir), 'must be strictly outside workspaceRoot')

    const nestedSubCfg = makeNestedCfg(
      join(rshHome, 'rsi', 'reg-git-nested.json'),
      emptySiblingStore,
      nestedGitSubdir,
      [gitRepoRoot],
    )
    await expectUntrustedWith(resolveNewRootSessionPolicy(nestedSubCfg, nestedGitSubdir), 'must be strictly outside workspaceRoot')
    await expectUntrustedWith(
      resolveNewRootSessionPolicy(nestedSubCfg, nestedGitSubdir, nestedGitSubdir),
      'must be strictly outside workspaceRoot',
    )

    const validNestedFixture = makeSignedStoreFixture({
      rshHome: join(sandbox, 'rsh-nested-home'),
      workspaceRoot: nestedGitSubdir,
      workspaceId: 'ws-git-nested-ok',
      keyPair,
    })
    const gNested = validNestedFixture.writeGen('g0001', null, null, { schemaVersion: 1, checklist: ['nested-git-ok'] }, null)
    validNestedFixture.writeStableRef('g0001', gNested.digest, 1)
    const regSiblingDir = join(gitRepoRoot, 'sibling-reg')
    mkdirSync(regSiblingDir, { recursive: true })
    const regSiblingInsideGit = join(regSiblingDir, 'trusted-workspaces.json')
    writeFileSync(regSiblingInsideGit, readFileSync(join(sandbox, 'rsh-nested-home', 'rsi', 'trusted-workspaces.json')))
    await expectUntrustedWith(
      resolveNewRootSessionPolicy(
        parseRsiPolicyConfig({ enabled: true, rshHome: join(sandbox, 'rsh-nested-home'), registryPath: regSiblingInsideGit }),
        nestedGitSubdir,
        nestedGitSubdir,
      ),
      'cannot reside inside workspace',
    )
    const validNestedRes = await resolveNewRootSessionPolicy(
      parseRsiPolicyConfig({ enabled: true, rshHome: join(sandbox, 'rsh-nested-home') }),
      nestedGitSubdir,
      nestedGitSubdir,
    )
    expect(validNestedRes.kind).toBe('applied')
    if (validNestedRes.kind !== 'applied') throw new Error('expected valid nested external store to load')
    expect(validNestedRes.snapshot.policy.checklist).toEqual(['nested-git-ok'])

    // Resume & child inheritance on nested Git subdir also reject an enclosing-repo store root cleanly
    const nestedPinEvents: SessionEvent[] = [{
      type: 'policy/applied',
      seq: 0 as never,
      time: 1,
      data: buildPolicyAppliedEventData(SessionId('nested-git-sess'), validNestedRes),
    }]
    writeJson(join(rshHome, 'rsi', 'reg-git-nested-resume.json'), {
      schemaVersion: 1,
      workspaces: [{
        workspaceId: 'ws-git-nested-ok',
        workspaceRoot: nestedGitSubdir,
        storeRoot: emptySiblingStore,
        enabled: true,
        trustedSigners: [{ keyId: 'signer-1', algorithm: 'ed25519', publicKeyPem: keyPair.publicKey }],
        trustedApprovers: ['approver-1'],
        allowedFields: ['checklist'],
      }],
    })
    const resumeBoundaryCfg = parseRsiPolicyConfig({
      enabled: true,
      rshHome,
      registryPath: join(rshHome, 'rsi', 'reg-git-nested-resume.json'),
      trustedStoreRoots: [gitRepoRoot],
    })
    await expectUntrustedWith(
      resolveExistingSessionPolicy(resumeBoundaryCfg, nestedPinEvents, nestedGitSubdir),
      'must be strictly outside workspaceRoot',
    )
    await expectUntrustedWith(
      resolveInheritedSessionPolicy(resumeBoundaryCfg, validNestedRes.snapshot, SessionId('nested-git-sess'), nestedGitSubdir),
      'must be strictly outside workspaceRoot',
    )

    // Non-Git directory: sibling outside registered dir succeeds when disjoint; inside registered dir rejects
    const nonGitParent = join(sandbox, 'non-git-parent')
    const nonGitSubWorkspace = join(nonGitParent, 'sub-app')
    const nonGitSiblingStoreDir = join(nonGitParent, 'external-sibling-home')
    mkdirSync(nonGitSubWorkspace, { recursive: true })
    mkdirSync(nonGitSiblingStoreDir, { recursive: true })
    const nonGitFixture = makeSignedStoreFixture({
      rshHome: nonGitSiblingStoreDir,
      workspaceRoot: nonGitSubWorkspace,
      workspaceId: 'ws-nongit-sub',
      keyPair,
    })
    const gNonGit = nonGitFixture.writeGen('g0001', null, null, { schemaVersion: 1, checklist: ['nongit-sibling-ok'] }, null)
    nonGitFixture.writeStableRef('g0001', gNonGit.digest, 1)
    const nonGitLoaded = await resolveNewRootSessionPolicy(
      parseRsiPolicyConfig({ enabled: true, rshHome: nonGitSiblingStoreDir }),
      nonGitSubWorkspace,
    )
    expect(nonGitLoaded.kind).toBe('applied')
    if (nonGitLoaded.kind !== 'applied') throw new Error('expected non-git sibling external store to load')
    expect(nonGitLoaded.snapshot.policy.checklist).toEqual(['nongit-sibling-ok'])
  })

  it('counts bounded protocol strings in Unicode code points while preserving raw UTF-8 byte caps', async () => {
    const emoji512 = '🚀'.repeat(512)
    const zhEmoji512 = `${'中'.repeat(511)}🚀`
    expect(emoji512.length).toBe(1024)
    expect(unicodeCodePointLength(emoji512)).toBe(512)
    expect(zhEmoji512.length).toBe(513)
    expect(unicodeCodePointLength(zhEmoji512)).toBe(512)

    const cases: Array<{ label: string; schema: { safeParse: (v: unknown) => { success: boolean } }; exact: unknown; over: unknown }> = [
      {
        label: 'checklist EN/ZH/emoji',
        schema: PolicySnapshotV1Schema,
        exact: { schemaVersion: 1, checklist: ['a'.repeat(512), '中'.repeat(512), emoji512, zhEmoji512] },
        over: { schemaVersion: 1, checklist: [`${emoji512}🚀`] },
      },
      {
        label: 'prioritizePaths & preferredInstructionFiles',
        schema: ContextPreferencesSchema,
        exact: {
          prioritizePaths: [`${'a'.repeat(254)}🚀/`, `${'中'.repeat(255)}🚀`],
          preferredInstructionFiles: [`${'中'.repeat(255)}🚀`],
        },
        over: { prioritizePaths: [`${'中'.repeat(256)}🚀`] },
      },
      {
        label: 'focusHints',
        schema: ContextPreferencesSchema,
        exact: { focusHints: [emoji512] },
        over: { focusHints: [`${zhEmoji512}中`] },
      },
      {
        label: 'toolGuidance key & value',
        schema: PolicySnapshotV1Schema,
        exact: { schemaVersion: 1, toolGuidance: { [`${'k'.repeat(127)}🚀`]: `${'中'.repeat(1023)}🚀` } },
        over: { schemaVersion: 1, toolGuidance: { [`${'k'.repeat(128)}🚀`]: 'ok' } },
      },
      {
        label: 'toolGuidance value over',
        schema: PolicySnapshotV1Schema,
        exact: { schemaVersion: 1, toolGuidance: { tool: '🚀'.repeat(1024) } },
        over: { schemaVersion: 1, toolGuidance: { tool: `${'🚀'.repeat(1024)}a` } },
      },
      {
        label: 'experience entry & summary',
        schema: ExperienceSnapshotV1Schema,
        exact: {
          schemaVersion: 1,
          summary: '🚀'.repeat(4096),
          entries: [{
            id: `${'中'.repeat(127)}🚀`,
            title: '🚀'.repeat(256),
            summary: `${'a'.repeat(2047)}🚀`,
            sourceGenerationId: 'g0001',
          }],
        },
        over: { schemaVersion: 1, summary: `${'中'.repeat(4096)}🚀`, entries: [] },
      },
      {
        label: 'experience entry empty id',
        schema: ExperienceEntrySchema,
        exact: { id: 'exp-1', title: 'T', summary: 'S', sourceGenerationId: 'g0001' },
        over: { id: '', title: 'T', summary: 'S', sourceGenerationId: 'g0001' },
      },
      {
        label: 'experience entry empty title',
        schema: ExperienceEntrySchema,
        exact: { id: 'exp-1', title: '中', summary: 'S' },
        over: { id: 'exp-1', title: '', summary: 'S' },
      },
      {
        label: 'experience entry empty summary',
        schema: ExperienceEntrySchema,
        exact: { id: 'exp-1', summary: '🚀' },
        over: { id: 'exp-1', summary: '' },
      },
      {
        label: 'experience entry non-ASCII digits sourceGenerationId',
        schema: ExperienceEntrySchema,
        exact: { id: 'exp-1', summary: 'ok', sourceGenerationId: 'g0009' },
        over: { id: 'exp-1', summary: 'ok', sourceGenerationId: 'g٠٠٠١' },
      },
      {
        label: 'experience entry fullwidth digits sourceGenerationId',
        schema: ExperienceEntrySchema,
        exact: { id: 'exp-1', summary: 'ok', sourceGenerationId: 'g1234' },
        over: { id: 'exp-1', summary: 'ok', sourceGenerationId: 'g０００１' },
      },
    ]
    for (const tc of cases) {
      expect(tc.schema.safeParse(tc.exact).success, `${tc.label} exact`).toBe(true)
      expect(tc.schema.safeParse(tc.over).success, `${tc.label} over`).toBe(false)
    }

    // Non-ASCII digits must fail generationId & ISO_TIMESTAMP bounds cleanly
    expect(StableRefV1Schema.safeParse({
      schemaVersion: 1,
      workspaceId: 'ws-test',
      generation: 'g٠٠٠١',
      manifestDigest: 'a'.repeat(64),
      revision: 1,
      updatedAt: '2026-12-16T10:00:00Z',
      by: 'test',
      reason: 'non-ascii-gen',
      signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:00:00Z' },
      signature: 'sig',
    }).success).toBe(false)
    expect(StableRefV1Schema.safeParse({
      schemaVersion: 1,
      workspaceId: 'ws-test',
      generation: 'g0001',
      manifestDigest: 'a'.repeat(64),
      revision: 1,
      updatedAt: '٢٠٢٦-12-16T10:00:00Z',
      by: 'test',
      reason: 'non-ascii-ts',
      signer: { keyId: 'signer-1', algorithm: 'ed25519', signedAt: '2026-12-16T10:00:00Z' },
      signature: 'sig',
    }).success).toBe(false)

    // End-to-end signed store at exact code-point boundary passes, +1 code point fails, and >32 KiB UTF-8 fails byte limit
    const sandbox = makeTempDir('rsi-cp-')
    const rshHome = join(sandbox, 'home')
    const ws = join(sandbox, 'ws')
    mkdirSync(ws, { recursive: true })
    const keyPair = makeEd25519TestPair()
    const fixture = makeSignedStoreFixture({ rshHome, workspaceRoot: ws, keyPair })
    const gExact = fixture.writeGen(
      'g0001',
      null,
      null,
      {
        schemaVersion: 1,
        checklist: [emoji512, zhEmoji512],
        contextPreferences: {
          prioritizePaths: [`${'中'.repeat(254)}🚀/`],
          preferredInstructionFiles: [`${'a'.repeat(255)}🚀`],
          focusHints: [emoji512],
        },
        toolGuidance: { [`${'g'.repeat(127)}🚀`]: '🚀'.repeat(1024) },
      },
      { schemaVersion: 1, summary: `${'中'.repeat(4095)}🚀`, entries: [] },
      {
        verification: {
          verdictId: 'v-1',
          passed: true,
          evaluatedAt: '2026-12-16T10:00:00Z',
          summary: `${'中'.repeat(1023)}🚀`,
        },
      },
    )
    fixture.writeStableRef('g0001', gExact.digest, 1, `${'r'.repeat(1023)}🚀`)
    const cfg = parseRsiPolicyConfig({ enabled: true, rshHome })
    const loaded = await resolveNewRootSessionPolicy(cfg, ws)
    expect(loaded.kind).toBe('applied')
    if (loaded.kind !== 'applied') throw new Error('expected applied policy')
    expect(loaded.snapshot.policy.checklist).toEqual([emoji512, zhEmoji512])
    expect(loaded.snapshot.experienceDigest).toBe(gExact.experienceDigest)

    const gOver = fixture.writeGen(
      'g0002',
      'g0001',
      gExact.digest,
      { schemaVersion: 1, checklist: [`${zhEmoji512}🚀`] },
      null,
    )
    fixture.writeStableRef('g0002', gOver.digest, 2)
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'DISALLOWED_FIELD' })

    // 18 items x 512 emoji = 9216 code points (within 32 items x 512 cp), but UTF-8 JSON > 32,768 bytes -> OVERSIZED_ARTIFACT
    const heavyChecklist = Array.from({ length: 18 }, () => emoji512)
    expect(PolicySnapshotV1Schema.safeParse({ schemaVersion: 1, checklist: heavyChecklist }).success).toBe(true)
    const gHeavy = fixture.writeGen('g0003', 'g0001', gExact.digest, { schemaVersion: 1, checklist: heavyChecklist }, null)
    fixture.writeStableRef('g0003', gHeavy.digest, 3)
    await expect(resolveNewRootSessionPolicy(cfg, ws)).rejects.toMatchObject({ code: 'OVERSIZED_ARTIFACT' })
  })
})
