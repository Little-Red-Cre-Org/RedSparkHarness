# Copyright 2026 Little-Red-Cre-Org
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Draft v1 documents shared with the RSH loader.

Field names here are the frozen draft. Compatibility rules live in
``rsi/contracts/v1/COMPATIBILITY.md``. This module does not load a policy into
a session and it does not move ``stable``.
"""

from __future__ import annotations

import hashlib
import json
from typing import Mapping

FORMAT_VERSION = 1
SCORER_VERSION = "taskset-grade-1"

#: Product policy files a future RSH session may load. Not the OpenCode harness.
PRODUCT_POLICY_FIELDS = (
    "checklist.md",
    "context_preferences.md",
    "tool_guidance.md",
)

POLICY_PAYLOAD = "policy-bundle"
HARNESS_PAYLOAD = "harness-tree"

POLICY_BUNDLE_REQUIRED = (
    "contract",
    "version",
    "payload_kind",
    "parent_id",
    "parent_digest",
    "content_digest",
    "compatible_versions",
    "scope",
    "allowed_fields",
    "source_evidence",
)

GENERATION_MANIFEST_REQUIRED = (
    "contract",
    "version",
    "payload_kind",
    "workspace",
    "stable_generation",
    "policy_digest",
    "experience_digest",
    "parent_id",
    "parent_digest",
    "signers",
    "approver",
    "allowed_fields",
    "validation",
    "compatible_range",
    "last_good_generation",
)


def canonical(obj: object) -> str:
    """One spelling for signed documents: sorted keys, no extra whitespace."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_canonical(obj: object) -> str:
    return hashlib.sha256(canonical(obj).encode("utf-8")).hexdigest()


def missing_fields(doc: Mapping, required: tuple[str, ...]) -> list[str]:
    return [key for key in required if key not in doc or doc[key] is None]


def policy_bundle_document(
    *,
    payload_kind: str,
    parent_id: str,
    parent_digest: str,
    content_digest: str,
    allowed_fields: list[str],
    scope: str,
    source_evidence: list[str],
    diff_summary: dict | None = None,
) -> dict:
    """A PolicyBundle v1 body. Product bundles cannot name other fields."""
    if payload_kind not in (POLICY_PAYLOAD, HARNESS_PAYLOAD):
        raise ValueError(f"unknown payload_kind {payload_kind!r}")
    fields = list(allowed_fields)
    if payload_kind == POLICY_PAYLOAD:
        extra = [name for name in fields if name not in PRODUCT_POLICY_FIELDS]
        if extra:
            raise ValueError(
                "policy-bundle v1 only allows "
                + ", ".join(PRODUCT_POLICY_FIELDS)
                + "; refused "
                + ", ".join(extra)
            )
        if not fields:
            raise ValueError("policy-bundle v1 needs at least one allowed field")
    doc = {
        "contract": "PolicyBundle",
        "version": FORMAT_VERSION,
        "payload_kind": payload_kind,
        "parent_id": parent_id,
        "parent_digest": parent_digest,
        "content_digest": content_digest,
        "compatible_versions": [FORMAT_VERSION],
        "scope": scope,
        "allowed_fields": fields,
        "source_evidence": list(source_evidence),
    }
    if diff_summary is not None:
        doc["diff_summary"] = diff_summary
    missing = missing_fields(doc, POLICY_BUNDLE_REQUIRED)
    if missing:
        raise ValueError("policy bundle missing " + ", ".join(missing))
    return doc


def generation_manifest_document(
    *,
    payload_kind: str,
    workspace: str,
    stable_generation: str,
    policy_digest: str,
    experience_digest: str,
    parent_id: str,
    parent_digest: str,
    signers: list[str],
    approver: str,
    allowed_fields: list[str],
    validation: dict,
    last_good_generation: str,
) -> dict:
    """A GenerationManifest v1 body. ``payload_kind`` selects who may apply it."""
    if payload_kind == POLICY_PAYLOAD:
        extra = [name for name in allowed_fields if name not in PRODUCT_POLICY_FIELDS]
        if extra:
            raise ValueError(
                "a policy-bundle manifest cannot allow " + ", ".join(extra)
            )
    doc = {
        "contract": "GenerationManifest",
        "version": FORMAT_VERSION,
        "payload_kind": payload_kind,
        "workspace": workspace,
        "stable_generation": stable_generation,
        "policy_digest": policy_digest,
        "experience_digest": experience_digest,
        "parent_id": parent_id,
        "parent_digest": parent_digest,
        "signers": list(signers),
        "approver": approver,
        "allowed_fields": list(allowed_fields),
        "validation": validation,
        "compatible_range": {"min": FORMAT_VERSION, "max": FORMAT_VERSION},
        "last_good_generation": last_good_generation,
    }
    missing = missing_fields(doc, GENERATION_MANIFEST_REQUIRED)
    if missing:
        raise ValueError("generation manifest missing " + ", ".join(missing))
    return doc


def rsh_session_policy_ok(doc: Mapping) -> bool:
    """Whether a new RSH session may load this manifest as a workspace policy.

    Harness-tree manifests are attested RSI generations. They are not session
    policies. A reader that does not implement ``policy-bundle`` must ignore
    the document rather than apply the harness text.
    """
    if doc.get("contract") != "GenerationManifest" or doc.get("version") != FORMAT_VERSION:
        return False
    if doc.get("payload_kind") != POLICY_PAYLOAD:
        return False
    if missing_fields(doc, GENERATION_MANIFEST_REQUIRED):
        return False
    span = doc.get("compatible_range")
    if not isinstance(span, Mapping):
        return False
    if span.get("min") != FORMAT_VERSION or span.get("max") != FORMAT_VERSION:
        return False
    fields = doc.get("allowed_fields")
    if not isinstance(fields, list) or not fields:
        return False
    if any(name not in PRODUCT_POLICY_FIELDS for name in fields):
        return False
    return True


__all__ = [
    "FORMAT_VERSION",
    "GENERATION_MANIFEST_REQUIRED",
    "HARNESS_PAYLOAD",
    "POLICY_BUNDLE_REQUIRED",
    "POLICY_PAYLOAD",
    "PRODUCT_POLICY_FIELDS",
    "SCORER_VERSION",
    "canonical",
    "generation_manifest_document",
    "missing_fields",
    "policy_bundle_document",
    "rsh_session_policy_ok",
    "sha256_canonical",
]
