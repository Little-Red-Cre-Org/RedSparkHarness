#!/usr/bin/env python3
"""Generate and verify cross-language bilingual (EN/ZH/non-BMP/numeric) golden fixtures for RSI Protocol v1.

Test-only fixture generator. Public fixture output contains ONLY the Ed25519 SPKI public key
(never writes private keys into fixtures/).
"""

from __future__ import annotations

import base64
import hashlib
import json
import shutil
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

MANIFEST_DOMAIN = b"rsh-rsi-manifest-v1\n"
REF_DOMAIN = b"rsh-rsi-ref-v1\n"
REVOKED_DOMAIN = b"rsh-rsi-revoked-v1\n"

# Deterministic in-memory test seed; private key material is NEVER written to fixtures/.
_EPHEMERAL_TEST_SEED = hashlib.sha256(b"rsh-rsi-policy-test-fixture-signer-v1").digest()
KEY_ID = "signer-test-1"
APPROVER_ID = "approver-test-1"
WORKSPACE_ID = "ws-golden-en-zh"


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sign_ed25519(private_key: Ed25519PrivateKey, message: bytes) -> str:
    return base64.b64encode(private_key.sign(message)).decode("ascii")


def write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write_json(path: Path, obj: Any) -> None:
    write_bytes(path, (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))


