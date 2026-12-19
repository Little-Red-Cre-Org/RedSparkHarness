# RSI ↔ RSH Stage-1 Protocol Specification (v1)

- Baseline: `581feaa62c4f55bab1ec9da7fac3b0d46821d0df`
- Scope: Shared P0 (Python Store/Gate) ↔ P1 (RSH Read-Only Loader) signed generation & pointer format.

## 1. Directory Layout & Trust Boundary

- **Trusted workspace registry** (user-controlled directory, never inside a repo):
  - Default path: `$RSH_HOME/rsi/trusted-workspaces.json`
  - Anti-rollback / anti-revocation-resurrection watermark state: `$RSH_HOME/rsi/state/<sha256(workspaceId\0storeRoot)[0:32]>.json` (cross-process locked & atomically updated).
  - Allowed `storeRoot` directories: inside `$RSH_HOME/rsi/stores` (or explicit user-controlled `trustedStoreRoots`), strictly **outside** `workspaceRoot` (neither containing nor contained by `workspaceRoot`).
  - **Symlink policy**: Every path component read by RSH (`trusted-workspaces.json`, `rsi/state`, `storeRoot`, `refs/stable.json`, `refs/revoked.json`, `generations/<id>/`, `manifest.v1.json`, `policy.json`, `experience.json`) MUST NOT be a symlink (`lstat.isSymbolicLink()` fails closed), and `workspaceRoot` / `storeRoot` are compared via canonical `realpath`.
- **Store layout** (`<storeRoot>/`):
  - `refs/stable.json` — signed `StableRef v1` pointer (with monotonic `revision >= 1`).
  - `refs/revoked.json` — optional signed `RevokedRegistry v1` emergency revocation list (monotonic `revision >= 1`).
  - `generations/<id>/manifest.v1.json` — signed `GenerationManifest v1` (distinct from legacy `manifest.json`; production reader rejects generations lacking `manifest.v1.json`).
  - `generations/<id>/policy.json` — `PolicySnapshot v1` (UTF-8 JSON, raw SHA-256 matched against `manifest.policySnapshot.digest`).
  - `generations/<id>/experience.json` — `ExperienceSnapshot v1` (UTF-8 JSON, raw SHA-256 matched against `manifest.experienceSnapshot.digest`, optional/`null` in manifest).

## 2. Strict JSON Parsing & Cross-Language Canonicalization

1. **Strict RFC 8259 JSON Rules (applies to all registry, state, manifest, ref, revocation, policy, and experience files)**:
   - Decode UTF-8 strictly (`fatal = true`); reject invalid UTF-8 sequences and UTF-8 BOM (`\uFEFF`).
   - Reject lone UTF-16 surrogates (raw or `\uXXXX` unpaired high/low surrogates).
   - Reject duplicate **decoded** keys within any JSON object (e.g. `{"a":1,"\u0061":2}`).
   - Reject special prototype keys (`__proto__`, `constructor`, `prototype`) in any object.
   - All signed metadata files (`manifest.v1.json`, `refs/stable.json`, `refs/revoked.json`, `trusted-workspaces.json`, `experience.json`) use fixed, exhaustive **ASCII-only** object keys; unknown keys are rejected. Dynamic keys (e.g. `toolGuidance` tool names, which may contain UTF-8 / non-BMP / numeric strings) exist ONLY inside `policy.json` (which is hashed by raw UTF-8 file bytes).
   - Numbers must be integers within the common safe range `[-(2^53 - 1), +(2^53 - 1)]` (`-9007199254740991..9007199254740991`); floats, scientific notation, and `-0` are rejected.
   - All timestamps are ISO-8601 UTC strings (e.g. `"2026-12-16T11:30:00Z"`).
2. **Canonical JSON (`canonicalJson(obj)`)**:
   - Recursively sort all object keys by **Unicode code point order** (identical to Python `sort_keys=True`; handles non-BMP `U+10000+` vs BMP `U+E000..U+FFFF` identically in Python and Node).
   - Preserve array element order.
   - Omit `undefined` object fields; forbid `NaN` / `Infinity` / `-0` / lone surrogates.
   - Compact serialization with no extra whitespace (`separators=(",", ":")` in Python; `JSON.stringify` in Node).
   - Emit raw UTF-8 strings without ASCII escaping (`ensure_ascii=False` in Python; standard `JSON.stringify` in Node).
3. **Manifest Digest (`manifestDigest`)**:
   - Copy `manifest.v1.json`, remove `manifestDigest` and `signature`.
   - `manifestDigest = sha256(utf8(canonicalJson(payload))).hexdigest()` (64 lowercase hex chars).
4. **Snapshot File Digests (`policySnapshot.digest`, `experienceSnapshot.digest`)**:
   - Exact SHA-256 hex digest of the **raw UTF-8 file bytes** on disk (`policy.json` / `experience.json`).

## 3. Ed25519 SPKI Signing & Domain Separation

All signatures use Ed25519 (`algorithm: "ed25519"`), encoded as standard 88-char base64 of the 64-byte raw Ed25519 signature:

- **`manifest.v1.json` (`signature`)**:
  - Message: `utf8("rsh-rsi-manifest-v1\n" + manifestDigest)`
