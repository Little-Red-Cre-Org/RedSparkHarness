/**
 * Fail-closed read-only loader for trusted workspaces, signed manifests, and policy snapshots.
 *
 * Security boundaries enforced here:
 * - Reads only from user-controlled `$RSH_HOME` / `trustedStoreRoots`, never repo-local `.rsi/`.
 * - Rejects symlinks on registry, state, store root, refs, generation dirs, and snapshot artifacts.
 * - Verifies `storeRoot` is inside a trusted store root and disjoint from `workspaceRoot`.
 * - Persists cross-process monotonic high-watermark state (`stable` + `revoked`) under `$RSH_HOME/rsi/state/`
 *   using file locks and atomic replacement so stale pointer replay, same-revision content swap,
 *   revocation deletion, or revocation downgrade can never succeed or resurrect revoked items.
 * - Rejects unsigned legacy `manifest.json` generations without `manifest.v1.json`.
 * - Validates Ed25519 SPKI public keys strictly (refusing private keys as public keys).
 * - Enforces strict RFC 8259 JSON decoding (invalid UTF-8, lone surrogates, duplicate decoded keys,
 *   forbidden prototype keys, unsafe integers, and ASCII-only metadata keys).
 * - Pins existing sessions to their recorded `policy/applied` digests; never silently replaces on resume.
 *
 * @module @redspark/rsh-rsi-policy/store-reader
 */

import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, posix, relative, resolve, sep, win32 } from 'node:path'
import { withFileLock, writeFileAtomic } from '@redspark/rsh-atomic-write'
import { SESSION_FORMAT_VERSION, type SessionEvent, type SessionId } from '@redspark/rsh-session/native'
import { z } from 'zod'
import {
  assertEd25519SpkiPublicKey,
  canonicalJson,
  computeManifestV1Digest,
  manifestV1SigningMessage,
  refV1SigningMessage,
  revokedV1SigningMessage,
  sha256Hex,
  verifyEd25519Signature,
} from './canonical.ts'
import type { ResolvedRsiPolicyConfig } from './config.ts'
import { parseStrictJsonObject } from './strict-json.ts'
import {
  DEFAULT_MAX_METADATA_BYTES,
  ExperienceSnapshotV1Schema,
  GenerationManifestV1Schema,
  PolicySnapshotV1Schema,
  RSI_MUTABLE_POLICY_FIELDS,
  RevokedRegistryV1Schema,
  RsiPolicyVerificationError,
  StableRefV1Schema,
  TrustedWorkspaceRegistrySchema,
  isSafeRelativePath,
  type GenerationManifestV1,
  type PinnedPolicySnapshot,
  type PolicyAppliedEventData,
  type PolicySnapshotV1,
  type ResolvedSessionPolicy,
  type RsiMutablePolicyField,
  type RsiPolicyErrorCode,
  type TrustedSigner,
  type TrustedWorkspaceEntry,
  type TrustedWorkspaceRegistry,
} from './types.ts'

const MUTABLE_FIELD_SET: ReadonlySet<string> = new Set<string>(RSI_MUTABLE_POLICY_FIELDS)
const GEN_ID_PATTERN = /^g\d{4,}$/u
const HEX64_PATTERN = /^[0-9a-f]{64}$/u

const WorkspaceHighWatermarkStateSchema = z.object({
  schemaVersion: z.literal(1),
  workspaceId: z.string().min(1),
  storeRoot: z.string().min(1),
  stable: z.object({
    revision: z.number().int().min(1),
    generation: z.string().regex(GEN_ID_PATTERN),
    manifestDigest: z.string().regex(HEX64_PATTERN),
    refCanonicalDigest: z.string().regex(HEX64_PATTERN),
  }).strict().nullable(),
  revoked: z.object({
    revision: z.number().int().min(1),
    revokedCanonicalDigest: z.string().regex(HEX64_PATTERN),
    generations: z.array(z.string().regex(GEN_ID_PATTERN)),
    manifestDigests: z.array(z.string().regex(HEX64_PATTERN)),
    signerKeyIds: z.array(z.string().min(1)),
  }).strict().nullable(),
}).strict()

type WorkspaceHighWatermarkState = z.infer<typeof WorkspaceHighWatermarkStateSchema>

function isPathInsideOrEqual(candidate: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(candidate))
  return rel === '' || (rel.split(sep)[0] !== '..' && !isAbsolute(rel))
}

function isPathsDisjoint(left: string, right: string): boolean {
  return !isPathInsideOrEqual(left, right) && !isPathInsideOrEqual(right, left)
}

function assertNoSymlinksFromRoot(targetPath: string): void {
  const absPath = resolve(targetPath)
  const parsedRoot = parse(absPath).root
  const segments = absPath.slice(parsedRoot.length).split(sep).filter(Boolean)
  let current = parsedRoot
  for (const segment of segments) {
    current = join(current, segment)
    if (!existsSync(current)) break
    /* v8 ignore next -- Darwin firmlink root exclusions (/tmp, /var) only apply when running on macOS. */
    if (process.platform === 'darwin' && (current === '/tmp' || current === '/var')) continue
    if (lstatSync(current).isSymbolicLink()) {
      throw new RsiPolicyVerificationError('SYMLINK_FORBIDDEN', `Symlink rejected in trusted RSI path: ${current}`)
    }
  }
}

function assertNoSymlinks(baseDir: string, targetPath: string, requireAllExist: boolean): void {
  const absBase = resolve(baseDir)
  const absTarget = resolve(targetPath)
  /* v8 ignore next 2 -- internal callers always construct targetPath within baseDir. */
  if (!isPathInsideOrEqual(absTarget, absBase)) {
    throw new RsiPolicyVerificationError('STORE_PATH_UNTRUSTED', `Path ${absTarget} escapes trusted base ${absBase}`)
  }
  assertNoSymlinksFromRoot(absBase)
  const rel = relative(absBase, absTarget)
  let current = absBase
  for (const segment of rel.split(sep).filter(Boolean)) {
    current = join(current, segment)
    if (!existsSync(current)) {
      if (requireAllExist) {
        throw new RsiPolicyVerificationError('MANIFEST_MISSING_OR_LEGACY', `Required artifact missing: ${current}`)
      }
      break
    }
    if (lstatSync(current).isSymbolicLink()) {
      throw new RsiPolicyVerificationError('SYMLINK_FORBIDDEN', `Symlink rejected in trusted RSI path: ${current}`)
    }
  }
}