def build_signed_generation(
    store_root: Path,
    private_key: Ed25519PrivateKey,
    *,
    gen_id: str,
    parent_gen_id: str | None,
    parent_manifest_digest: str | None,
    kind: str,
    created_at: str,
    policy: dict[str, Any],
    experience: dict[str, Any] | None,
    allowed_fields: list[str],
    last_usable: str | None,
) -> dict[str, Any]:
    gen_dir = store_root / "generations" / gen_id
    policy_bytes = (json.dumps(policy, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    write_bytes(gen_dir / "policy.json", policy_bytes)
    policy_digest = sha256_hex(policy_bytes)

    exp_pointer = None
    if experience is not None:
        exp_bytes = (json.dumps(experience, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        write_bytes(gen_dir / "experience.json", exp_bytes)
        exp_pointer = {"digest": sha256_hex(exp_bytes), "path": "experience.json"}

    manifest_body: dict[str, Any] = {
        "schemaVersion": 1,
        "workspaceId": WORKSPACE_ID,
        "generationId": gen_id,
        "parentGenerationId": parent_gen_id,
        "parentManifestDigest": parent_manifest_digest,
        "kind": kind,
        "createdAt": created_at,
        "policySnapshot": {"digest": policy_digest, "path": "policy.json"},
        "experienceSnapshot": exp_pointer,
        "allowedFields": allowed_fields,
        "compatibleRange": {
            "minSessionFormat": 3,
            "maxSessionFormat": 3,
            "minPolicySchemaVersion": 1,
            "maxPolicySchemaVersion": 1,
        },
        "lastUsableGenerationId": last_usable,
        "verification": {
            "verdictId": f"verdict-{gen_id}",
            "passed": True,
            "evaluatedAt": created_at,
            "summary": f"Verified golden fixture {gen_id}",
        },
        "signer": {
            "keyId": KEY_ID,
            "algorithm": "ed25519",
            "signedAt": created_at,
        },
        "approver": {
            "id": APPROVER_ID,
            "mode": "manual",
            "approvedAt": created_at,
        },
    }
    manifest_digest = sha256_hex(canonical_json(manifest_body).encode("utf-8"))
    signature = sign_ed25519(private_key, MANIFEST_DOMAIN + manifest_digest.encode("utf-8"))
    manifest = {
        **manifest_body,
        "manifestDigest": manifest_digest,
        "signature": signature,
    }
    write_json(gen_dir / "manifest.v1.json", manifest)
    return manifest


def build_signed_ref(
    private_key: Ed25519PrivateKey,
    *,
    gen_id: str,
    manifest_digest: str,
    revision: int,
    updated_at: str,
    by: str,
    reason: str,
) -> dict[str, Any]:
    ref_body = {
        "schemaVersion": 1,
        "workspaceId": WORKSPACE_ID,
        "generation": gen_id,
        "manifestDigest": manifest_digest,
        "revision": revision,
        "updatedAt": updated_at,
        "by": by,
        "reason": reason,
        "signer": {
            "keyId": KEY_ID,
            "algorithm": "ed25519",
            "signedAt": updated_at,
        },
    }
    sig = sign_ed25519(private_key, REF_DOMAIN + canonical_json(ref_body).encode("utf-8"))
    return {**ref_body, "signature": sig}


def build_signed_revoked(
    private_key: Ed25519PrivateKey,
    *,
    revision: int,
    updated_at: str,
    revoked_generations: list[str],
    revoked_digests: list[str],
    reason: str,
) -> dict[str, Any]:
    body = {
        "schemaVersion": 1,
        "workspaceId": WORKSPACE_ID,
        "revision": revision,
        "updatedAt": updated_at,
        "revokedGenerations": revoked_generations,
        "revokedManifestDigests": revoked_digests,
        "revokedSignerKeyIds": [],
        "reason": reason,
        "signer": {
            "keyId": KEY_ID,
            "algorithm": "ed25519",
            "signedAt": updated_at,
        },
    }
    sig = sign_ed25519(private_key, REVOKED_DOMAIN + canonical_json(body).encode("utf-8"))
    return {**body, "signature": sig}


def main() -> None:
    base = Path(__file__).resolve().parent
    pos = base / "positive"
    neg = base / "negative"
    pub_dir = base / "public-keys"
    old_keys_dir = base / "test-keys"
    for d in (pos, neg, pub_dir, old_keys_dir):
        if d.exists():
            shutil.rmtree(d)

    private_key = Ed25519PrivateKey.from_private_bytes(_EPHEMERAL_TEST_SEED)
    public_pem = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    ).decode("utf-8")

    # Public fixtures ship SPKI public key ONLY (zero private key material).
    write_json(pub_dir / "signer-test-1.pub.json", {
        "keyId": KEY_ID,
        "algorithm": "ed25519",
        "publicKeyPem": public_pem,
    })

    # Canonicalization cross-language test vector (EN + ZH + non-BMP + PUA U+E000 vs U+1F600 + numeric keys)
    canonical_vector_obj = {
        "10": "ten",
        "2": "two",
        "001": "padded",
        "\U0001f600": "non-bmp-grin",
        "\ue000": "bmp-pua",
        "\U00020000": "cjk-ext-b-𠀀",
        "中文键": "中文值🚀",
        "alpha": "english",
        "nested": {"b": 2, "a": 1, "maxSafe": 9007199254740991},
    }
    canonical_vector_str = canonical_json(canonical_vector_obj)
    write_json(pos / "canonical-vector.json", {
        "input": canonical_vector_obj,
        "canonical": canonical_vector_str,
        "sha256": sha256_hex(canonical_vector_str.encode("utf-8")),
    })

    # Positive store with EN + ZH + non-BMP + numeric toolGuidance keys
    store_pos = pos / "store"
    policy_a = {
        "schemaVersion": 1,
        "checklist": [
            "Verify original live session state before triggering reload or reselection.",
            "先检查原会话上的可见结果，再执行重载或重选。🚀",
        ],
        "contextPreferences": {
            "preferredInstructionFiles": ["AGENTS.md", "CLAUDE.md"],
            "prioritizePaths": ["rsh/Engine/core/"],
            "focusHints": ["Keep session event logs aligned / 核对会话事件与状态投影 (𠀀)"],
        },
        "toolGuidance": {
            "read_file": "Read target files and tests before editing / 修改前先读取目标文件与测试。",
            "2": "Numeric key ordering check (2 before 10).",
            "10": "Numeric key ordering check (10 after 2).",
        },
    }
    exp_a = {
        "schemaVersion": 1,
        "summary": "Baseline experience g0001: check live session rendering first / 基线经验 g0001。",
        "entries": [
            {
                "id": "exp-001",
                "title": "Live session check / 原会话可见性检查",
                "summary": "Avoid masking auto-refresh regressions with manual reselection.",
                "sourceGenerationId": "g0001",
            }
        ],
    }
    m1 = build_signed_generation(
        store_pos,
        private_key,
        gen_id="g0001",
        parent_gen_id=None,
        parent_manifest_digest=None,
        kind="base",
        created_at="2026-12-16T10:00:00Z",
        policy=policy_a,
        experience=exp_a,
        allowed_fields=["checklist", "contextPreferences", "toolGuidance"],
        last_usable=None,
    )

    policy_b = {
        "schemaVersion": 1,
        "checklist": [
            "GOLDEN_POLICY_B_MARKER: Confirm state-change event emits before UI refresh.",
            "黄金策略B标记：确认状态变更事件先于界面刷新发出。🚀",
        ],
        "contextPreferences": {
            "preferredInstructionFiles": ["CLAUDE.md", "AGENTS.md"],
            "prioritizePaths": ["rsh/Engine/context/"],
            "focusHints": ["GOLDEN_FOCUS_B: Inspect context assembly order / 检查上下文装配顺序"],
        },
        "toolGuidance": {
            "read_file": "GOLDEN_TOOL_B: Inspect exact schema types before editing.",
        },
    }
    exp_b = {
        "schemaVersion": 1,
        "summary": "EXPERIENCE_SECRET_DO_NOT_INJECT_B: Candidate g0002 verified experience.",
        "entries": [
            {
                "id": "exp-002",
                "title": "Event ordering / 事件顺序",
                "summary": "EXPERIENCE_ENTRY_DO_NOT_INJECT_B: Verified on unseen file-watcher task.",
                "sourceGenerationId": "g0002",
            }
        ],
    }
    m2 = build_signed_generation(
        store_pos,
        private_key,
        gen_id="g0002",
        parent_gen_id="g0001",
        parent_manifest_digest=m1["manifestDigest"],
        kind="manual",
        created_at="2026-12-16T10:05:00Z",
        policy=policy_b,
        experience=exp_b,
        allowed_fields=["checklist", "contextPreferences", "toolGuidance"],
        last_usable="g0001",
    )

    ref_a_rev1 = build_signed_ref(
        private_key,
        gen_id="g0001",
        manifest_digest=m1["manifestDigest"],
        revision=1,
        updated_at="2026-12-16T10:00:00Z",
        by="manual-init",
        reason="Initial signed generation A",
    )
    ref_b_rev2 = build_signed_ref(
        private_key,
        gen_id="g0002",
        manifest_digest=m2["manifestDigest"],
        revision=2,
        updated_at="2026-12-16T10:05:00Z",
        by="manual-adopt",
        reason="Adopt signed generation B",
    )
    ref_a_rev3_rollback = build_signed_ref(
        private_key,
        gen_id="g0001",
        manifest_digest=m1["manifestDigest"],
        revision=3,
        updated_at="2026-12-16T10:10:00Z",
        by="manual-rollback",
        reason="Rollback to signed generation A (monotonic revision 3)",
    )
    write_json(store_pos / "refs" / "stable.json", ref_a_rev1)
    write_json(pos / "ref-a-rev1.json", ref_a_rev1)
    write_json(pos / "ref-b-rev2.json", ref_b_rev2)
    write_json(pos / "ref-a-rev3-rollback.json", ref_a_rev3_rollback)
    write_json(pos / "expected-digests.json", {
        "g0001": {
            "manifestDigest": m1["manifestDigest"],
            "policyDigest": m1["policySnapshot"]["digest"],
            "experienceDigest": m1["experienceSnapshot"]["digest"],
        },
        "g0002": {
            "manifestDigest": m2["manifestDigest"],
            "policyDigest": m2["policySnapshot"]["digest"],
            "experienceDigest": m2["experienceSnapshot"]["digest"],
        },
    })

    # Negative fixtures (stores + strict parser anomaly vectors)
    neg_legacy = neg / "legacy-unsigned" / "store"
    write_json(neg_legacy / "generations" / "g0001" / "manifest.json", {
        "id": "g0001", "parent": None, "content_hash": "deadbeef", "kind": "base", "created_at": 1700000000, "note": "legacy",
    })
    write_json(neg_legacy / "refs" / "stable.json", ref_a_rev1)

    neg_bad_sig = neg / "bad-signature" / "store"
    shutil.copytree(store_pos, neg_bad_sig)
    tampered_m1 = dict(m1)
    tampered_m1["signature"] = base64.b64encode(b"\x00" * 64).decode("ascii")
    write_json(neg_bad_sig / "generations" / "g0001" / "manifest.v1.json", tampered_m1)

    neg_tampered_policy = neg / "tampered-policy" / "store"
    shutil.copytree(store_pos, neg_tampered_policy)
    write_bytes(
        neg_tampered_policy / "generations" / "g0001" / "policy.json",
        b'{"schemaVersion":1,"checklist":["TAMPERED"]}\n',
    )

    neg_disallowed = neg / "disallowed-field" / "store"
    m_disallowed = build_signed_generation(
        neg_disallowed,
        private_key,
        gen_id="g0001",
        parent_gen_id=None,
        parent_manifest_digest=None,
        kind="manual",
        created_at="2026-12-16T10:15:00Z",
        policy={"schemaVersion": 1, "systemPrompt": "Override system prompt!"},
        experience=None,
        allowed_fields=["checklist"],
        last_usable=None,
    )
    write_json(neg_disallowed / "refs" / "stable.json", build_signed_ref(
        private_key,
        gen_id="g0001",
        manifest_digest=m_disallowed["manifestDigest"],
        revision=1,
        updated_at="2026-12-16T10:15:00Z",
        by="attacker",
        reason="disallowed field test",
    ))

    neg_revoked = neg / "revoked-generation" / "store"
    shutil.copytree(store_pos, neg_revoked)
    write_json(neg_revoked / "refs" / "stable.json", ref_b_rev2)
    write_json(neg_revoked / "refs" / "revoked.json", build_signed_revoked(
        private_key,
        revision=1,
        updated_at="2026-12-16T10:20:00Z",
        revoked_generations=["g0002"],
        revoked_digests=[m2["manifestDigest"]],
        reason="Emergency security revocation of g0002",
    ))

    neg_wrong_ws = neg / "wrong-workspace" / "store"
    shutil.copytree(store_pos, neg_wrong_ws)
    write_json(neg_wrong_ws / "refs" / "stable.json", ref_a_rev1)

    neg_dup_fields = neg / "duplicate-allowed-fields" / "store"
    m_dup_fields = build_signed_generation(
        neg_dup_fields,
        private_key,
        gen_id="g0001",
        parent_gen_id=None,
        parent_manifest_digest=None,
        kind="manual",
        created_at="2026-12-16T10:16:00Z",
        policy={"schemaVersion": 1, "checklist": ["Valid signature but duplicate allowedFields"]},
        experience=None,
        allowed_fields=["checklist", "checklist"],
        last_usable=None,
    )
    write_json(neg_dup_fields / "refs" / "stable.json", build_signed_ref(
        private_key,
        gen_id="g0001",
        manifest_digest=m_dup_fields["manifestDigest"],
        revision=1,
        updated_at="2026-12-16T10:16:00Z",
        by="test-negative",
        reason="duplicate allowedFields parity check",
    ))

    neg_empty_policy = neg / "empty-policy" / "store"
    m_empty_policy = build_signed_generation(
        neg_empty_policy,
        private_key,
        gen_id="g0001",
        parent_gen_id=None,
        parent_manifest_digest=None,
        kind="manual",
        created_at="2026-12-16T10:17:00Z",
        policy={"schemaVersion": 1},
        experience=None,
        allowed_fields=["checklist"],
        last_usable=None,
    )
    write_json(neg_empty_policy / "refs" / "stable.json", build_signed_ref(
        private_key,
        gen_id="g0001",
        manifest_digest=m_empty_policy["manifestDigest"],
        revision=1,
        updated_at="2026-12-16T10:17:00Z",
        by="test-negative",
        reason="empty policy parity check",
    ))

    # Parser / encoding anomaly vectors
    parser_neg = neg / "parser-anomalies"
    write_bytes(parser_neg / "duplicate-key.json", b'{"a":1,"\\u0061":2}\n')
    write_bytes(parser_neg / "invalid-utf8.bin", b'{"a":"\xff\xfe"}\n')
    write_bytes(parser_neg / "lone-surrogate.json", b'{"a":"\\ud800"}\n')
    write_bytes(parser_neg / "unsafe-integer.json", b'{"n":9007199254740993}\n')
    write_bytes(parser_neg / "float-number.json", b'{"n":1.5}\n')
    write_bytes(parser_neg / "special-key.json", b'{"__proto__":{"polluted":true}}\n')
    write_bytes(parser_neg / "non-ascii-metadata-key.json", '{"中文键":1}\n'.encode("utf-8"))

    print("Generated hardened golden fixtures (public-key-only) at", base)


if __name__ == "__main__":
    main()