- **`refs/stable.json` (`signature`)**:
  - Remove `signature` from ref object, serialize with `canonicalJson`.
  - Message: `utf8("rsh-rsi-ref-v1\n" + canonicalJson(refWithoutSignature))`
- **`refs/revoked.json` (`signature`)**:
  - Remove `signature` from revocation object, serialize with `canonicalJson`.
  - Message: `utf8("rsh-rsi-revoked-v1\n" + canonicalJson(revokedWithoutSignature))`

**Public-Key-Only & Packaging Rule**:
- `trustedSigners[].publicKeyPem` MUST be an Ed25519 SPKI `-----BEGIN PUBLIC KEY-----` PEM. Private keys (`PRIVATE KEY` PEMs, PKCS#8) are rejected even when Node could derive a public key from them.
- Public fixtures and shipped package payloads MUST NOT contain any private keys or fixture generator scripts.

## 4. Verification Order & Anti-Rollback State (Fail-Closed)

1. Check global `enabled` switch (default `false`).
2. Load `trusted-workspaces.json` (size <= 64 KiB, no symlinks, strict JSON, SPKI key validation), match canonical `workspaceRoot`.
3. Validate `storeRoot` is inside `trustedStoreRoots`, outside `workspaceRoot`, and free of symlinks.
4. Acquire cross-process lock on `$RSH_HOME/rsi/state/<key>.json` (`withFileLock`).
5. **Revocation first + anti-resurrection**:
   - Merge `trustedWorkspace` revocations and persisted `state.revoked`.
   - If `state.revoked` was previously recorded and `refs/revoked.json` is now missing, downgraded (`revision < state.revoked.revision`), swapped at the same revision (`revision === state.revoked.revision` with different canonical digest), or omits any previously revoked generation/digest/signer, reject (`REVOKED_STATE_TAMPERED`).
   - Otherwise verify `refs/revoked.json` Ed25519 signature & anchor/minRevision, persist updated `state.revoked` atomically before continuing.
6. For a **new root session**:
   - Read and verify `refs/stable.json` (`schemaVersion == 1`, `workspaceId`, `revision >= minStableRevision`, optional `trustedStableAnchor`, signer trust, Ed25519 signature), confirm target is not revoked.
   - Reject if `stableRef.revision < state.stable.revision` or `stableRef.revision === state.stable.revision` with different canonical digest (`ROLLBACK_OR_REPLAY`).
   - Load and verify `manifest.v1.json`, `policy.json`, and `experience.json`, then atomically persist `state.stable`.
7. For a **resumed session**:
   - Read the pinned `policy/applied` event (`generationId`, `manifestDigest`, `policyDigest`, `experienceDigest`, `workspaceId`).
   - Refuse resume if disabled, workspace untrusted, generation/digest/signer revoked, manifest missing/legacy, or any digest/signature mismatches. **Never** consult `refs/stable.json` to silently swap a pinned session to a newer generation or baseline.
8. For **child / forked sessions**:
   - Inherit the parent's pinned snapshot (`status: "inherited"`), still enforcing revocation checks.

## 5. Stage-1 Policy Field Whitelist & Semantics

- `policy.json` (`schemaVersion: 1`) permits ONLY keys in `allowedFields` subset of:
  - `checklist`: `string[]` (max 32 items, <= 512 chars each)
  - `contextPreferences`: `{ preferredInstructionFiles?: string[], prioritizePaths?: string[], focusHints?: string[] }` (relative paths only, no `..`; reorders already-discovered readable instruction files only, never expands readable scope or `maxBytes`)
  - `toolGuidance`: `Record<string, string>` (advisory notes only; never adds tools or grants permissions)
- Unknown or privileged keys (`systemPrompt`, `scripts`, `tools`, `sandbox`, `hooks`, `credentials`, `env`, `budget`, `network`, etc.) fail validation immediately. All field string length caps (`128`, `256`, `512`, `1024`, `2048`, `4096`) count Unicode code points (`len(str)` in Python), independent of UTF-8 file byte caps (`64 KiB` / `32 KiB`).
- `experience.json` (`schemaVersion: 1`, `{ summary, entries }`): digest-verified and pinned in `policy/applied` for lineage/resume/child inheritance, and **NOT auto-injected** into the conversation model prompt body.

## 6. Golden Fixtures

Generated by `fixtures/protocol-v1/generate_fixtures.py` (public fixtures contain SPKI public key only, zero private keys):
- Public SPKI key: `fixtures/protocol-v1/public-keys/signer-test-1.pub.json`
- Positive bilingual store (EN + ZH + non-BMP `🚀`/`𠀀` + numeric keys `"10"`/`"2"`/`"001"` + `U+E000` vs `U+1F600` canonical sort vector): `fixtures/protocol-v1/positive/`
- Negative security & parser vectors: `fixtures/protocol-v1/negative/` (`legacy-unsigned`, `bad-signature`, `tampered-policy`, `disallowed-field`, `revoked-generation`, `wrong-workspace`, `duplicate-key.json`, `invalid-utf8.bin`, `lone-surrogate.json`, `unsafe-integer.json`, `special-key.json`, `non-ascii-metadata-key.json`)
