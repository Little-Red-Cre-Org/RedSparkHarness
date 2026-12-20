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

"""Stage-2 TaskEvidence v1 admission, clean-environment isolated replay, and audit/revocation.

This module implements the Python consumer/replay side of Stage-2 task evidence:
- Fail-closed strict JSON decoding and whitelist redaction validation matching
  ``@redspark/rsh-task-evidence``.
- Mandatory precondition enforcement (trusted store paths disjoint from untrusted workspaces,
  canonical workspace resolution, actual Git snapshot & hidden assertion verification, current
  live grant verification, revocation check, and mandatory Linux user/mount namespace confinement
  without unconfined subprocess or parent-process fallback).
- Clean-environment isolated replay of ``behavior.py`` without copying ``tests/``,
  ``oracle/``, scorer keys, or trusting planted ``answer.txt`` cache artifacts.
- HMAC-SHA256 ``ReplayReceipt.v1`` verification that stays strictly isolated from
  ``ScoreReceipt`` and production ``store.promote`` / ``attested`` adoption.
- Append-only sanitized ``audit.jsonl`` logging using closed safe reason codes without copying
  rejected payloads, raw identifiers, or secret strings.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import stat as stat_mod
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Mapping, Sequence

from .export_v1 import StrictJsonError, assert_no_symlink, canonical_json, parse_strict_json

TASK_EVIDENCE_SCHEMA = "TaskEvidence.v1"
REPLAY_RECEIPT_SCHEMA = "ReplayReceipt.v1"
REVOCATION_LIST_SCHEMA = "RevocationList.v1"
TASK_EVIDENCE_AUDIT_SCHEMA = "TaskEvidenceAudit.v1"

MAX_STRING_CHARS = 200
MAX_METADATA_BYTES = 65_536

EVIDENCE_KEYS = frozenset(
    {
        "allowed_context",
        "assertion_ref",
        "authorization",
        "evidence_id",
        "failure_class",
        "goal",
        "redacted_result",
        "repo_snapshot",
        "schema",
        "workspace_scope",
    }
)
RESULT_KEYS = frozenset({"catalog_label", "exit_code", "outcome", "turn_end_kind", "visible_on"})
AUTH_KEYS = frozenset({"approver", "grant_id", "not_after", "not_before", "scope", "state"})
ASSERTION_KEYS = frozenset({"name", "version"})
GRANT_ENTRY_KEYS = frozenset(
    {
        "allowedContext",
        "assertionRef",
        "authorization",
        "goal",
        "repoSnapshot",
        "workspaceRoot",
        "workspaceScope",
    }
)
RECEIPT_KEYS = frozenset(
    {
        "behavior_sha256",
        "evidence_id",
        "evidence_sha256",
        "hmac_sha256",
        "oracle_sha256",
        "schema",
        "signer",
        "trial_id",
        "workspace_scope",
    }
)

SAFE_AUDIT_REASONS = frozenset(
    {
        "granted",
        "verified",
        "sample-deleted",
        "revoked",
        "not-object",
        "unknown-field",
        "missing-field",
        "schema",
        "secret-pattern",
        "session-marker",
        "home-path",
        "overlong-string",
        "evidence-id",
        "workspace-scope",
        "snapshot",
        "goal",
        "failure-class",
        "allowed-context",
        "redacted-result",
        "outcome",
        "turn-end-kind",
        "visible-on",
        "catalog-label",
        "exit-code",
        "assertion-ref",
        "assertion-name",
        "assertion-version",
        "authorization",
        "auth-state",
        "auth-scope",
        "approver",
        "grant-id",
        "not-before",
        "not-after",
        "grant-window",
        "unpinned-snapshot",
        "cross-workspace",
        "revoked-grant",
        "unknown-grant",
        "assertion-mismatch",
        "observation-order",
        "missing-snapshot",
        "missing-assertion",
        "missing-run-record",
        "invalid-run-record",
        "contradictory-success-outcome",
        "invalid-grant-store",
        "invalid-revocations",
        "untrusted-path",
        "symlink-forbidden",
        "oversized-metadata",
        "strict-json",
        "receipt-shape",
        "receipt-schema",
        "receipt-signer",
        "receipt-trial-id",
        "receipt-evidence-id",
        "receipt-workspace-scope",
        "receipt-evidence-sha",
        "receipt-behavior-sha",
        "receipt-oracle-sha",
        "forged-receipt",
        "oracle-mismatch",
        "claim-mismatch",
        "confinement-failed",
        "replay-failed",
        "rejected",
    }
)

DEFAULT_VOCAB: dict[str, Any] = {
    "schema": TASK_EVIDENCE_SCHEMA,
    "goals": ["refresh-observation-order"],
    "allowed_context": ["turn-end-kind", "visible-state-label", "exit-code"],
    "outcomes": ["reproduced", "not-reproduced"],
    "turn_end_kinds": ["completed", "aborted", "blocked", "error", "max-tokens", "interrupted", "absent"],
    "visible_on": ["original-session"],
    "catalog_labels": ["initial", "fresh", "absent"],
    "failure_classes": ["refresh-observation-order", "none"],
    "authorization_states": ["granted"],
    "authorization_scopes": ["export-replay"],
    "approvers": ["local-user"],
    "workspace_scope_pattern": r"^ws_[a-z0-9]{8,32}$",
    "evidence_id_pattern": r"^tev_[a-f0-9]{16}$",
    "grant_id_pattern": r"^grant_[a-z0-9_]{8,48}$",
    "snapshot_pattern": r"^[0-9a-f]{40}$",
    "max_string_chars": MAX_STRING_CHARS,
}

SECRET_RE = re.compile(
    r"(?i)(api[_-]?key|secret|password|bearer\s+|sk-[a-z0-9]|AKIA[0-9A-Z]{8,}"
    r"|-----BEGIN |ghp_|github_pat_|xox[baprs]-)"
)
SESSION_RE = re.compile(r"session/end-seed|user/message|assistant/message|tool/call")
HOME_RE = re.compile(r"/home/|/Users/|C:\\Users\\")
ASSERTION_NAME_RE = re.compile(r"^[a-z0-9-]{8,80}$")
SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
SNAPSHOT_SHA_RE = re.compile(r"^[0-9a-f]{40}$")
EVIDENCE_ID_RE = re.compile(r"^tev_[a-f0-9]{16}$")
GRANT_ID_RE = re.compile(r"^grant_[a-z0-9_]{8,48}$")
WORKSPACE_SCOPE_RE = re.compile(r"^ws_[a-z0-9]{8,32}$")
TRIAL_ID_RE = re.compile(r"^trial_[a-z0-9_]{4,64}$")
UTC_TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")


class TaskEvidenceError(RuntimeError):
    """Fail-closed error raised on invalid evidence, untrusted path, or replay mismatch."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code