function readBoundedRegularFile(baseDir: string, targetPath: string, maxBytes: number): Buffer {
  assertNoSymlinks(baseDir, targetPath, true)
  let fd: number | undefined
  try {
    fd = openSync(targetPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    const fdStat = fstatSync(fd)
    if (!fdStat.isFile()) {
      throw new RsiPolicyVerificationError('MANIFEST_INVALID', `Expected regular file at ${targetPath}`)
    }
    if (fdStat.size > maxBytes) {
      throw new RsiPolicyVerificationError(
        'OVERSIZED_ARTIFACT',
        `File ${targetPath} size ${fdStat.size} exceeds max ${maxBytes} bytes`,
      )
    }
    const pathStat = lstatSync(targetPath)
    /* v8 ignore next 2 -- TOCTOU inode replacement race between lstat and openSync. */
    if (pathStat.isSymbolicLink() || pathStat.dev !== fdStat.dev || pathStat.ino !== fdStat.ino) {
      throw new RsiPolicyVerificationError('STORE_PATH_UNTRUSTED', `Path replaced during open at ${targetPath}`)
    }
    const chunk = Buffer.allocUnsafe(maxBytes + 1)
    let totalRead = 0
    while (totalRead <= maxBytes) {
      const n = readSync(fd, chunk, totalRead, maxBytes + 1 - totalRead, null)
      if (n === 0) break
      totalRead += n
    }
    /* v8 ignore next 4 -- guards concurrent file growth past fdStat.size during read. */
    if (totalRead > maxBytes) {
      throw new RsiPolicyVerificationError(
        'OVERSIZED_ARTIFACT',
        `File ${targetPath} bytes exceed max ${maxBytes} bytes`,
      )
    }
    return Buffer.from(chunk.subarray(0, totalRead))
  } catch (error: unknown) {
    if (error instanceof RsiPolicyVerificationError) throw error
    /* v8 ignore start -- kernel race fallback for concurrent symlink swap (ELOOP) or unlink (ENOENT). */
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { readonly code?: unknown }).code)
      : undefined
    if (code === 'ELOOP') {
      throw new RsiPolicyVerificationError('SYMLINK_FORBIDDEN', `Symlink rejected on open: ${targetPath}`)
    }
    if (code === 'ENOENT') {
      throw new RsiPolicyVerificationError('MANIFEST_MISSING_OR_LEGACY', `Required artifact missing: ${targetPath}`)
    }
    /* v8 ignore stop */
    throw new RsiPolicyVerificationError('STORE_PATH_UNTRUSTED', `Failed reading ${targetPath}: ${String(error)}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function parseStrictObject(
  bytes: Buffer,
  label: string,
  errorCode: RsiPolicyErrorCode,
  asciiKeysOnly: boolean,
): Record<string, unknown> {
  try {
    return parseStrictJsonObject(bytes, { asciiKeysOnly })
  } catch (error: unknown) {
    throw new RsiPolicyVerificationError(errorCode, `${label} rejected by strict JSON parser: ${String(error)}`)
  }
}

function resolveCanonicalExistingDir(path: string): string {
  try {
    assertNoSymlinksFromRoot(path)
    const real = realpathSync(path)
    if (!lstatSync(real).isDirectory()) {
      throw new RsiPolicyVerificationError('STORE_PATH_UNTRUSTED', `Expected directory at ${path}`)
    }
    return real
  } catch (error: unknown) {
    if (error instanceof RsiPolicyVerificationError) throw error
    throw new RsiPolicyVerificationError('STORE_PATH_UNTRUSTED', `Cannot resolve directory ${path}: ${String(error)}`)
  }
}

function canonicalizePathWithoutOpeningLeaf(filePath: string): string {
  const abs = resolve(filePath)
  const dir = dirname(abs)
  if (!existsSync(dir)) {
    const trailing: string[] = [basename(abs)]
    let probe = dir
    while (!existsSync(probe)) {
      const parent = dirname(probe)
      /* v8 ignore next -- filesystem root always exists, terminating probe above root. */
      if (parent === probe) return abs
      trailing.unshift(basename(probe))
      probe = parent
    }
    return join(realpathSync(probe), ...trailing)
  }
  return join(realpathSync(dir), basename(abs))
}

interface WorkspaceScopeBounds {
  readonly canonicalCwd: string
  readonly canonicalProjectRoot: string
  readonly boundaryRoots: readonly string[]
}

function resolveWorkspaceScopeBounds(cwd: string, projectRoot?: string): WorkspaceScopeBounds | undefined {
  try {
    const canonicalCwd = realpathSync(cwd)
    const canonicalGitRoot = findGitRootSync(canonicalCwd)
    const canonicalProjectRoot = projectRoot === undefined ? canonicalGitRoot : realpathSync(projectRoot)
    if (!isPathInsideOrEqual(canonicalCwd, canonicalProjectRoot)) {
      return undefined
    }
    const boundaryRoots = [...new Set([
      canonicalProjectRoot,
      findGitRootSync(canonicalProjectRoot),
      canonicalGitRoot,
      canonicalCwd,
    ])]
    return { canonicalCwd, canonicalProjectRoot, boundaryRoots }
  } catch {
    return undefined
  }
}

function resolveTrustedRegistryPath(
  config: ResolvedRsiPolicyConfig,
  scopeBounds?: WorkspaceScopeBounds,
): { baseDir: string; filePath: string; canonicalFilePath: string } {
  if (config.registryPath !== undefined && /\0/u.test(config.registryPath)) {
    throw new RsiPolicyVerificationError('STORE_PATH_UNTRUSTED', 'Registry path contains forbidden NUL byte')
  }
  const baseDir = config.registryPath === undefined ? resolve(config.rshHome) : dirname(resolve(config.registryPath))
  const filePath = config.registryPath === undefined
    ? join(baseDir, 'rsi', 'trusted-workspaces.json')
    : resolve(config.registryPath)

  // Verify the entire ancestor chain and repository disjointness before opening any registry file descriptor.
  assertNoSymlinksFromRoot(filePath)
  const canonicalFilePath = canonicalizePathWithoutOpeningLeaf(filePath)
  if (
    scopeBounds !== undefined
    && scopeBounds.boundaryRoots.some(root => isPathInsideOrEqual(canonicalFilePath, root))
  ) {
    throw new RsiPolicyVerificationError('STORE_PATH_UNTRUSTED', 'Trusted workspace registry cannot reside inside workspace')
  }
  return { baseDir, filePath, canonicalFilePath }
}

function loadTrustedRegistry(
  config: ResolvedRsiPolicyConfig,
  scopeBounds?: WorkspaceScopeBounds,
): TrustedWorkspaceRegistry | undefined {
  const { baseDir, filePath } = resolveTrustedRegistryPath(config, scopeBounds)
  if (!existsSync(baseDir) || !existsSync(filePath)) return undefined
  const bytes = readBoundedRegularFile(baseDir, filePath, DEFAULT_MAX_METADATA_BYTES)
  const raw = parseStrictObject(bytes, 'trusted-workspaces.json', 'REGISTRY_INVALID', true)
  const parsed = TrustedWorkspaceRegistrySchema.safeParse(raw)
  if (!parsed.success) {
    throw new RsiPolicyVerificationError('REGISTRY_INVALID', `Invalid trusted-workspaces.json: ${parsed.error.message}`)
  }
  const seenIds = new Set<string>()
  for (const entry of parsed.data.workspaces) {
    if (seenIds.has(entry.workspaceId)) {
      throw new RsiPolicyVerificationError('REGISTRY_INVALID', `Duplicate workspaceId in trusted registry: ${entry.workspaceId}`)
    }
    seenIds.add(entry.workspaceId)
    for (const signer of entry.trustedSigners) {
      try {
        assertEd25519SpkiPublicKey(signer.publicKeyPem)
      } catch (error: unknown) {
        throw new RsiPolicyVerificationError(
          'SIGNATURE_INVALID',
          `Invalid trusted signer ${signer.keyId} for workspace ${entry.workspaceId}: ${String(error)}`,
        )
      }
    }
  }
  return parsed.data
}

function findGitRootSync(cwd: string): string {
  let current = realpathSync(cwd)
  for (;;) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return realpathSync(cwd)
    current = parent
  }
}

function findTrustedWorkspace(
  registry: TrustedWorkspaceRegistry,
  scopeBounds: WorkspaceScopeBounds | undefined,
): { entry: TrustedWorkspaceEntry; canonicalWorkspaceRoot: string } | undefined {
  if (scopeBounds === undefined) return undefined
  const seenRoots = new Set<string>()
  let matched: { entry: TrustedWorkspaceEntry; canonicalWorkspaceRoot: string } | undefined
  for (const entry of registry.workspaces) {
    let canonicalEntryRoot: string
    try {
      canonicalEntryRoot = realpathSync(entry.workspaceRoot)
    } catch {
      continue
    }
    if (seenRoots.has(canonicalEntryRoot)) {
      throw new RsiPolicyVerificationError('REGISTRY_INVALID', `Duplicate canonical workspaceRoot in trusted registry: ${canonicalEntryRoot}`)
    }
    seenRoots.add(canonicalEntryRoot)
    if (scopeBounds.canonicalProjectRoot === canonicalEntryRoot || scopeBounds.canonicalCwd === canonicalEntryRoot) {
      matched = { entry, canonicalWorkspaceRoot: canonicalEntryRoot }
    }
  }
  return matched
}

function validateStoreBoundary(
  config: ResolvedRsiPolicyConfig,
  entry: TrustedWorkspaceEntry,
  canonicalWorkspaceRoot: string,
  scopeBounds: WorkspaceScopeBounds,
): string {
  const boundaryRoots = [...new Set([
    ...scopeBounds.boundaryRoots,
    canonicalWorkspaceRoot,
    findGitRootSync(canonicalWorkspaceRoot),
  ])]
  /* v8 ignore start -- defense-in-depth: resolveTrustedRegistryPath validates registryPath pre-read. */
  const { filePath: registryPath, canonicalFilePath } = resolveTrustedRegistryPath(config, scopeBounds)
  if (
    boundaryRoots.some(root => isPathInsideOrEqual(registryPath, root) || isPathInsideOrEqual(canonicalFilePath, root))
  ) {
    throw new RsiPolicyVerificationError('STORE_PATH_UNTRUSTED', 'Trusted workspace registry cannot reside inside workspaceRoot')
  }
  /* v8 ignore stop */
  const storePath = resolve(entry.storeRoot)
  const canonicalStore = resolveCanonicalExistingDir(storePath)
  const enclosingRoot = boundaryRoots.find(root => !isPathsDisjoint(canonicalStore, root))
  if (enclosingRoot !== undefined) {
    throw new RsiPolicyVerificationError(
      'STORE_PATH_UNTRUSTED',
      `Store root ${canonicalStore} must be strictly outside workspaceRoot ${enclosingRoot}`,
    )
  }
  const allowedRoots = [join(config.rshHome, 'rsi', 'stores'), ...config.trustedStoreRoots]
  const matchesTrustedRoot = allowedRoots.some((root) => {
    try {
      const canonicalRoot = resolveCanonicalExistingDir(root)
      return isPathInsideOrEqual(canonicalStore, canonicalRoot)
    } catch {
      return false
    }
  })
  if (!matchesTrustedRoot) {
    throw new RsiPolicyVerificationError(
      'STORE_PATH_UNTRUSTED',
      `Store root ${canonicalStore} is outside all trustedStoreRoots`,
    )
  }
  return canonicalStore
}

function resolveStatePaths(config: ResolvedRsiPolicyConfig, entry: TrustedWorkspaceEntry): {
  stateBase: string
  stateDir: string
  stateFilePath: string
} {
  const stateBase = resolve(config.rshHome)
  assertNoSymlinksFromRoot(stateBase)
  const stateDir = join(stateBase, 'rsi', 'state')
  const stateKey = sha256Hex(Buffer.from(`${entry.workspaceId}\0${entry.storeRoot}`, 'utf8')).slice(0, 32)
  const stateFilePath = join(stateDir, `${stateKey}.json`)
  assertNoSymlinks(stateBase, stateFilePath, false)
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  assertNoSymlinks(stateBase, stateFilePath, false)
  return { stateBase, stateDir, stateFilePath }
}

function readPersistedState(
  stateBase: string,
  stateFilePath: string,
  entry: TrustedWorkspaceEntry,
  storeRoot: string,
): WorkspaceHighWatermarkState {
  if (!existsSync(stateFilePath)) {
    return { schemaVersion: 1, workspaceId: entry.workspaceId, storeRoot, stable: null, revoked: null }
  }
  const bytes = readBoundedRegularFile(stateBase, stateFilePath, DEFAULT_MAX_METADATA_BYTES)
  const raw = parseStrictObject(bytes, 'rsi/state', 'REGISTRY_INVALID', true)
  const parsed = WorkspaceHighWatermarkStateSchema.safeParse(raw)
  if (!parsed.success) {
    throw new RsiPolicyVerificationError('REGISTRY_INVALID', `Corrupt RSI watermark state: ${parsed.error.message}`)
  }
  if (parsed.data.workspaceId !== entry.workspaceId || parsed.data.storeRoot !== storeRoot) {
    throw new RsiPolicyVerificationError('REGISTRY_INVALID', 'RSI watermark state workspace/store mismatch')
  }
  return parsed.data
}

async function writePersistedState(stateFilePath: string, state: WorkspaceHighWatermarkState): Promise<void> {
  await writeFileAtomic(stateFilePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
}

interface RevocationState {
  readonly generations: ReadonlySet<string>
  readonly manifestDigests: ReadonlySet<string>
  readonly signerKeyIds: ReadonlySet<string>
}

function findSigner(entry: TrustedWorkspaceEntry, keyId: string): TrustedSigner | undefined {
  return entry.trustedSigners.find(signer => signer.keyId === keyId)
}

async function loadAndPersistRevocationState(
  entry: TrustedWorkspaceEntry,
  storeRoot: string,
  stateBase: string,
  stateFilePath: string,
  state: WorkspaceHighWatermarkState,
): Promise<{ readonly revoked: RevocationState; readonly nextState: WorkspaceHighWatermarkState }> {
  const generations = new Set<string>(entry.revokedGenerations)
  const manifestDigests = new Set<string>(entry.revokedManifestDigests)
  const signerKeyIds = new Set<string>(entry.revokedSignerKeyIds)

  if (state.revoked !== null) {
    for (const gen of state.revoked.generations) generations.add(gen)
    for (const digest of state.revoked.manifestDigests) manifestDigests.add(digest)
    for (const keyId of state.revoked.signerKeyIds) signerKeyIds.add(keyId)
  }

  const revokedFile = join(storeRoot, 'refs', 'revoked.json')
  if (!existsSync(revokedFile)) {
    if (state.revoked !== null) {
      throw new RsiPolicyVerificationError(
        'REVOKED_STATE_TAMPERED',
        `refs/revoked.json missing after revocation revision ${state.revoked.revision} was persisted`,
      )
    }
    if (entry.minRevokedRevision !== undefined || entry.trustedRevokedAnchor !== undefined) {
      throw new RsiPolicyVerificationError(
        'REVOKED_STATE_TAMPERED',
        'refs/revoked.json required by trusted workspace anchor is missing',
      )
    }
    return { revoked: { generations, manifestDigests, signerKeyIds }, nextState: state }
  }

  const bytes = readBoundedRegularFile(storeRoot, revokedFile, DEFAULT_MAX_METADATA_BYTES)
  const raw = parseStrictObject(bytes, 'refs/revoked.json', 'REVOKED', true)
  const parsed = RevokedRegistryV1Schema.safeParse(raw)
  if (!parsed.success) {
    throw new RsiPolicyVerificationError('REVOKED', `Invalid refs/revoked.json: ${parsed.error.message}`)
  }
  const revokedDoc = parsed.data
  if (revokedDoc.workspaceId !== entry.workspaceId) {
    throw new RsiPolicyVerificationError('REVOKED', `refs/revoked.json workspaceId mismatch: ${revokedDoc.workspaceId}`)
  }

  const signer = findSigner(entry, revokedDoc.signer.keyId)
  if (signer === undefined || signerKeyIds.has(signer.keyId)) {
    throw new RsiPolicyVerificationError('SIGNATURE_INVALID', `Untrusted or revoked signer for refs/revoked.json: ${revokedDoc.signer.keyId}`)
  }
  if (!verifyEd25519Signature(revokedV1SigningMessage(raw), revokedDoc.signature, signer.publicKeyPem)) {
    throw new RsiPolicyVerificationError('SIGNATURE_INVALID', 'Invalid Ed25519 signature on refs/revoked.json')
  }

  const revokedCanonicalDigest = sha256Hex(Buffer.from(canonicalJson(raw), 'utf8'))
  if (entry.minRevokedRevision !== undefined && revokedDoc.revision < entry.minRevokedRevision) {
    throw new RsiPolicyVerificationError(
      'REVOKED_STATE_TAMPERED',
      `refs/revoked.json revision ${revokedDoc.revision} below minRevokedRevision ${entry.minRevokedRevision}`,
    )
  }
  if (entry.trustedRevokedAnchor !== undefined) {
    if (revokedDoc.revision < entry.trustedRevokedAnchor.revision) {
      throw new RsiPolicyVerificationError(
        'REVOKED_STATE_TAMPERED',
        `refs/revoked.json revision ${revokedDoc.revision} below trustedRevokedAnchor ${entry.trustedRevokedAnchor.revision}`,
      )
    }
    if (
      revokedDoc.revision === entry.trustedRevokedAnchor.revision
      && revokedCanonicalDigest !== entry.trustedRevokedAnchor.canonicalDigest
    ) {
      throw new RsiPolicyVerificationError(
        'REVOKED_STATE_TAMPERED',
        'refs/revoked.json at anchor revision does not match trustedRevokedAnchor canonicalDigest',
      )
    }
  }

  if (state.revoked !== null) {
    if (revokedDoc.revision < state.revoked.revision) {
      throw new RsiPolicyVerificationError(
        'REVOKED_STATE_TAMPERED',
        `refs/revoked.json revision downgrade rejected: ${revokedDoc.revision} < ${state.revoked.revision}`,
      )
    }
    if (revokedDoc.revision === state.revoked.revision && revokedCanonicalDigest !== state.revoked.revokedCanonicalDigest) {
      throw new RsiPolicyVerificationError(
        'REVOKED_STATE_TAMPERED',
        `refs/revoked.json revision ${revokedDoc.revision} replaced with different content`,
      )
    }
    const docGens = new Set(revokedDoc.revokedGenerations)
    const docDigests = new Set(revokedDoc.revokedManifestDigests)
    const docSigners = new Set(revokedDoc.revokedSignerKeyIds)
    for (const prevGen of state.revoked.generations) {
      if (!docGens.has(prevGen)) {
        throw new RsiPolicyVerificationError(
          'REVOKED_STATE_TAMPERED',
          `refs/revoked.json attempted to resurrect previously revoked generation ${prevGen}`,
        )
      }
    }
    for (const prevDigest of state.revoked.manifestDigests) {
      if (!docDigests.has(prevDigest)) {
        throw new RsiPolicyVerificationError(
          'REVOKED_STATE_TAMPERED',
          `refs/revoked.json attempted to resurrect previously revoked manifestDigest ${prevDigest}`,
        )
      }
    }
    for (const prevSigner of state.revoked.signerKeyIds) {
      if (!docSigners.has(prevSigner)) {
        throw new RsiPolicyVerificationError(
          'REVOKED_STATE_TAMPERED',
          `refs/revoked.json attempted to resurrect previously revoked signer ${prevSigner}`,
        )
      }
    }
  }

  for (const gen of revokedDoc.revokedGenerations) generations.add(gen)
  for (const digest of revokedDoc.revokedManifestDigests) manifestDigests.add(digest)
  for (const keyId of revokedDoc.revokedSignerKeyIds) signerKeyIds.add(keyId)

  const nextState: WorkspaceHighWatermarkState = {
    ...state,
    revoked: {
      revision: revokedDoc.revision,
      revokedCanonicalDigest,
      generations: [...generations].sort(),
      manifestDigests: [...manifestDigests].sort(),
      signerKeyIds: [...signerKeyIds].sort(),
    },
  }
  if (state.revoked === null || revokedDoc.revision > state.revoked.revision) {
    assertNoSymlinks(stateBase, stateFilePath, false)
    await writePersistedState(stateFilePath, nextState)
  }

  return { revoked: { generations, manifestDigests, signerKeyIds }, nextState }
}

function assertNotRevoked(
  revoked: RevocationState,
  generationId: string,
  manifestDigest?: string,
  signerKeyId?: string,
): void {
  if (revoked.generations.has(generationId)) {
    throw new RsiPolicyVerificationError('REVOKED', `Generation ${generationId} has been revoked`)
  }
  if (manifestDigest !== undefined && revoked.manifestDigests.has(manifestDigest)) {
    throw new RsiPolicyVerificationError('REVOKED', `Manifest digest ${manifestDigest} has been revoked`)
  }
  if (signerKeyId !== undefined && revoked.signerKeyIds.has(signerKeyId)) {
    throw new RsiPolicyVerificationError('REVOKED', `Signer ${signerKeyId} has been revoked`)
  }
}

function resolveSnapshotFileInsideGen(genDir: string, relativePath: string): string {
  const resolvedGenDir = resolve(genDir)
  const candidate = resolve(resolvedGenDir, relativePath)
  /* v8 ignore next 7 -- defense-in-depth behind GenerationManifestV1Schema safe relative path validation. */
  if (
    !isSafeRelativePath(relativePath, false)
    || posix.isAbsolute(relativePath)
    || win32.isAbsolute(relativePath)
    || candidate === resolvedGenDir
    || !isPathInsideOrEqual(candidate, resolvedGenDir)
  ) {
    throw new RsiPolicyVerificationError('MANIFEST_INVALID', `Snapshot path escapes generation directory: ${relativePath}`)
  }
  return candidate
}

function verifyAndLoadGeneration(
  config: ResolvedRsiPolicyConfig,
  entry: TrustedWorkspaceEntry,
  storeRoot: string,
  revoked: RevocationState,
  generationId: string,
  revision: number | null,
  expected?: {
    readonly manifestDigest: string
    readonly policyDigest?: string
    readonly experienceDigest?: string | null
  },
): PinnedPolicySnapshot {
  if (!GEN_ID_PATTERN.test(generationId)) {
    throw new RsiPolicyVerificationError('MANIFEST_INVALID', `Invalid generation id: ${generationId}`)
  }
  assertNotRevoked(revoked, generationId, expected?.manifestDigest)

  const genDir = join(storeRoot, 'generations', generationId)
  const manifestPath = join(genDir, 'manifest.v1.json')
  if (!existsSync(manifestPath)) {
    throw new RsiPolicyVerificationError(
      'MANIFEST_MISSING_OR_LEGACY',
      `Generation ${generationId} lacks signed manifest.v1.json (legacy unsigned generations are refused)`,
    )
  }

  const manifestBytes = readBoundedRegularFile(storeRoot, manifestPath, config.maxManifestBytes)
  const manifestRaw = parseStrictObject(manifestBytes, `generations/${generationId}/manifest.v1.json`, 'MANIFEST_INVALID', true)
  const manifestParsed = GenerationManifestV1Schema.safeParse(manifestRaw)
  if (!manifestParsed.success) {
    throw new RsiPolicyVerificationError('MANIFEST_INVALID', `Invalid manifest.v1.json: ${manifestParsed.error.message}`)
  }
  const manifest: GenerationManifestV1 = manifestParsed.data

  if (manifest.workspaceId !== entry.workspaceId) {
    throw new RsiPolicyVerificationError(
      'WORKSPACE_UNTRUSTED',
      `Manifest workspaceId ${manifest.workspaceId} does not match trusted workspace ${entry.workspaceId}`,
    )
  }
  if (manifest.generationId !== generationId) {
    throw new RsiPolicyVerificationError(
      'MANIFEST_INVALID',
      `Manifest generationId ${manifest.generationId} does not match directory ${generationId}`,
    )
  }
  assertNotRevoked(revoked, manifest.generationId, manifest.manifestDigest, manifest.signer.keyId)

  const computedDigest = computeManifestV1Digest(manifestRaw)
  if (computedDigest !== manifest.manifestDigest) {
    throw new RsiPolicyVerificationError(
      'DIGEST_MISMATCH',
      `Manifest ${generationId} digest mismatch: expected ${manifest.manifestDigest}, computed ${computedDigest}`,
    )
  }
  if (expected !== undefined && manifest.manifestDigest !== expected.manifestDigest) {
    throw new RsiPolicyVerificationError(
      'PINNED_MISMATCH',
      `Manifest ${generationId} digest ${manifest.manifestDigest} does not match expected ${expected.manifestDigest}`,
    )
  }

  const signer = findSigner(entry, manifest.signer.keyId)
  if (signer === undefined) {
    throw new RsiPolicyVerificationError('SIGNATURE_INVALID', `Untrusted manifest signer ${manifest.signer.keyId}`)
  }
  if (!verifyEd25519Signature(manifestV1SigningMessage(manifest.manifestDigest), manifest.signature, signer.publicKeyPem)) {
    throw new RsiPolicyVerificationError('SIGNATURE_INVALID', `Invalid Ed25519 signature on manifest ${generationId}`)
  }
  if (!entry.trustedApprovers.includes(manifest.approver.id)) {
    throw new RsiPolicyVerificationError('WORKSPACE_UNTRUSTED', `Untrusted manifest approver ${manifest.approver.id}`)
  }
  if (!manifest.verification.passed) {
    throw new RsiPolicyVerificationError('VERIFICATION_REQUIRED', `Generation ${generationId} failed verification`)
  }
  if (
    SESSION_FORMAT_VERSION < manifest.compatibleRange.minSessionFormat
    || SESSION_FORMAT_VERSION > manifest.compatibleRange.maxSessionFormat
    || 1 < manifest.compatibleRange.minPolicySchemaVersion
    || 1 > manifest.compatibleRange.maxPolicySchemaVersion
  ) {
    throw new RsiPolicyVerificationError(
      'INCOMPATIBLE_RANGE',
      `Generation ${generationId} incompatible with session format ${SESSION_FORMAT_VERSION} / policy schema 1`,
    )
  }

  const entryAllowed = new Set<RsiMutablePolicyField>(entry.allowedFields)
  for (const field of manifest.allowedFields) {
    if (!MUTABLE_FIELD_SET.has(field) || !entryAllowed.has(field)) {
      throw new RsiPolicyVerificationError('DISALLOWED_FIELD', `Field ${field} is not allowed for workspace ${entry.workspaceId}`)
    }
  }
  const manifestAllowed = new Set<string>(manifest.allowedFields)

  if (expected?.policyDigest !== undefined && manifest.policySnapshot.digest !== expected.policyDigest) {
    throw new RsiPolicyVerificationError(
      'PINNED_MISMATCH',
      `Policy digest ${manifest.policySnapshot.digest} does not match pinned ${expected.policyDigest}`,
    )
  }
  const actualExpDigest = manifest.experienceSnapshot?.digest ?? null
  if (expected?.experienceDigest !== undefined && actualExpDigest !== expected.experienceDigest) {
    throw new RsiPolicyVerificationError(
      'PINNED_MISMATCH',
      `Experience digest ${String(actualExpDigest)} does not match pinned ${String(expected.experienceDigest)}`,
    )
  }

  const policyPath = resolveSnapshotFileInsideGen(genDir, manifest.policySnapshot.path)
  const policyBytes = readBoundedRegularFile(storeRoot, policyPath, config.maxPolicyBytes)
  const actualPolicyDigest = sha256Hex(policyBytes)
  if (actualPolicyDigest !== manifest.policySnapshot.digest) {
    throw new RsiPolicyVerificationError(
      'DIGEST_MISMATCH',
      `Policy snapshot digest mismatch for ${generationId}: expected ${manifest.policySnapshot.digest}, got ${actualPolicyDigest}`,
    )
  }
  // Policy snapshot permits dynamic toolGuidance keys (UTF-8 / non-BMP / numeric strings),
  // hashed by raw bytes above and restricted strictly by Stage-1 top-level whitelist below.
  const policyRaw = parseStrictObject(policyBytes, `generations/${generationId}/${manifest.policySnapshot.path}`, 'MANIFEST_INVALID', false)
  for (const key of Object.keys(policyRaw)) {
    if (key === 'schemaVersion') continue
    if (!MUTABLE_FIELD_SET.has(key) || !manifestAllowed.has(key) || !entryAllowed.has(key as RsiMutablePolicyField)) {
      throw new RsiPolicyVerificationError('DISALLOWED_FIELD', `Policy snapshot contains disallowed field ${JSON.stringify(key)}`)
    }
  }
  const policyParsed = PolicySnapshotV1Schema.safeParse(policyRaw)
  if (!policyParsed.success) {
    throw new RsiPolicyVerificationError('DISALLOWED_FIELD', `Invalid policy snapshot: ${policyParsed.error.message}`)
  }
  const policy: PolicySnapshotV1 = policyParsed.data

  if (manifest.experienceSnapshot !== null) {
    const expPath = resolveSnapshotFileInsideGen(genDir, manifest.experienceSnapshot.path)
    const expBytes = readBoundedRegularFile(storeRoot, expPath, config.maxExperienceBytes)
    const actualExperienceDigest = sha256Hex(expBytes)
    if (actualExperienceDigest !== manifest.experienceSnapshot.digest) {
      throw new RsiPolicyVerificationError(
        'DIGEST_MISMATCH',
        `Experience snapshot digest mismatch for ${generationId}: expected ${manifest.experienceSnapshot.digest}, got ${actualExperienceDigest}`,
      )
    }
    const expRaw = parseStrictObject(expBytes, `generations/${generationId}/${manifest.experienceSnapshot.path}`, 'MANIFEST_INVALID', true)
    const expParsed = ExperienceSnapshotV1Schema.safeParse(expRaw)
    if (!expParsed.success) {
      throw new RsiPolicyVerificationError('MANIFEST_INVALID', `Invalid experience snapshot: ${expParsed.error.message}`)
    }
  }

  return Object.freeze({
    workspaceId: entry.workspaceId,
    generationId: manifest.generationId,
    revision,
    manifestDigest: manifest.manifestDigest,
    policyDigest: manifest.policySnapshot.digest,
    experienceDigest: actualExpDigest,
    allowedFields: Object.freeze([...manifest.allowedFields]),
    signerKeyId: manifest.signer.keyId,
    approverId: manifest.approver.id,
    policy: Object.freeze(policy),
  })
}

/**
 * Resolve and verify the active `stable` generation for a brand-new root Session.
 * Enforces monotonic pointer & revocation watermarks across process restarts.
 * @param config - normalized `@redspark/rsh-rsi-policy` settings.
 * @param cwd - session working directory.
 * @param projectRoot - optional discovered project root containing `cwd`.
 * @returns disabled, baseline (with reason), or verified pinned snapshot.
 */
export async function resolveNewRootSessionPolicy(
  config: ResolvedRsiPolicyConfig,
  cwd: string,
  projectRoot?: string,
): Promise<ResolvedSessionPolicy> {
  if (!config.enabled) return { kind: 'disabled' }
  const scopeBounds = resolveWorkspaceScopeBounds(cwd, projectRoot)
  const registry = loadTrustedRegistry(config, scopeBounds)
  if (registry === undefined) {
    return { kind: 'baseline', workspaceId: null, reason: 'registry-absent' }
  }
  const match = findTrustedWorkspace(registry, scopeBounds)
  if (match === undefined || scopeBounds === undefined) {
    return { kind: 'baseline', workspaceId: null, reason: 'workspace-unregistered' }
  }
  const { entry, canonicalWorkspaceRoot } = match
  if (!entry.enabled) {
    return { kind: 'baseline', workspaceId: entry.workspaceId, reason: 'workspace-disabled' }
  }
  const storeRoot = validateStoreBoundary(config, entry, canonicalWorkspaceRoot, scopeBounds)
  const { stateBase, stateFilePath } = resolveStatePaths(config, entry)

  return withFileLock(stateFilePath, async () => {
    const state = readPersistedState(stateBase, stateFilePath, entry, storeRoot)
    const { revoked, nextState } = await loadAndPersistRevocationState(entry, storeRoot, stateBase, stateFilePath, state)

    const refPath = join(storeRoot, 'refs', 'stable.json')
    if (!existsSync(refPath)) {
      throw new RsiPolicyVerificationError('REF_INVALID', `Missing refs/stable.json in ${storeRoot}`)
    }
    const refBytes = readBoundedRegularFile(storeRoot, refPath, DEFAULT_MAX_METADATA_BYTES)
    const refRaw = parseStrictObject(refBytes, 'refs/stable.json', 'REF_INVALID', true)
    const refParsed = StableRefV1Schema.safeParse(refRaw)
    if (!refParsed.success) {
      throw new RsiPolicyVerificationError('REF_INVALID', `Invalid refs/stable.json: ${refParsed.error.message}`)
    }
    const stableRef = refParsed.data
    if (stableRef.workspaceId !== entry.workspaceId) {
      throw new RsiPolicyVerificationError(
        'WORKSPACE_UNTRUSTED',
        `refs/stable.json workspaceId ${stableRef.workspaceId} does not match ${entry.workspaceId}`,
      )
    }
    assertNotRevoked(revoked, stableRef.generation, stableRef.manifestDigest, stableRef.signer.keyId)

    const signer = findSigner(entry, stableRef.signer.keyId)
    if (signer === undefined) {
      throw new RsiPolicyVerificationError('SIGNATURE_INVALID', `Untrusted ref signer ${stableRef.signer.keyId}`)
    }
    if (!verifyEd25519Signature(refV1SigningMessage(refRaw), stableRef.signature, signer.publicKeyPem)) {
      throw new RsiPolicyVerificationError('SIGNATURE_INVALID', 'Invalid Ed25519 signature on refs/stable.json')
    }

    if (stableRef.revision < entry.minStableRevision) {
      throw new RsiPolicyVerificationError(
        'ROLLBACK_OR_REPLAY',
        `refs/stable.json revision ${stableRef.revision} below trusted minStableRevision ${entry.minStableRevision}`,
      )
    }
    if (entry.trustedStableAnchor !== undefined) {
      if (stableRef.revision < entry.trustedStableAnchor.revision) {
        throw new RsiPolicyVerificationError(
          'ROLLBACK_OR_REPLAY',
          `refs/stable.json revision ${stableRef.revision} below trustedStableAnchor ${entry.trustedStableAnchor.revision}`,
        )
      }
      if (
        stableRef.revision === entry.trustedStableAnchor.revision
        && stableRef.manifestDigest !== entry.trustedStableAnchor.manifestDigest
      ) {
        throw new RsiPolicyVerificationError(
          'ROLLBACK_OR_REPLAY',
          'refs/stable.json at anchor revision does not match trustedStableAnchor manifestDigest',
        )
      }
    }

    const refCanonicalDigest = sha256Hex(Buffer.from(canonicalJson(refRaw), 'utf8'))
    if (nextState.stable !== null) {
      if (stableRef.revision < nextState.stable.revision) {
        throw new RsiPolicyVerificationError(
          'ROLLBACK_OR_REPLAY',
          `Stale refs/stable.json revision ${stableRef.revision} rejected (< persisted high-watermark ${nextState.stable.revision})`,
        )
      }
      if (stableRef.revision === nextState.stable.revision && refCanonicalDigest !== nextState.stable.refCanonicalDigest) {
        throw new RsiPolicyVerificationError(
          'ROLLBACK_OR_REPLAY',
          `refs/stable.json revision ${stableRef.revision} mutated with different content`,
        )
      }
    }

    const snapshot = verifyAndLoadGeneration(
      config,
      entry,
      storeRoot,
      revoked,
      stableRef.generation,
      stableRef.revision,
      { manifestDigest: stableRef.manifestDigest },
    )

    if (nextState.stable === null || stableRef.revision > nextState.stable.revision) {
      assertNoSymlinks(stateBase, stateFilePath, false)
      await writePersistedState(stateFilePath, {
        ...nextState,
        stable: {
          revision: stableRef.revision,
          generation: stableRef.generation,
          manifestDigest: stableRef.manifestDigest,
          refCanonicalDigest,
        },
      })
    }

    return { kind: 'applied', snapshot }
  })
}

function resolvePinnedWorkspaceEntry(
  config: ResolvedRsiPolicyConfig,
  cwd: string,
  expectedWorkspaceId: string,
  contextLabel: string,
  projectRoot?: string,
): {
  readonly entry: TrustedWorkspaceEntry
  readonly canonicalWorkspaceRoot: string
  readonly scopeBounds: WorkspaceScopeBounds
} {
  const scopeBounds = resolveWorkspaceScopeBounds(cwd, projectRoot)
  const registry = loadTrustedRegistry(config, scopeBounds)
  if (registry === undefined) {
    throw new RsiPolicyVerificationError('WORKSPACE_UNTRUSTED', `Trusted workspace registry missing during ${contextLabel}`)
  }
  const match = findTrustedWorkspace(registry, scopeBounds)
  if (match === undefined || scopeBounds === undefined || match.entry.workspaceId !== expectedWorkspaceId) {
    throw new RsiPolicyVerificationError(
      'WORKSPACE_UNTRUSTED',
      `Workspace ${cwd} is not trusted for ${contextLabel} workspaceId ${expectedWorkspaceId}`,
    )
  }
  const { entry, canonicalWorkspaceRoot } = match
  if (!entry.enabled) {
    throw new RsiPolicyVerificationError(
      'POLICY_DISABLED_FOR_PINNED_SESSION',
      `Workspace ${entry.workspaceId} disabled policy loading during ${contextLabel}`,
    )
  }
  return { entry, canonicalWorkspaceRoot, scopeBounds }
}

async function verifyPinnedSnapshotLocked(
  config: ResolvedRsiPolicyConfig,
  entry: TrustedWorkspaceEntry,
  storeRoot: string,
  pinned: {
    readonly generationId: string
    readonly revision: number | null
    readonly manifestDigest: string
    readonly policyDigest: string
    readonly experienceDigest: string | null
    readonly signerKeyId: string
  },
): Promise<PinnedPolicySnapshot> {
  const { stateBase, stateFilePath } = resolveStatePaths(config, entry)
  return withFileLock(stateFilePath, async () => {
    const state = readPersistedState(stateBase, stateFilePath, entry, storeRoot)
    const { revoked } = await loadAndPersistRevocationState(entry, storeRoot, stateBase, stateFilePath, state)
    assertNotRevoked(revoked, pinned.generationId, pinned.manifestDigest, pinned.signerKeyId)

    return verifyAndLoadGeneration(
      config,
      entry,
      storeRoot,
      revoked,
      pinned.generationId,
      pinned.revision,
      {
        manifestDigest: pinned.manifestDigest,
        policyDigest: pinned.policyDigest,
        experienceDigest: pinned.experienceDigest,
      },
    )
  })
}

/**
 * Re-verify a Session's pinned generation on resume or fork without consulting `refs/stable.json`.
 * Never silently replaces a pinned policy with `stable` or baseline.
 * @param config - normalized `@redspark/rsh-rsi-policy` settings.
 * @param events - durable Session events read from storage or fork seed.
 * @param cwd - session working directory.
 * @param projectRoot - optional discovered project root containing `cwd`.
 * @returns verified pinned snapshot, baseline (when session was created as baseline), or disabled when unpinned.
 */
export async function resolveExistingSessionPolicy(
  config: ResolvedRsiPolicyConfig,
  events: readonly SessionEvent[],
  cwd: string,
  projectRoot?: string,
): Promise<ResolvedSessionPolicy> {
  const pinnedEvent = events.findLast(
    (event): event is Extract<SessionEvent, { type: 'policy/applied' }> => event.type === 'policy/applied',
  )
  if (pinnedEvent === undefined) {
    const hasStartedConversation = events.some(event => event.type === 'turn/start' || event.type === 'system/message')
    if (hasStartedConversation) {
      return config.enabled
        ? { kind: 'baseline', workspaceId: null, reason: 'existing-unpinned-session' }
        : { kind: 'disabled' }
    }
    return resolveNewRootSessionPolicy(config, cwd, projectRoot)
  }

  const pinned = pinnedEvent.data
  if (pinned.status === 'baseline') {
    return {
      kind: 'baseline',
      workspaceId: pinned.workspaceId,
      reason: pinned.degradeReason ?? 'pinned-baseline',
    }
  }

  if (!config.enabled) {
    throw new RsiPolicyVerificationError(
      'POLICY_DISABLED_FOR_PINNED_SESSION',
      `Session is pinned to generation ${String(pinned.generationId)} (${String(pinned.manifestDigest)}), `
        + 'but policy loading is disabled; start a new baseline session instead of silently dropping policy',
    )
  }

  if (
    pinned.workspaceId === null
    || pinned.generationId === null
    || pinned.manifestDigest === null
    || pinned.policyDigest === null
    || pinned.signerKeyId === null
  ) {
    throw new RsiPolicyVerificationError('PINNED_MISMATCH', 'Corrupt policy/applied event missing pinned identity fields')
  }

  const { entry, canonicalWorkspaceRoot, scopeBounds } = resolvePinnedWorkspaceEntry(
    config,
    cwd,
    pinned.workspaceId,
    'pinned session resume',
    projectRoot,
  )

  const storeRoot = validateStoreBoundary(config, entry, canonicalWorkspaceRoot, scopeBounds)
  const snapshot = await verifyPinnedSnapshotLocked(config, entry, storeRoot, {
    generationId: pinned.generationId,
    revision: pinned.revision,
    manifestDigest: pinned.manifestDigest,
    policyDigest: pinned.policyDigest,
    experienceDigest: pinned.experienceDigest,
    signerKeyId: pinned.signerKeyId,
  })
  return {
    kind: 'applied',
    snapshot,
    ...(pinned.parentSessionId === undefined ? {} : { inheritedFrom: pinned.parentSessionId }),
  }
}

/**
 * Re-verify an inherited parent snapshot against current trust and artifact digests for a child Session.
 * Does not consult `refs/stable.json`.
 * @param config - normalized `@redspark/rsh-rsi-policy` settings.
 * @param parentSnapshot - verified snapshot pinned on the parent Session.
 * @param parentSessionId - parent Session identity for lineage recording.
 * @param cwd - child Session working directory (must belong to the same workspace).
 * @param projectRoot - optional discovered project root containing `cwd`.
 * @returns verified inherited policy resolution.
 */
export async function resolveInheritedSessionPolicy(
  config: ResolvedRsiPolicyConfig,
  parentSnapshot: PinnedPolicySnapshot,
  parentSessionId: SessionId,
  cwd: string,
  projectRoot?: string,
): Promise<ResolvedSessionPolicy> {
  if (!config.enabled) {
    throw new RsiPolicyVerificationError(
      'POLICY_DISABLED_FOR_PINNED_SESSION',
      `Cannot spawn child session inheriting ${parentSnapshot.generationId} while policy loading is disabled`,
    )
  }
  const { entry, canonicalWorkspaceRoot, scopeBounds } = resolvePinnedWorkspaceEntry(
    config,
    cwd,
    parentSnapshot.workspaceId,
    'child inheritance',
    projectRoot,
  )
  const storeRoot = validateStoreBoundary(config, entry, canonicalWorkspaceRoot, scopeBounds)
  const snapshot = await verifyPinnedSnapshotLocked(config, entry, storeRoot, {
    generationId: parentSnapshot.generationId,
    revision: parentSnapshot.revision,
    manifestDigest: parentSnapshot.manifestDigest,
    policyDigest: parentSnapshot.policyDigest,
    experienceDigest: parentSnapshot.experienceDigest,
    signerKeyId: parentSnapshot.signerKeyId,
  })
  return { kind: 'applied', snapshot, inheritedFrom: parentSessionId }
}

/**
 * Build a `policy/applied` audit event payload (`PolicyApplied v1`).
 * Never includes plaintext prompt content, private keys, or repository source code.
 * @param sessionId - Session recording the event.
 * @param resolution - resolved policy outcome for this Session.
 * @returns structured `PolicyAppliedEventData` ready for `Session.append`.
 */
export function buildPolicyAppliedEventData(
  sessionId: SessionId,
  resolution: Exclude<ResolvedSessionPolicy, { kind: 'disabled' }>,
): PolicyAppliedEventData {
  if (resolution.kind === 'baseline') {
    return {
      schemaVersion: 1,
      sessionId,
      workspaceId: resolution.workspaceId,
      status: 'baseline',
      generationId: null,
      revision: null,
      manifestDigest: null,
      policyDigest: null,
      experienceDigest: null,
      allowedFields: [],
      signerKeyId: null,
      approverId: null,
      degradeReason: resolution.reason,
    }
  }
  const { snapshot, inheritedFrom } = resolution
  return {
    schemaVersion: 1,
    sessionId,
    workspaceId: snapshot.workspaceId,
    status: inheritedFrom === undefined ? 'applied' : 'inherited',
    generationId: snapshot.generationId,
    revision: snapshot.revision,
    manifestDigest: snapshot.manifestDigest,
    policyDigest: snapshot.policyDigest,
    experienceDigest: snapshot.experienceDigest,
    allowedFields: [...snapshot.allowedFields],
    signerKeyId: snapshot.signerKeyId,
    approverId: snapshot.approverId,
    ...(inheritedFrom === undefined ? {} : { parentSessionId: inheritedFrom }),
  }
}