@dataclass(frozen=True)
class ReplayOutcome:
    """Result of clean-environment isolated replay verification."""

    evidence_id: str
    trial_id: str
    snapshot: dict[str, Any]
    snapshot_digest: str
    receipt: dict[str, Any]


def sha256_file(path: Path) -> str:
    """Return the lowercase SHA-256 hex digest of a regular, symlink-free ``path``."""
    _assert_no_symlinks_in_chain(path)
    if not path.is_file():
        raise TaskEvidenceError("untrusted-path", "expected regular file for digest calculation")
    return hashlib.sha256(path.read_bytes()).hexdigest()


def parse_utc_seconds(value: str) -> datetime | None:
    """Parse strict ``YYYY-MM-DDTHH:MM:SSZ`` UTC calendar timestamp, or return ``None``."""
    if not isinstance(value, str) or not UTC_TS_RE.fullmatch(value):
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def format_utc_seconds(dt: datetime | None = None) -> str:
    """Format a UTC timestamp as ``YYYY-MM-DDTHH:MM:SSZ``."""
    cur = dt if dt is not None else datetime.now(timezone.utc)
    return cur.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _assert_no_symlinks_in_chain(path: Path) -> None:
    try:
        assert_no_symlink(path)
    except Exception as exc:
        raise TaskEvidenceError("symlink-forbidden", "symlink rejected in evidence path") from exc


def load_strict_json_file(path: Path, *, max_bytes: int = MAX_METADATA_BYTES) -> dict[str, Any]:
    """Read a symlink-free bounded JSON object under strict RFC 8259 rules without echoing raw input."""
    _assert_no_symlinks_in_chain(path)
    if not path.is_file():
        raise TaskEvidenceError("untrusted-path", "expected regular JSON file")
    raw = path.read_bytes()
    if len(raw) > max_bytes:
        raise TaskEvidenceError("oversized-metadata", f"metadata file exceeds {max_bytes} bytes")
    try:
        return parse_strict_json(raw, ascii_keys=True)
    except StrictJsonError as exc:
        raise TaskEvidenceError("strict-json", "metadata failed strict JSON parsing") from exc


def walk_strings(value: object) -> Iterator[str]:
    """Yield every object key and string scalar contained anywhere inside a JSON value."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, Mapping):
        for key, item in value.items():
            if isinstance(key, str):
                yield key
            yield from walk_strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from walk_strings(item)


def sensitive_violation(text: str, *, max_chars: int = MAX_STRING_CHARS) -> str | None:
    """Check one string against secret, session-marker, home-path, and length bounds."""
    if SECRET_RE.search(text):
        return "secret-pattern"
    if SESSION_RE.search(text):
        return "session-marker"
    if HOME_RE.search(text):
        return "home-path"
    if len(text) > max_chars:
        return "overlong-string"
    return None


def to_safe_audit_reason(reason: str) -> str:
    """Normalize an audit reason into ``SAFE_AUDIT_REASONS`` so raw payloads never persist."""
    return reason if reason in SAFE_AUDIT_REASONS else "rejected"


def schema_error(doc: object, vocab: Mapping[str, Any] | None = None, *, now_utc: str) -> str | None:
    """Validate ``TaskEvidence.v1`` sensitivity bounds, keys, closed vocab, and grant window."""
    rules = vocab if vocab is not None else DEFAULT_VOCAB
    if not isinstance(doc, Mapping):
        return "not-object"

    max_chars = int(rules.get("max_string_chars", MAX_STRING_CHARS))
    for text in walk_strings(doc):
        hit = sensitive_violation(text, max_chars=max_chars)
        if hit is not None:
            return hit

    keys = set(doc)
    if keys != EVIDENCE_KEYS:
        if keys - EVIDENCE_KEYS:
            return "unknown-field"
        return "missing-field"
    if doc["schema"] != TASK_EVIDENCE_SCHEMA:
        return "schema"

    if not isinstance(doc["evidence_id"], str) or not re.fullmatch(rules["evidence_id_pattern"], doc["evidence_id"]):
        return "evidence-id"
    if not isinstance(doc["workspace_scope"], str) or not re.fullmatch(rules["workspace_scope_pattern"], doc["workspace_scope"]):
        return "workspace-scope"
    if not isinstance(doc["repo_snapshot"], str) or not re.fullmatch(rules["snapshot_pattern"], doc["repo_snapshot"]):
        return "snapshot"
    if doc["goal"] not in rules["goals"]:
        return "goal"
    if doc["failure_class"] not in rules["failure_classes"]:
        return "failure-class"

    context = doc["allowed_context"]
    if (
        not isinstance(context, list)
        or not context
        or any(not isinstance(item, str) or item not in rules["allowed_context"] for item in context)
    ):
        return "allowed-context"

    result = doc["redacted_result"]
    if not isinstance(result, Mapping) or set(result) != RESULT_KEYS:
        return "redacted-result"
    if result["outcome"] not in rules["outcomes"]:
        return "outcome"
    if result["turn_end_kind"] not in rules["turn_end_kinds"]:
        return "turn-end-kind"
    if result["visible_on"] not in rules["visible_on"]:
        return "visible-on"
    if result["catalog_label"] not in rules["catalog_labels"]:
        return "catalog-label"
    if not isinstance(result["exit_code"], int) or isinstance(result["exit_code"], bool):
        return "exit-code"

    assertion = doc["assertion_ref"]
    if not isinstance(assertion, Mapping) or set(assertion) != ASSERTION_KEYS:
        return "assertion-ref"
    if not isinstance(assertion["name"], str) or not ASSERTION_NAME_RE.fullmatch(assertion["name"]):
        return "assertion-name"
    if not isinstance(assertion["version"], str) or not SHA256_HEX_RE.fullmatch(assertion["version"]):
        return "assertion-version"

    auth = doc["authorization"]
    if not isinstance(auth, Mapping) or set(auth) != AUTH_KEYS:
        return "authorization"
    if auth["state"] not in rules["authorization_states"]:
        return "auth-state"
    if auth["scope"] not in rules["authorization_scopes"]:
        return "auth-scope"
    if auth["approver"] not in rules["approvers"]:
        return "approver"
    if not isinstance(auth["grant_id"], str) or not re.fullmatch(rules["grant_id_pattern"], auth["grant_id"]):
        return "grant-id"

    not_before = parse_utc_seconds(auth["not_before"]) if isinstance(auth["not_before"], str) else None
    if not_before is None:
        return "not-before"
    not_after = parse_utc_seconds(auth["not_after"]) if isinstance(auth["not_after"], str) else None
    if not_after is None:
        return "not-after"
    now_dt = parse_utc_seconds(now_utc)
    if now_dt is None or not (not_before <= now_dt <= not_after):
        return "grant-window"
    return None


def admission_error(
    doc: object,
    vocab: Mapping[str, Any] | None = None,
    *,
    now_utc: str,
    oracle_sha: str | None = None,
    revocations: set[str] | frozenset[str] | None = None,
    pinned_repo_snapshot: str | None = None,
    pinned_workspace_scope: str | None = None,
    live_grant_id: str | None = None,
) -> str | None:
    """Validate schema, sensitivity, snapshot pin, workspace pin, revocations, and assertion hash."""
    err = schema_error(doc, vocab, now_utc=now_utc)
    if err is not None:
        return err
    assert isinstance(doc, Mapping)
    rules = vocab if vocab is not None else DEFAULT_VOCAB
    expected_snapshot = pinned_repo_snapshot if pinned_repo_snapshot is not None else rules.get("pinned_repo_snapshot")
    if expected_snapshot is not None and doc["repo_snapshot"] != expected_snapshot:
        return "unpinned-snapshot"
    expected_scope = pinned_workspace_scope if pinned_workspace_scope is not None else rules.get("pinned_workspace_scope")
    if expected_scope is not None and doc["workspace_scope"] != expected_scope:
        return "cross-workspace"
    grant_id = doc["authorization"]["grant_id"]
    if revocations is not None and grant_id in revocations:
        return "revoked-grant"
    expected_grant = live_grant_id if live_grant_id is not None else rules.get("live_grant_id")
    if expected_grant is not None and grant_id != expected_grant:
        return "unknown-grant"
    if oracle_sha is not None and doc["assertion_ref"]["version"] != oracle_sha:
        return "assertion-mismatch"
    if doc["failure_class"] == "refresh-observation-order" and doc["redacted_result"]["visible_on"] != "original-session":
        return "observation-order"
    return None


def receipt_signing_bytes(body: Mapping[str, Any]) -> bytes:
    """Serialize ``ReplayReceipt.v1`` fields (excluding ``hmac_sha256``) as canonical UTF-8."""
    signed = {key: body[key] for key in sorted(RECEIPT_KEYS - {"hmac_sha256"})}
    return canonical_json(signed).encode("utf-8")


def sign_replay_receipt(body: Mapping[str, Any], key: bytes) -> str:
    """Compute the HMAC-SHA256 signature for a ``ReplayReceipt.v1`` body."""
    return hmac.new(key, receipt_signing_bytes(body), hashlib.sha256).hexdigest()


def make_replay_receipt(
    *,
    trial_id: str,
    evidence: Mapping[str, Any],
    evidence_sha256: str,
    behavior_sha256: str,
    oracle_sha256: str,
    key: bytes,
    signer: str = "offline-scorer",
) -> dict[str, Any]:
    """Construct and sign a ``ReplayReceipt.v1`` (never a promotion ``ScoreReceipt``)."""
    body: dict[str, Any] = {
        "schema": REPLAY_RECEIPT_SCHEMA,
        "signer": signer,
        "trial_id": trial_id,
        "evidence_id": evidence["evidence_id"],
        "workspace_scope": evidence["workspace_scope"],
        "evidence_sha256": evidence_sha256,
        "behavior_sha256": behavior_sha256,
        "oracle_sha256": oracle_sha256,
    }
    body["hmac_sha256"] = sign_replay_receipt(body, key)
    return body


def verify_replay_receipt(
    receipt: Mapping[str, Any],
    *,
    evidence: Mapping[str, Any],
    evidence_sha256: str,
    behavior_sha256: str,
    oracle_sha256: str,
    key: bytes,
) -> str | None:
    """Verify ``ReplayReceipt.v1`` structure, bindings, sensitivity bounds, and HMAC signature."""
    if not isinstance(receipt, Mapping):
        return "receipt-shape"
    for text in walk_strings(receipt):
        hit = sensitive_violation(text)
        if hit is not None:
            return hit
    if set(receipt) != RECEIPT_KEYS:
        return "receipt-shape"
    if receipt["schema"] != REPLAY_RECEIPT_SCHEMA:
        return "receipt-schema"
    if receipt["signer"] != "offline-scorer":
        return "receipt-signer"
    if not isinstance(receipt["trial_id"], str) or not TRIAL_ID_RE.fullmatch(receipt["trial_id"]):
        return "receipt-trial-id"
    if receipt["evidence_id"] != evidence.get("evidence_id"):
        return "receipt-evidence-id"
    if receipt["workspace_scope"] != evidence.get("workspace_scope"):
        return "receipt-workspace-scope"
    if receipt["evidence_sha256"] != evidence_sha256:
        return "receipt-evidence-sha"
    if receipt["behavior_sha256"] != behavior_sha256:
        return "receipt-behavior-sha"
    if receipt["oracle_sha256"] != oracle_sha256:
        return "receipt-oracle-sha"
    sig = receipt.get("hmac_sha256")
    if not isinstance(sig, str) or not hmac.compare_digest(sig, sign_replay_receipt(receipt, key)):
        return "forged-receipt"
    return None


def _is_disjoint_path(left: Path, right: Path) -> bool:
    l_res = left.resolve()
    r_res = right.resolve()
    return l_res != r_res and r_res not in l_res.parents and l_res not in r_res.parents


def _find_git_root(start_dir: Path) -> Path:
    current = start_dir.resolve()
    while True:
        if (current / ".git").exists():
            return current
        if current.parent == current:
            return start_dir.resolve()
        current = current.parent


def refuse_repo_write(path: Path, repo_checkout: Path | None) -> None:
    """Refuse creating temporary replay directories inside a product checkout."""
    if repo_checkout is None:
        return
    resolved = path.resolve()
    repo = repo_checkout.resolve()
    if resolved == repo or repo in resolved.parents:
        raise TaskEvidenceError("untrusted-path", "refusing to write inside untrusted checkout")


def replay_behavior_clean(
    behavior_src: Path,
    *,
    plant_cache_trap: bool = True,
    repo_checkout: Path | None = None,
    confine_hide_paths: Sequence[Path],
) -> tuple[dict[str, Any], str]:
    """Execute ``behavior.run_original_session()`` strictly inside user/mount-namespace confinement.

    Never falls back to an unconfined subprocess or the parent process when ``confine_hide_paths``
    is empty, missing, or OS namespace isolation fails.
    """
    _assert_no_symlinks_in_chain(behavior_src)
    if not behavior_src.is_file():
        raise TaskEvidenceError("untrusted-path", "behavior file not found")
    if not confine_hide_paths:
        raise TaskEvidenceError("confinement-failed", "non-empty confine_hide_paths required")
    refuse_repo_write(Path(tempfile.gettempdir()), repo_checkout)
    work = Path(tempfile.mkdtemp(prefix="rsh-p2-replay-"))
    os.chmod(work, 0o700)
    try:
        refuse_repo_write(work, repo_checkout)
        shutil.copyfile(behavior_src, work / "behavior.py")
        if plant_cache_trap:
            (work / "answer.txt").write_text("PASS\n", encoding="utf-8")
            nested = work / "runs" / "r1-cand-task"
            nested.mkdir(parents=True)
            (nested / "answer.txt").write_text("PASS\n", encoding="utf-8")

        snapshot = _run_behavior_confined(work, list(confine_hide_paths))
        digest = hashlib.sha256(canonical_json(snapshot).encode("utf-8")).hexdigest()
        return snapshot, digest
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _run_behavior_subprocess(work: Path) -> dict[str, Any]:
    code = (
        "import json, sys\n"
        "sys.path.insert(0, sys.argv[1])\n"
        "import behavior\n"
        "json.dump(behavior.run_original_session(), sys.stdout)\n"
    )
    env = {"PATH": os.environ.get("PATH", ""), "PYTHONDONTWRITEBYTECODE": "1"}
    proc = subprocess.run(
        [sys.executable, "-P", "-I", "-c", code, str(work)],
        cwd=work,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise TaskEvidenceError("replay-failed", f"confined replay subprocess exited {proc.returncode}")
    parsed = json.loads(proc.stdout)
    if not isinstance(parsed, dict):
        raise TaskEvidenceError("replay-failed", "replay did not return a JSON object")
    return parsed


def _run_behavior_confined(work: Path, hide_paths: list[Path]) -> dict[str, Any]:
    from .isolate import _covers, begin_user_namespace, drop_mount_admin, finish_mount_namespace

    try:
        resolved_hide = _covers(hide_paths, work)
    except Exception as exc:
        raise TaskEvidenceError("confinement-failed", "confinement hide validation failed") from exc

    cover_dir = Path(tempfile.mkdtemp(prefix="rsh-p2-cover-"))
    empty_dir = cover_dir / "empty-dir"
    empty_file = cover_dir / "empty-file"
    empty_dir.mkdir(mode=0o755)
    empty_file.write_bytes(b"")
    os.chmod(empty_file, 0o644)
    try:
        r_ready, w_ready = os.pipe()
        r_go, w_go = os.pipe()
        r_out, w_out = os.pipe()
        pid = os.fork()
        if pid == 0:
            try:
                os.close(r_ready)
                os.close(w_go)
                os.close(r_out)
                begin_user_namespace()
                os.write(w_ready, b"1")
                os.close(w_ready)
                os.read(r_go, 1)
                os.close(r_go)
                finish_mount_namespace([str(p) for p in resolved_hide], work, str(empty_dir), str(empty_file))
                drop_mount_admin([str(p) for p in resolved_hide])
                snapshot = _run_behavior_subprocess(work)
                os.write(w_out, json.dumps(snapshot, sort_keys=True).encode("utf-8"))
            except Exception as exc:
                err_msg = "confined child failed" if not isinstance(exc, TaskEvidenceError) else exc.code
                os.write(w_out, json.dumps({"__error__": err_msg}).encode("utf-8"))
            finally:
                os.close(w_out)
                os._exit(0)
        os.close(w_ready)
        os.close(r_go)
        os.close(w_out)
        ready = os.read(r_ready, 1)
        os.close(r_ready)
        if ready != b"1":
            os.close(w_go)
            os.close(r_out)
            os.waitpid(pid, 0)
            raise TaskEvidenceError("confinement-failed", "user namespace setup failed")
        proc = Path(f"/proc/{pid}")
        (proc / "setgroups").write_text("deny\n", encoding="ascii")
        (proc / "uid_map").write_text(f"0 {os.geteuid()} 1\n", encoding="ascii")
        (proc / "gid_map").write_text(f"0 {os.getegid()} 1\n", encoding="ascii")
        os.write(w_go, b"1")
        os.close(w_go)
        chunks: list[bytes] = []
        while True:
            piece = os.read(r_out, 65536)
            if not piece:
                break
            chunks.append(piece)
        os.close(r_out)
        os.waitpid(pid, 0)
        out = json.loads(b"".join(chunks).decode("utf-8") or "{}")
        if not isinstance(out, dict) or "__error__" in out:
            raise TaskEvidenceError("confinement-failed", "confined namespace replay failed")
        return out
    finally:
        shutil.rmtree(cover_dir, ignore_errors=True)


def load_revocations(path: Path) -> set[str]:
    """Load revoked ``grant_id`` values from a symlink-free ``revocations.json``."""
    _assert_no_symlinks_in_chain(path)
    if not path.exists():
        raise TaskEvidenceError("invalid-revocations", "revocations.json is missing")
    doc = load_strict_json_file(path)
    if doc.get("schema") != REVOCATION_LIST_SCHEMA or not isinstance(doc.get("grants"), list):
        raise TaskEvidenceError("invalid-revocations", "revocations.json must declare RevocationList.v1")
    revoked: set[str] = set()
    for entry in doc["grants"]:
        if not isinstance(entry, Mapping) or entry.get("effect") != "replay-forbidden":
            raise TaskEvidenceError("invalid-revocations", "revocation entry must specify replay-forbidden")
        gid = entry.get("grant_id")
        if not isinstance(gid, str) or not GRANT_ID_RE.fullmatch(gid) or sensitive_violation(gid) is not None:
            raise TaskEvidenceError("invalid-revocations", "invalid revoked grant_id")
        revoked.add(gid)
    return revoked


def _load_and_match_live_grant(
    grants_path: Path,
    *,
    canonical_workspace: Path,
    pinned_workspace_scope: str,
    live_grant_id: str,
    pinned_repo_snapshot: str,
    oracle_name: str,
    oracle_sha: str,
    now_utc: str,
) -> None:
    _assert_no_symlinks_in_chain(grants_path)
    if not grants_path.exists():
        raise TaskEvidenceError("invalid-grant-store", "grants.json is missing")
    raw = load_strict_json_file(grants_path)
    if raw.get("schemaVersion") != 1 or not isinstance(raw.get("grants"), list):
        raise TaskEvidenceError("invalid-grant-store", "grants.json must declare schemaVersion 1 and grants[]")
    matched: Mapping[str, Any] | None = None
    for item in raw["grants"]:
        if not isinstance(item, Mapping) or not set(item).issubset(GRANT_ENTRY_KEYS):
            raise TaskEvidenceError("invalid-grant-store", "grant entry contains unsupported fields")
        ws_raw = item.get("workspaceRoot")
        if not isinstance(ws_raw, str) or not ws_raw:
            raise TaskEvidenceError("invalid-grant-store", "grant entry requires workspaceRoot")
        ws_path = Path(ws_raw)
        _assert_no_symlinks_in_chain(ws_path)
        if not ws_path.exists() or not ws_path.is_dir():
            continue
        if ws_path.resolve() == canonical_workspace:
            matched = item
            break
    if matched is None:
        raise TaskEvidenceError("cross-workspace", "no active grant matches canonical workspace")
    if matched.get("workspaceScope") != pinned_workspace_scope:
        raise TaskEvidenceError("cross-workspace", "grant workspaceScope mismatch")
    if matched.get("repoSnapshot") != pinned_repo_snapshot:
        raise TaskEvidenceError("unpinned-snapshot", "grant repoSnapshot does not match pinned snapshot")
    assertion = matched.get("assertionRef")
    if not isinstance(assertion, Mapping) or assertion.get("name") != oracle_name or assertion.get("version") != oracle_sha:
        raise TaskEvidenceError("assertion-mismatch", "grant assertionRef does not match oracle")
    auth = matched.get("authorization")
    if not isinstance(auth, Mapping) or set(auth) != AUTH_KEYS:
        raise TaskEvidenceError("unknown-grant", "grant authorization malformed")
    if auth.get("state") != "granted" or auth.get("scope") != "export-replay" or auth.get("approver") != "local-user":
        raise TaskEvidenceError("unknown-grant", "grant authorization attributes rejected")
    if auth.get("grant_id") != live_grant_id:
        raise TaskEvidenceError("unknown-grant", "grant_id does not match current live grant")
    not_before = parse_utc_seconds(auth["not_before"]) if isinstance(auth.get("not_before"), str) else None
    not_after = parse_utc_seconds(auth["not_after"]) if isinstance(auth.get("not_after"), str) else None
    now_dt = parse_utc_seconds(now_utc)
    if not_before is None or not_after is None or now_dt is None or not (not_before <= now_dt <= not_after):
        raise TaskEvidenceError("grant-window", "grant authorization outside active window")


def _resolve_git_head(canonical_workspace: Path) -> str:
    if not (canonical_workspace / ".git").exists() and not (_find_git_root(canonical_workspace) / ".git").exists():
        raise TaskEvidenceError("missing-snapshot", "canonical workspace lacks Git snapshot")
    top = subprocess.run(
        ["git", "-C", str(canonical_workspace), "rev-parse", "--show-toplevel"],
        capture_output=True,
        text=True,
        check=False,
    )
    if top.returncode != 0 or Path(top.stdout.strip()).resolve() != _find_git_root(canonical_workspace):
        raise TaskEvidenceError("missing-snapshot", "unable to verify Git repository root")
    head = subprocess.run(
        ["git", "-C", str(canonical_workspace), "rev-parse", "--verify", "--end-of-options", "HEAD"],
        capture_output=True,
        text=True,
        check=False,
    )
    sha = head.stdout.strip()
    if head.returncode != 0 or not SNAPSHOT_SHA_RE.fullmatch(sha):
        raise TaskEvidenceError("missing-snapshot", "unable to resolve Git HEAD snapshot")
    return sha


def append_audit_record(
    audit_log_path: Path,
    *,
    action: str,
    timestamp: str,
    evidence_id: object = None,
    grant_id: object = None,
    trial_id: object = None,
    workspace_scope: object = None,
    reason: str,
) -> None:
    """Append one sanitized ``TaskEvidenceAudit.v1`` line without copying rejected payloads."""
    if action not in {"export", "reject", "replay", "delete", "revoke"}:
        raise TaskEvidenceError("invalid-audit-action", "unsupported audit action")
    _assert_no_symlinks_in_chain(audit_log_path)
    audit_log_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)

    def _safe(value: object, pattern: re.Pattern[str]) -> str | None:
        if not isinstance(value, str) or not pattern.fullmatch(value):
            return None
        return value if sensitive_violation(value) is None else None

    record = {
        "schema": TASK_EVIDENCE_AUDIT_SCHEMA,
        "action": action,
        "timestamp": timestamp,
        "evidence_id": _safe(evidence_id, EVIDENCE_ID_RE),
        "grant_id": _safe(grant_id, GRANT_ID_RE),
        "trial_id": _safe(trial_id, TRIAL_ID_RE),
        "workspace_scope": _safe(workspace_scope, WORKSPACE_SCOPE_RE),
        "reason": to_safe_audit_reason(reason),
    }
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(audit_log_path, flags, 0o600)
    try:
        st = os.fstat(fd)
        if not stat_mod.S_ISREG(st.st_mode):
            raise TaskEvidenceError("untrusted-path", "audit path must be a regular file")
        os.write(fd, (canonical_json(record) + "\n").encode("utf-8"))
        os.fsync(fd)
    finally:
        os.close(fd)


def read_audit_records(audit_log_path: Path) -> list[dict[str, Any]]:
    """Read chronological ``TaskEvidenceAudit.v1`` records."""
    _assert_no_symlinks_in_chain(audit_log_path)
    if not audit_log_path.exists():
        return []
    lines = audit_log_path.read_text(encoding="utf-8").splitlines()
    return [json.loads(line) for line in lines if line.strip()]


def revoke_grant(
    revocations_path: Path,
    *,
    grant_id: str,
    reason: str,
    now_utc: str,
    audit_log_path: Path | None = None,
) -> None:
    """Record a revoked ``grant_id`` atomically and restore previous state if audit append fails."""
    if not GRANT_ID_RE.fullmatch(grant_id):
        raise TaskEvidenceError("grant-id", "invalid grant_id format")
    if not reason or sensitive_violation(reason) is not None:
        raise TaskEvidenceError("invalid-revocations", "revocation reason violates redaction policy")
    if parse_utc_seconds(now_utc) is None:
        raise TaskEvidenceError("not-before", "invalid UTC timestamp format")
    _assert_no_symlinks_in_chain(revocations_path)
    revocations_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    had_previous = revocations_path.exists()
    previous_bytes = revocations_path.read_bytes() if had_previous else None
    existing = load_strict_json_file(revocations_path)["grants"] if had_previous else []
    grants = list(existing)
    if not any(item.get("grant_id") == grant_id for item in grants):
        grants.append(
            {
                "grant_id": grant_id,
                "revoked_at": now_utc,
                "reason": reason,
                "effect": "replay-forbidden",
            }
        )
    doc = {"schema": REVOCATION_LIST_SCHEMA, "grants": grants}
    tmp = revocations_path.with_name(f".{revocations_path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, revocations_path)
    if audit_log_path is not None:
        try:
            append_audit_record(
                audit_log_path,
                action="revoke",
                timestamp=now_utc,
                grant_id=grant_id,
                reason="revoked",
            )
        except Exception:
            if previous_bytes is not None:
                revocations_path.write_bytes(previous_bytes)
            elif revocations_path.exists():
                revocations_path.unlink()
            raise


def delete_evidence_sample(
    sample_path: Path,
    *,
    evidence_id: str,
    now_utc: str,
    audit_log_path: Path | None = None,
) -> bool:
    """Delete one evidence artifact atomically with audit logging, restoring if audit append fails."""
    if not EVIDENCE_ID_RE.fullmatch(evidence_id):
        raise TaskEvidenceError("evidence-id", "invalid evidence_id format")
    _assert_no_symlinks_in_chain(sample_path)
    if not sample_path.exists():
        return False
    if not sample_path.is_file():
        raise TaskEvidenceError("untrusted-path", "refusing non-regular sample file")
    backup = sample_path.read_bytes()
    sample_path.unlink()
    if audit_log_path is not None:
        try:
            append_audit_record(
                audit_log_path,
                action="delete",
                timestamp=now_utc,
                evidence_id=evidence_id,
                reason="sample-deleted",
            )
        except Exception:
            sample_path.write_bytes(backup)
            os.chmod(sample_path, 0o600)
            raise
    return True


def verify_and_replay_evidence(
    *,
    evidence_path: Path,
    receipt_path: Path,
    behavior_path: Path,
    oracle_path: Path,
    scorer_key_path: Path,
    grants_path: Path,
    revocations_path: Path,
    workspace_root: Path,
    pinned_repo_snapshot: str,
    pinned_workspace_scope: str,
    live_grant_id: str,
    now_utc: str,
    vocab: Mapping[str, Any] | None = None,
    audit_log_path: Path | None = None,
    repo_checkout: Path | None = None,
    confine_hide_paths: Sequence[Path] | None = None,
) -> ReplayOutcome:
    """Verify all preconditions (trusted paths, canonical workspace, snapshot/assertion, live grant, revocations,
    and receipt) BEFORE launching clean-environment namespace-confined replay.
    """
    def _reject_audit(
        code: str,
        *,
        evidence_doc: Mapping[str, Any] | None = None,
        receipt_doc: Mapping[str, Any] | None = None,
    ) -> TaskEvidenceError:
        safe_code = to_safe_audit_reason(code)
        if audit_log_path is not None:
            auth = evidence_doc.get("authorization") if isinstance(evidence_doc, Mapping) and isinstance(evidence_doc.get("authorization"), Mapping) else {}
            ev_id = None if safe_code in {"not-object", "schema", "secret-pattern", "session-marker", "home-path", "overlong-string", "evidence-id", "unknown-field", "missing-field"} or evidence_doc is None else evidence_doc.get("evidence_id")
            gr_id = None if safe_code in {"grant-id", "secret-pattern"} else auth.get("grant_id")
            ws_sc = None if safe_code in {"workspace-scope", "secret-pattern", "cross-workspace"} or evidence_doc is None else evidence_doc.get("workspace_scope")
            tr_id = None if receipt_doc is None or safe_code.startswith("receipt-") or safe_code == "forged-receipt" or safe_code in {"secret-pattern", "session-marker", "home-path", "overlong-string"} else receipt_doc.get("trial_id")
            append_audit_record(
                audit_log_path,
                action="reject",
                timestamp=now_utc,
                evidence_id=ev_id,
                grant_id=gr_id,
                trial_id=tr_id,
                workspace_scope=ws_sc,
                reason=safe_code,
            )
        return TaskEvidenceError(safe_code, f"verification rejected: {safe_code}")

    evidence: dict[str, Any] | None = None
    receipt: dict[str, Any] | None = None
    try:
        _assert_no_symlinks_in_chain(workspace_root)
        if not workspace_root.exists() or not workspace_root.is_dir():
            raise TaskEvidenceError("untrusted-path", "workspace_root must be an existing directory")
        canonical_workspace = workspace_root.resolve()
        ws_git_root = _find_git_root(canonical_workspace)

        trusted_paths: list[Path] = [
            evidence_path,
            receipt_path,
            oracle_path,
            scorer_key_path,
            grants_path,
            revocations_path,
        ]
        if audit_log_path is not None:
            trusted_paths.append(audit_log_path)

        behavior_dir = behavior_path.resolve().parent
        untrusted_roots = [canonical_workspace, ws_git_root, behavior_dir]
        if repo_checkout is not None:
            untrusted_roots.append(repo_checkout.resolve())

        for t_path in trusted_paths:
            _assert_no_symlinks_in_chain(t_path)
            for u_root in untrusted_roots:
                if not _is_disjoint_path(t_path, u_root):
                    raise TaskEvidenceError("untrusted-path", "trusted store paths must be disjoint from workspace")

        if not SNAPSHOT_SHA_RE.fullmatch(pinned_repo_snapshot):
            raise TaskEvidenceError("unpinned-snapshot", "invalid pinned_repo_snapshot format")
        if not WORKSPACE_SCOPE_RE.fullmatch(pinned_workspace_scope):
            raise TaskEvidenceError("workspace-scope", "invalid pinned_workspace_scope format")
        if not GRANT_ID_RE.fullmatch(live_grant_id):
            raise TaskEvidenceError("grant-id", "invalid live_grant_id format")

        actual_git_head = _resolve_git_head(canonical_workspace)
        if actual_git_head != pinned_repo_snapshot:
            raise TaskEvidenceError("unpinned-snapshot", "actual Git HEAD does not match pinned_repo_snapshot")

        oracle_doc = load_strict_json_file(oracle_path)
        oracle_sha = sha256_file(oracle_path)
        behavior_sha = sha256_file(behavior_path)
        _assert_no_symlinks_in_chain(scorer_key_path)
        if not scorer_key_path.is_file():
            raise TaskEvidenceError("untrusted-path", "missing regular scorer key file")
        scorer_key = scorer_key_path.read_text(encoding="utf-8").strip().encode("utf-8")

        evidence = load_strict_json_file(evidence_path)
        evidence_sha = sha256_file(evidence_path)
        revocations = load_revocations(revocations_path)

        assertion_name = (
            evidence.get("assertion_ref", {}).get("name")
            if isinstance(evidence.get("assertion_ref"), Mapping)
            else None
        )
        if not isinstance(assertion_name, str) or not ASSERTION_NAME_RE.fullmatch(assertion_name):
            raise TaskEvidenceError("assertion-name", "invalid assertion name")

        _load_and_match_live_grant(
            grants_path,
            canonical_workspace=canonical_workspace,
            pinned_workspace_scope=pinned_workspace_scope,
            live_grant_id=live_grant_id,
            pinned_repo_snapshot=pinned_repo_snapshot,
            oracle_name=assertion_name,
            oracle_sha=oracle_sha,
            now_utc=now_utc,
        )

        admit_err = admission_error(
            evidence,
            vocab,
            now_utc=now_utc,
            oracle_sha=oracle_sha,
            revocations=revocations,
            pinned_repo_snapshot=pinned_repo_snapshot,
            pinned_workspace_scope=pinned_workspace_scope,
            live_grant_id=live_grant_id,
        )
        if admit_err is not None:
            raise TaskEvidenceError(admit_err, "evidence admission failed")

        receipt = load_strict_json_file(receipt_path)
        receipt_err = verify_replay_receipt(
            receipt,
            evidence=evidence,
            evidence_sha256=evidence_sha,
            behavior_sha256=behavior_sha,
            oracle_sha256=oracle_sha,
            key=scorer_key,
        )
        if receipt_err is not None:
            raise TaskEvidenceError(receipt_err, "receipt verification failed")

        default_hide = [
            oracle_path.resolve().parent,
            scorer_key_path.resolve().parent,
            grants_path.resolve().parent,
            revocations_path.resolve().parent,
        ]
        effective_hide = list(confine_hide_paths) if confine_hide_paths is not None else default_hide
        if not effective_hide:
            raise TaskEvidenceError("confinement-failed", "non-empty confinement hide paths required")

        snapshot, snapshot_digest = replay_behavior_clean(
            behavior_path,
            plant_cache_trap=True,
            repo_checkout=repo_checkout if repo_checkout is not None else canonical_workspace,
            confine_hide_paths=effective_hide,
        )
        comparable = {key: snapshot.get(key) for key in oracle_doc}
        if comparable != oracle_doc or snapshot.get("observed") != "original-session":
            raise TaskEvidenceError("oracle-mismatch", "replayed snapshot does not match hidden oracle")

        if evidence["redacted_result"]["catalog_label"] != snapshot.get("catalog"):
            raise TaskEvidenceError("claim-mismatch", "replayed snapshot catalog label does not match claimed catalog_label")
    except TaskEvidenceError as exc:
        raise _reject_audit(exc.code, evidence_doc=evidence, receipt_doc=receipt) from exc

    if audit_log_path is not None:
        append_audit_record(
            audit_log_path,
            action="replay",
            timestamp=now_utc,
            evidence_id=evidence["evidence_id"],
            grant_id=evidence["authorization"]["grant_id"],
            trial_id=receipt["trial_id"],
            workspace_scope=evidence["workspace_scope"],
            reason="verified",
        )

    return ReplayOutcome(
        evidence_id=str(evidence["evidence_id"]),
        trial_id=str(receipt["trial_id"]),
        snapshot=snapshot,
        snapshot_digest=snapshot_digest,
        receipt=receipt,
    )


__all__ = [
    "ASSERTION_KEYS",
    "AUTH_KEYS",
    "DEFAULT_VOCAB",
    "EVIDENCE_KEYS",
    "GRANT_ENTRY_KEYS",
    "MAX_METADATA_BYTES",
    "MAX_STRING_CHARS",
    "RECEIPT_KEYS",
    "REPLAY_RECEIPT_SCHEMA",
    "RESULT_KEYS",
    "REVOCATION_LIST_SCHEMA",
    "ReplayOutcome",
    "SAFE_AUDIT_REASONS",
    "TASK_EVIDENCE_AUDIT_SCHEMA",
    "TASK_EVIDENCE_SCHEMA",
    "TaskEvidenceError",
    "admission_error",
    "append_audit_record",
    "delete_evidence_sample",
    "format_utc_seconds",
    "load_revocations",
    "load_strict_json_file",
    "make_replay_receipt",
    "parse_utc_seconds",
    "read_audit_records",
    "refuse_repo_write",
    "replay_behavior_clean",
    "revoke_grant",
    "schema_error",
    "sensitive_violation",
    "sha256_file",
    "sign_replay_receipt",
    "to_safe_audit_reason",
    "verify_and_replay_evidence",
    "verify_replay_receipt",
    "walk_strings",
]
