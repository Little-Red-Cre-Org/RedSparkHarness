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

"""Stage-3 RSH isolated trial execution, independent scoring, manual adoption, and rollback.

Responsibilities remain strictly separated:
- RSH (``dsh --profile native-headless`` / ``native-sdk``) runs inside an
  isolated workspace copy and reads only its trial export store.
- The execution manager sits outside the isolated workspace, collects the
  immutable Git patch, and signs ``ExecutionReceipt``.
- The independent scorer applies that patch to a brand-new clean copy and grades
  against hidden assertions kept outside candidate reachability, signing
  ``ScoreReceipt``. Returning ``None`` or encountering an error/timeout marks
  the trial as failed (``scoreable=False``), never ``0`` or passed.
- Per-batch single-use manual adoption verifies all receipts, scores, net gains,
  and a fresh operator ``AdoptionApproval`` before publishing to an independent
  test store via ``rsi.export_v1``. Production admission remains closed
  (``rsi.trials._trusted_executor_id`` stays ``None``).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

from .contracts import FORMAT_VERSION, canonical, sha256_canonical
from .export_v1 import (
    POLICY_FIELDS,
    RESTRICTED_TEST_APPROVER,
    RESTRICTED_TEST_SIGNER,
    ExportError,
    ExportTrust,
    _pretty,
    _publish_lock,
    _sync_directory,
    assert_independent_root,
    new_export_key,
    read_stable_ref,
    rollback_policy_export,
    verify_store,
    write_policy_export,
)
from .export_v1 import assert_no_symlink, load_public_key_file
from .isolate import ConfineError
from .rsh_adapter import (
    RSH_POLICY_FILE,
    RSH_POLICY_SURFACE,
    RshAdapterError,
    RshPolicyCandidate,
    RshTaskSpec,
    admit_rsh_evidence,
    parse_rsh_policy_tree,
    policy_tree_from_doc,
    validate_rsh_experience_doc,
    validate_rsh_policy_doc,
)
from .store import Store, StoreError, content_hash, content_sha256, open_store
from .rsh_trial_sandbox import observe_behavior, provider_port, run_candidate
from .task_evidence import ASSERTION_NAME_RE
from .trials import (
    IDENTITY_FIELDS,
    PURPOSES,
    SIDES,
    AdoptionError,
    Ledger,
    ParentMoved,
    TrialError,
    Trust,
    _approval_is_workspace_mark,
    _attempts_exceed_signed_retry,
    _canonical_file,
    _create_exclusive,
    _hex64,
    _read_json,
    _scorer_view,
    assert_cas_parent,
    assert_partition,
    assert_separated,
    diff_for,
    new_batch_id,
    require_score_credential,
    run_dir,
    runtime_label,
    verify_signature,
)

RSH_TOOLCHAIN = "rsh-p3"
RSH_EXECUTION_POLICY = "rsh-isolated-v3"
RSH_SCORER_VERSION = "rsh-hidden-oracle-2"
RSH_IDENTITY_FIELDS = IDENTITY_FIELDS + ("entry_profile",)
RSH_ADMISSIBLE_TOOLS = ("read", "edit", "write")
RSH_OFFLINE_ENVIRONMENT = "offline-loopback"
_GIT_ENV = {"PATH": "/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}

DEFAULT_REPO_ROOT = Path(__file__).resolve().parents[3]


class RshP3Error(StoreError):
    """Raised when Stage-3 registration, execution, scoring, or adoption fails."""


@dataclass(frozen=True)
class RshP3Workspace:
    """Isolated Stage-3 test store bundle (strictly separate from production)."""

    root: Path
    workspace_id: str
    cas_store: Store
    export_root: Path
    ledger: Ledger
    trust: Trust
    runs_root: Path
    oracle_root: Path
    export_trust: ExportTrust
    key_id: str
    public_pem: str
    public_key_path: Path


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _atomic_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


def _file_sha256(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def _measure_rsh_build(repo_root: Path, built_bin: Path | None) -> tuple[Path, Path, dict[str, str]]:
    """Resolve the launched Node and built DSH and measure their runtime artifacts."""
    root = repo_root.resolve()
    cli = root / "rsh/Programs/CLI"
    entry = (built_bin or Path(os.environ.get("RSH_BUILT_BIN") or cli / "lib/bin.js")).resolve()
    node = os.environ.get("NODE_EXECUTABLE") or shutil.which("node")
    if not node or not entry.is_file() or not entry.is_relative_to(root / "rsh"):
        raise TrialError("offline product trial needs a built DSH entrypoint under the runtime checkout and Node")
    node_path = Path(node).resolve()
    files = {str(entry.relative_to(root)): _file_sha256(entry)}
    for path, directories, names in os.walk(root / "rsh"):
        directories[:] = [name for name in directories if name not in {"node_modules", "target", ".git"}]
        relative = Path(path).relative_to(root)
        for name in names:
            if name == "package.json" or name.endswith(".node") or (
                "lib" in relative.parts and Path(name).suffix in {".js", ".cjs", ".mjs", ".json", ".wasm"}
            ):
                files[str(relative / name)] = _file_sha256(Path(path) / name)
    lock = root / "pnpm-lock.yaml"
    if lock.is_file():
        files[lock.name] = _file_sha256(lock)
    node_version = subprocess.run(
        [str(node_path), "--version"], env=_GIT_ENV, check=True, capture_output=True, text=True, timeout=5,
    ).stdout.strip()
    return node_path, entry, {
        "node_version": node_version,
        "node_sha256": _file_sha256(node_path),
        "rsh_version": json.loads((cli / "package.json").read_bytes())["version"],
        "dsh_entrypoint": str(entry.relative_to(root)),
        "dsh_sha256": files[str(entry.relative_to(root))],
        "rsh_build_sha256": sha256_canonical(files),
    }


def _task_snapshot(task: RshTaskSpec) -> dict[str, Any]:
    return {
        "id": task.id,
        "prompt": task.prompt,
        "repo_snapshot": task.repo_snapshot,
        "repo_path": str(Path(task.repo_path).resolve()),
        "entry_profile": task.entry_profile,
        "assertion_name": task.assertion_name,
        "assertion_version": task.assertion_version,
        "source_evidence_id": task.source_evidence_id,
        "behavior_file": task.behavior_file,
    }


def _snapshot_digests(snapshot: Mapping[str, Any]) -> dict[str, str]:
    task_id = str(snapshot.get("id") or "")
    prompt = str(snapshot.get("prompt") or "")
    repo_snapshot = str(snapshot.get("repo_snapshot") or "")
    entry_profile = str(snapshot.get("entry_profile") or "")
    assertion_name = str(snapshot.get("assertion_name") or "")
    assertion_version = str(snapshot.get("assertion_version") or "")
    t_in = sha256_canonical(
        {
            "id": task_id,
            "prompt": prompt,
            "repo_snapshot": repo_snapshot,
            "entry_profile": entry_profile,
            "assertion_name": assertion_name,
            "source_evidence_id": snapshot.get("source_evidence_id"),
            "behavior_file": snapshot["behavior_file"],
        }
    )
    t_out = assertion_version
    t_full = sha256_canonical(
        {
            "task_digest": t_in,
            "assertion_name": assertion_name,
            "assertion_version": assertion_version,
        }
    )
    return {
        "task_digest": t_in,
        "task_output_digest": t_out,
        "task_full_digest": t_full,
    }


def freeze_rsh_identity(fields: Mapping[str, Any]) -> dict[str, Any]:
    """Compute canonical ``binding_digest`` for one RSH Stage-3 trial."""
    missing = [key for key in RSH_IDENTITY_FIELDS if key not in fields]
    if missing:
        raise TrialError("identity missing " + ", ".join(missing))
    body = {key: fields[key] for key in RSH_IDENTITY_FIELDS}
    if body["format_version"] != FORMAT_VERSION:
        raise TrialError(f"identity format {body['format_version']} is not {FORMAT_VERSION}")
    if body["purpose"] not in PURPOSES:
        raise TrialError(f"unknown purpose {body['purpose']!r}")
    if body["side"] not in SIDES:
        raise TrialError(f"unknown side {body['side']!r}")
    if body["scorer_version"] != RSH_SCORER_VERSION:
        raise TrialError("scorer version is not " + RSH_SCORER_VERSION)
    if body["toolchain"] != RSH_TOOLCHAIN:
        raise TrialError("toolchain is not " + RSH_TOOLCHAIN)
    if body["execution_policy"] != RSH_EXECUTION_POLICY:
        raise TrialError("execution policy is not " + RSH_EXECUTION_POLICY)
    if body["entry_profile"] not in ("native-headless", "native-sdk"):
        raise TrialError(f"unknown RSH entry_profile {body['entry_profile']!r}")
    _hex64(body["tree_sha256"], "tree_sha256")
    _hex64(body["task_digest"], "task_digest")
    _hex64(body["task_output_digest"], "task_output_digest")
    _hex64(body["task_full_digest"], "task_full_digest")
    if body["parent_id"]:
        _hex64(body["parent_sha256"], "parent_sha256")
    elif body["parent_sha256"] != "":
        raise TrialError("an unbound parent has an empty parent_sha256")
    sealed = dict(body)
    sealed["binding_digest"] = sha256_canonical(body)
    return sealed


def check_rsh_identity(identity: Mapping[str, Any]) -> dict[str, Any]:
    frozen = freeze_rsh_identity(identity)
    if frozen["binding_digest"] != identity.get("binding_digest"):
        raise TrialError("binding digest does not match the trial fields")
    return frozen


def init_rsh_p3_test_store(
    root: Path,
    *,
    workspace_root: Path,
    workspace_id: str,
    base_policy: Mapping[str, Any],
    base_experience: Mapping[str, Any] | None = None,
    created_at: str | None = None,
) -> tuple[RshP3Workspace, object]:
    """Create an independent offline test store (strictly non-production).

    Returns ``(workspace_bundle, ephemeral_ed25519_private_key)``.
    The private key stays in memory and is never written inside any workspace
    or export directory.
    """
    root = Path(root)
    ws_resolved = Path(workspace_root).resolve()
    cas_root = root / "cas"
    export_root = root / "export"
    ledger_root = root / "ledger"
    trust_root = root / "trust"
    runs_root = root / "runs"
    oracle_root = root / "oracle"

    assert_independent_root(export_root, research_store=cas_root, workspace=ws_resolved)
    cas_store = open_store(cas_root, RSH_POLICY_SURFACE)
    cas_store.declare_library("research", trust=trust_root)
    base_tree = policy_tree_from_doc(base_policy)
    validated_exp = (
        validate_rsh_experience_doc(base_experience) if base_experience is not None else None
    )
    gen1 = cas_store.init(tree=base_tree, kind="base", note="rsh-p3-test-base")
    with cas_store.ref_lock("stable"):
        if cas_store.get_ref("stable") is None:
            cas_store.set_ref("stable", gen1.id, by="init", reason="rsh-p3-test-base")

    private_key, public_pem = new_export_key()
    export_trust = ExportTrust(
        root=export_root,
        workspace=ws_resolved,
        research_store=cas_root,
        production=False,
        public_pem=public_pem,
        key_id=RESTRICTED_TEST_SIGNER,
    )
    stamp = created_at or _utc_now()
    write_policy_export(
        export_root,
        private_key=private_key,
        key_id=RESTRICTED_TEST_SIGNER,
        public_pem=public_pem,
        workspace_id=workspace_id,
        generation_id=gen1.id,
        policy=validate_rsh_policy_doc(base_policy),
        allowed_fields=[field for field in POLICY_FIELDS if field in base_policy],
        revision=1,
        created_at=stamp,
        reason="Initial test base policy",
        by="init",
        kind="base",
        approver_id=RESTRICTED_TEST_APPROVER,
        approver_mode="manual",
        experience=validated_exp,
        summary="Restricted test export. Not a production adoption.",
        trust=export_trust,
    )
    pub_path = root / "signer.pub.json"
    pub_path.write_bytes(
        _pretty(
            {
                "keyId": RESTRICTED_TEST_SIGNER,
                "algorithm": "ed25519",
                "publicKeyPem": public_pem,
            }
        )
    )
    trust = Trust.open(trust_root)
    ledger = Ledger(ledger_root)
    ledger.root.mkdir(parents=True, exist_ok=True)
    runs_root.mkdir(parents=True, exist_ok=True)
    oracle_root.mkdir(parents=True, exist_ok=True)

    return (
        RshP3Workspace(
            root=root,
            workspace_id=workspace_id,
            cas_store=cas_store,
            export_root=export_root,
            ledger=ledger,
            trust=trust,
            runs_root=runs_root,
            oracle_root=oracle_root,
            export_trust=export_trust,
            key_id=RESTRICTED_TEST_SIGNER,
            public_pem=public_pem,
            public_key_path=pub_path,
        ),
        private_key,
    )


def plan_rsh_batch(
    *,
    experiment_id: str,
    batch_id: str,
    parent_id: str,
    parent_digest: str,
    parent_sha256: str,
    candidate: RshPolicyCandidate,
    baseline_policy: Mapping[str, Any],
    purpose_tasks: Mapping[str, Sequence[RshTaskSpec]],
    model: str,
    proposer_model: str,
    reasoning: str,
    environment: str,
    permissions: str,
    budget: int,
    seed: str,
    retry_limit: int = 0,
    failure_policy: str = "record",
    provider_base_url: str = "",
    repo_root: Path = DEFAULT_REPO_ROOT,
    built_bin: Path | None = None,
) -> dict[str, Any]:
    """Plan a full Stage-3 ``TrialBatch`` across ``train`` and ``promotion`` splits."""
    if not purpose_tasks or set(purpose_tasks) != {"train", "promotion"}:
        raise TrialError("a promotion batch needs both train and promotion splits")
    if int(budget) <= 0:
        raise TrialError("trial budget must be a positive number of seconds")
    if provider_base_url:
        provider_port(provider_base_url)
        if environment != RSH_OFFLINE_ENVIRONMENT or permissions != "workspace-only" or str(seed) != "unseeded":
            raise TrialError("offline product trials require workspace-only permissions and an unseeded provider")
    build = _measure_rsh_build(repo_root, built_bin)[2] if provider_base_url else None
    base_tree = policy_tree_from_doc(baseline_policy)
    cand_tree = candidate.to_tree()
    base_digest = content_hash(base_tree)
    base_sha256 = content_sha256(base_tree)
    cand_digest = content_hash(cand_tree)
    cand_sha256 = content_sha256(cand_tree)
    if base_digest != parent_digest or base_sha256 != parent_sha256:
        raise TrialError("baseline is not the CAS parent")
    if candidate.baseline_sha256 != parent_sha256:
        raise TrialError("candidate was proposed against another parent policy")
    if proposer_model != (candidate.proposer_model or "manual"):
        raise TrialError("proposer model does not match the candidate source")
    if cand_sha256 == base_sha256:
        raise TrialError("candidate policy does not change the parent policy")

    owners: dict[str, str] = {}
    trials: list[dict[str, Any]] = []
    snapshots: dict[str, dict[str, Any]] = {}
    for purpose in ("train", "promotion"):
        tasks = list(purpose_tasks[purpose])
        if not tasks:
            raise TrialError(f"purpose {purpose} has no tasks")
        for task in tasks:
            prev = owners.get(task.id)
            if prev is not None and prev != purpose:
                raise TrialError(f"task {task.id} crosses partitions {prev} and {purpose}")
            owners[task.id] = purpose
            snap = _task_snapshot(task)
            prev_snap = snapshots.get(task.id)
            if prev_snap is not None and prev_snap != snap:
                raise TrialError(f"task {task.id} snapshot changed inside one batch")
            snapshots[task.id] = snap
            digests = _snapshot_digests(snap)
            for side in SIDES:
                tree_digest = cand_digest if side == "candidate" else base_digest
                tree_sha = cand_sha256 if side == "candidate" else base_sha256
                trials.append(
                    freeze_rsh_identity(
                        {
                            "format_version": FORMAT_VERSION,
                            "experiment_id": experiment_id,
                            "batch_id": batch_id,
                            "purpose": purpose,
                            "trial_id": f"{purpose}/{side}/{task.id}",
                            "side": side,
                            "task_id": task.id,
                            "task_digest": digests["task_digest"],
                            "task_output_digest": digests["task_output_digest"],
                            "task_full_digest": digests["task_full_digest"],
                            "tree_digest": tree_digest,
                            "tree_sha256": tree_sha,
                            "candidate_digest": cand_digest,
                            "parent_id": parent_id,
                            "parent_digest": parent_digest,
                            "parent_sha256": parent_sha256,
                            "repo_snapshot": task.repo_snapshot,
                            "model": model,
                            "reasoning": reasoning,
                            "proposer_model": proposer_model,
                            "runtime": runtime_label(),
                            "toolchain": RSH_TOOLCHAIN,
                            "environment": environment,
                            "permissions": permissions,
                            "budget": str(int(budget)),
                            "seed": str(seed),
                            "scorer_version": RSH_SCORER_VERSION,
                            "execution_policy": RSH_EXECUTION_POLICY,
                            "entry_profile": task.entry_profile,
                        }
                    )
                )
    batch = {
        "contract": "TrialBatch",
        "format_version": FORMAT_VERSION,
        "batch_kind": "promotion-decision",
        "experiment_id": experiment_id,
        "batch_id": batch_id,
        "failure_policy": failure_policy,
        "retry_limit": int(retry_limit),
        "parent_id": parent_id,
        "parent_digest": parent_digest,
        "parent_sha256": parent_sha256,
        "candidate_digest": cand_digest,
        "candidate_sha256": cand_sha256,
        "candidate_experience_sha256": sha256_canonical(candidate.experience),
        "provider_endpoint_sha256": sha256_canonical(provider_base_url),
        "rsh_build": build,
        "baseline_digest": base_digest,
        "baseline_sha256": base_sha256,
        "signer": "orchestrator",
        "trials": trials,
        "task_snapshots": [snapshots[key] for key in sorted(snapshots)],
        "evidence_sources": [sample.trial_source() for sample in candidate.admitted_samples],
    }
    _verify_rsh_sources(batch)
    _assert_rsh_pairs(batch)
    return batch


def _snapshot_index(batch: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    raw = batch.get("task_snapshots")
    if not isinstance(raw, list) or not raw:
        raise TrialError("registered batch has no frozen task snapshot")
    out: dict[str, dict[str, Any]] = {}
    for item in raw:
        if not isinstance(item, dict):
            raise TrialError("frozen task snapshot is incomplete")
        tid = str(item.get("id") or "")
        if not tid or tid in out:
            raise TrialError("frozen task snapshot is incomplete")
        out[tid] = dict(item)
    return out


def _verify_rsh_sources(
    batch: Mapping[str, Any], *, now_utc: str | None = None, workspace_id: str | None = None
) -> None:
    sources = batch.get("evidence_sources")
    if not isinstance(sources, list) or not sources:
        raise TrialError("a Stage-3 decision needs admitted observation sources")
    snapshots = _snapshot_index(batch)
    by_id = {source["evidence_id"]: source for source in sources}
    if len(by_id) != len(sources):
        raise TrialError("a Stage-3 decision cannot repeat observation sources")

    used: set[str] = set()
    for ident in batch["trials"]:
        snapshot = snapshots[ident["task_id"]]
        evidence_id = snapshot["source_evidence_id"]
        if ident["purpose"] == "promotion" and evidence_id is None:
            continue
        source = by_id.get(evidence_id)
        if source is None or any(
            snapshot[key] != source[key] for key in ("repo_snapshot", "assertion_name", "assertion_version")
        ) or snapshot["repo_path"] != source["workspace_root"]:
            raise TrialError("trial does not match its admitted observation source")
        used.add(evidence_id)
    if used != set(by_id):
        raise TrialError("every candidate observation must be bound to a registered task")

    for source in sources:
        if workspace_id is not None and source["workspace_scope"] != workspace_id:
            raise TrialError("observation source belongs to another workspace")
        if now_utc is None:
            continue
        try:
            admitted = admit_rsh_evidence(
                Path(source["evidence_path"]),
                grants_path=Path(source["grants_path"]),
                revocations_path=Path(source["revocations_path"]),
                workspace_root=Path(source["workspace_root"]),
                pinned_repo_snapshot=source["repo_snapshot"],
                pinned_workspace_scope=source["workspace_scope"],
                oracle_sha=source["assertion_version"],
                now_utc=now_utc,
                oracle_name=source["assertion_name"],
            )
        except RshAdapterError as exc:
            raise TrialError(f"observation source is no longer admitted: {exc.code}") from exc
        if admitted.trial_source() != source:
            raise TrialError("observation or its grant changed after the proposal")


def _assert_rsh_snapshot(ident: Mapping[str, Any], snapshot: Mapping[str, Any]) -> None:
    if not ASSERTION_NAME_RE.fullmatch(str(snapshot.get("assertion_name") or "")):
        raise TrialError("frozen snapshot has an invalid assertion name")
    if str(snapshot.get("id") or "") != str(ident.get("task_id") or ""):
        raise TrialError("frozen snapshot is for another task")
    if str(snapshot.get("repo_snapshot") or "") != str(ident.get("repo_snapshot") or ""):
        raise TrialError("frozen snapshot repo_snapshot does not match trial")
    if str(snapshot.get("entry_profile") or "") != str(ident.get("entry_profile") or ""):
        raise TrialError("frozen snapshot entry_profile does not match trial")
    digests = _snapshot_digests(snapshot)
    if ident.get("task_digest") != digests["task_digest"]:
        raise TrialError(f"task {ident.get('task_id')} inputs do not match frozen digest")
    if ident.get("task_output_digest") != digests["task_output_digest"]:
        raise TrialError(f"task {ident.get('task_id')} assertion version does not match frozen digest")
    if ident.get("task_full_digest") != digests["task_full_digest"]:
        raise TrialError(f"task {ident.get('task_id')} full digest does not match frozen task")


def _assert_rsh_pairs(batch: Mapping[str, Any]) -> None:
    sides: dict[str, set[str]] = {}
    controls: dict[str, dict] = {}
    side_fields = {"side", "trial_id", "binding_digest", "tree_digest", "tree_sha256"}
    for ident in batch["trials"]:
        task = ident["task_id"]
        side = ident["side"]
        if side in sides.setdefault(task, set()):
            raise TrialError(f"duplicate {side} trial for {task}")
        sides[task].add(side)
        if (
            ident["tree_digest"] != batch[f"{side}_digest"]
            or ident["tree_sha256"] != batch[f"{side}_sha256"]
            or ident["candidate_digest"] != batch["candidate_digest"]
        ):
            raise TrialError(f"{side} trial for {task} uses an unregistered policy tree")
        identity_controls = {key: value for key, value in ident.items() if key not in side_fields}
        if controls.setdefault(task, identity_controls) != identity_controls:
            raise TrialError(f"baseline and candidate controls differ for {task}")
    if {ident["purpose"] for ident in batch["trials"]} != {"train", "promotion"} or any(
        pair != set(SIDES) for pair in sides.values()
    ):
        raise TrialError("each train and promotion task requires a matched baseline and candidate pair")
    snapshots = _snapshot_index(batch)
    for key in ("assertion_name", "assertion_version"):
        training = {snapshots[ident["task_id"]][key] for ident in batch["trials"] if ident["purpose"] == "train"}
        if any(snapshots[ident["task_id"]][key] in training for ident in batch["trials"] if ident["purpose"] == "promotion"):
            raise TrialError("train and promotion tasks must use distinct assertions")


def inspect_rsh_run(dest: Path, identity: Mapping[str, Any], trust: Trust) -> str:
    if not dest.is_dir():
        return "missing"
    receipt = _read_json(dest / "execution.json")
    meta = _read_json(dest / "meta.json")
    answer_path = dest / "answer.txt"
    patch_path = dest / "patch.diff"
    if receipt is None or meta is None or not answer_path.is_file() or not patch_path.is_file():
        return "partial"
    if receipt.get("format_version") != FORMAT_VERSION or receipt.get("contract") != "ExecutionReceipt":
        return "old-format"
    if not verify_signature(trust, "execution", receipt):
        return "bad-signature"
    if receipt.get("identity") != identity or meta.get("binding_digest") != identity.get("binding_digest"):
        return "identity"
    answer_bytes = answer_path.read_bytes()
    patch_bytes = patch_path.read_bytes()
    if (
        hashlib.sha256(answer_bytes).hexdigest() != receipt.get("answer_sha256")
        or len(answer_bytes) != receipt.get("answer_bytes")
        or hashlib.sha256(patch_bytes).hexdigest() != receipt.get("patch_sha256")
        or len(patch_bytes) != receipt.get("patch_bytes")
    ):
        return "checksum"
    status = receipt.get("status")
    if status == "finished":
        return "resume"
    if status in ("empty", "error", "timeout", "model_mismatch"):
        return "terminal"
    return "old-format"


def register_rsh_batch(
    ledger: Ledger, trust: Trust, batch: Mapping[str, Any], runs_root: Path, *, store: Store
) -> Path:
    """Sign and exclusively persist a Stage-3 ``TrialBatch`` before any trial runs."""
    batch_id = str(batch.get("batch_id") or "")
    path = ledger.batch_path(batch_id)
    listed = batch.get("trials")
    if not isinstance(listed, list) or not listed:
        raise TrialError("a batch needs at least one trial")
    assert_cas_parent(store, batch)
    assert_partition(listed)
    _verify_rsh_sources(batch, now_utc=_utc_now())
    snaps = _snapshot_index(batch)
    for ident in listed:
        check_rsh_identity(ident)
        if ident["batch_id"] != batch_id:
            raise TrialError("trial " + ident["trial_id"] + " belongs to another batch")
        _assert_rsh_snapshot(ident, snaps[str(ident["task_id"])])
        state = inspect_rsh_run(run_dir(runs_root, ident), ident, trust)
        if state in ("resume", "terminal"):
            raise TrialError(
                "trial " + ident["trial_id"] + " already has a result; register the batch first"
            )
    _assert_rsh_pairs(batch)
    body = dict(batch)
    body["signature"] = trust.sign("orchestrator", body)
    _create_exclusive(path, canonical(body))
    return path


def _load_rsh_checklist(ledger: Ledger, trust: Trust, batch_id: str) -> dict[str, Any]:
    batch = ledger.read_batch(batch_id)
    if not verify_signature(trust, "orchestrator", batch):
        raise TrialError("persisted checklist signature does not verify")
    if batch.get("format_version") != FORMAT_VERSION or batch.get("batch_kind") != "promotion-decision":
        raise TrialError("persisted checklist format or kind is not supported")
    if batch.get("batch_id") != batch_id:
        raise TrialError("persisted checklist is for another batch")
    trials = batch.get("trials")
    if not isinstance(trials, list) or not trials:
        raise TrialError("persisted checklist has no trials")
    if any(ident.get("purpose") == "blind" for ident in trials):
        raise AdoptionError("a blind trial cannot be part of a promotion batch")
    for ident in trials:
        frozen = check_rsh_identity(ident)
        if frozen["batch_id"] != batch_id:
            raise TrialError("trial " + frozen["trial_id"] + " belongs to another batch")
    _assert_rsh_pairs(batch)
    return batch


def _clone_pinned_snapshot(repo_path: Path, commit_sha: str, dest: Path) -> None:
    if dest.exists():
        shutil.rmtree(dest)
    proc = subprocess.run(
        ["git", "clone", "--no-hardlinks", "--quiet", str(repo_path), str(dest)],
        env=_GIT_ENV,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RshP3Error(f"git clone failed for {repo_path}: {proc.stderr.strip()}")
    for args in (
        ["checkout", "--detach", "--quiet", commit_sha],
        ["remote", "remove", "origin"],
        ["config", "user.email", "rsh-p3-trial@example.invalid"],
        ["config", "user.name", "RSH P3 Trial"],
    ):
        res = subprocess.run(
            ["git", "-C", str(dest), *args],
            env=_GIT_ENV,
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode != 0:
            raise RshP3Error(f"git {' '.join(args)} failed: {res.stderr.strip()}")
    head = subprocess.run(
        ["git", "-C", str(dest), "rev-parse", "--verify", "HEAD"],
        env=_GIT_ENV,
        capture_output=True,
        text=True,
        check=False,
    )
    if head.returncode != 0 or head.stdout.strip() != commit_sha:
        raise RshP3Error(f"cloned trial workspace HEAD != pinned snapshot {commit_sha}")


def _capture_immutable_patch(work_copy: Path) -> bytes:
    """Capture tracked and untracked changes made inside ``work_copy`` as a binary diff."""
    subprocess.run(["git", "-C", str(work_copy), "add", "-A"], env=_GIT_ENV, check=True, capture_output=True)
    proc = subprocess.run(
        ["git", "-C", str(work_copy), "diff", "--cached", "--binary", "HEAD"],
        env=_GIT_ENV,
        capture_output=True,
        check=True,
    )
    return proc.stdout


@dataclass
class _TrialSessionFacts:
    policies: list[dict]
    headers: list[dict]
    messages: list[dict]
    tools: list[str]
    endings: list[dict]
    prompt_ids: set[str]
    usage: list[dict | None]


def _read_trial_session(rsh_home: Path) -> _TrialSessionFacts:
    sessions_dir = rsh_home / "sessions"
    applied: list[dict] = []
    headers: list[dict] = []
    messages: list[dict] = []
    tools: list[str] = []
    endings: list[dict] = []
    prompt_ids: set[str] = set()
    usage: list[dict | None] = []
    for path in sorted(sessions_dir.rglob("*.jsonl")):
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        for line in lines[1:]:
            if not line.strip():
                continue
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            data = ev.get("data")
            if not isinstance(data, dict):
                continue
            if ev.get("type") == "policy/applied":
                applied.append(data)
            elif ev.get("type") == "request/header":
                headers.append(data["header"])
            elif ev.get("type") == "assistant/message":
                messages.append(data)
                usage.append(data.get("usage"))
            elif ev.get("type") == "assistant/attempt":
                usage.append(None)
            elif ev.get("type") == "turn/end":
                endings.append(data)
            elif ev.get("type") == "agent/inbox/spliced":
                prompt_ids.update(item["id"] for item in data["inserted"])
            elif ev.get("type") == "tool/call":
                name = data.get("name")
                if isinstance(name, str) and name:
                    tools.append(name)
    return _TrialSessionFacts(applied, headers, messages, tools, endings, prompt_ids, usage)


def _observed_usage(rows: list[dict | None]) -> dict:
    measurements = []
    for row in rows:
        counts = {
            key: row[key] for key in (
                "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "reasoningTokens", "totalTokens",
            ) if isinstance(row, dict) and type(row.get(key)) is int and row[key] >= 0
        }
        measurements.append(counts or None)
    totals = [row.get("totalTokens") if row is not None else None for row in measurements]
    return {
        "calls": measurements,
        "total_tokens": sum(totals) if totals and all(total is not None for total in totals) else None,
    }


def _verified_trial_facts(
    rsh_home: Path, workspace_id: str, ident: Mapping[str, Any], exported: Mapping[str, Any],
    *, answer: str, sdk_delivery: Mapping[str, Any] | None,
) -> tuple[dict[str, Any], list[str]]:
    session = _read_trial_session(rsh_home)
    applied, headers, tools = session.policies, session.headers, session.tools
    routes = [data["message"].get("source", {}) for data in session.messages]
    expected_policy = {
        "workspaceId": workspace_id,
        "status": "applied",
        "generationId": exported["generation"],
        "manifestDigest": exported["manifestDigest"],
        "policyDigest": exported["policyDigest"],
        "experienceDigest": None,
    }
    if len(applied) != 1 or any(applied[0].get(key) != value for key, value in expected_policy.items()):
        raise TrialError("observed policy does not match the trial export")
    provider = "deepseek-official" if ident["entry_profile"] == "native-sdk" else "deepseek"
    expected_route = {"provider": provider, "model": ident["model"]}
    if not routes or any(route != {"kind": "model", **expected_route} for route in routes):
        raise TrialError("observed model route does not match the registered trial")
    if not headers or any(
        any(header["config"].get(key) != value for key, value in expected_route.items())
        or header["config"].get("reasoningEffort") != ident["reasoning"]
        or {tool["name"] for tool in header.get("tools", [])} != set(RSH_ADMISSIBLE_TOOLS)
        for header in headers
    ) or set(tools) - set(RSH_ADMISSIBLE_TOOLS):
        raise TrialError("observed request controls do not match the registered trial")
    if len(session.endings) != 1 or session.endings[0]["reason"]["kind"] != "completed":
        raise TrialError("trial did not persist a completed turn")
    ending = session.endings[0]
    if ident["entry_profile"] == "native-sdk":
        if (
            sdk_delivery is None or sdk_delivery.get("turn") != ending["turn"]
            or sdk_delivery.get("prompt_id") not in session.prompt_ids
        ):
            raise TrialError("SDK delivery does not match the persisted prompt and turn")
        last_message = session.messages[-1]
        delivered = last_message["message"]
        text = "".join(block["text"] for block in delivered["content"] if block["type"] == "text")
        if last_message["turn"] != ending["turn"] or not text.strip() or text != answer or delivered["id"] != sdk_delivery.get("answer_id"):
            raise TrialError("SDK delivery does not match the persisted assistant response")
    return {
        "policy": expected_policy, "route": expected_route, "reasoning": ident["reasoning"],
        "turn_end": ending["reason"]["kind"], "sdk_delivery": dict(sdk_delivery) if sdk_delivery is not None else None,
        "usage": _observed_usage(session.usage),
    }, tools


def _prepare_trial_rsh_home(
    *,
    trial_root: Path,
    work_copy: Path,
    workspace_id: str,
    policy_doc: Mapping[str, Any],
    entry_profile: str,
    provider_base_url: str,
    provider_model: str,
    reasoning: str,
) -> tuple[Path, Path, Path, dict[str, Any]]:
    trial_rsh_home = trial_root / "rsh-home"
    trial_home = trial_root / "home"
    trial_home.mkdir(parents=True, exist_ok=True)
    trial_store = trial_rsh_home / "rsi" / "stores" / workspace_id
    priv_key, pub_pem = new_export_key()
    export_res = write_policy_export(
        trial_store,
        private_key=priv_key,
        key_id=RESTRICTED_TEST_SIGNER,
        public_pem=pub_pem,
        workspace_id=workspace_id,
        generation_id="g0001",
        policy=validate_rsh_policy_doc(policy_doc),
        allowed_fields=[field for field in POLICY_FIELDS if field in policy_doc],
        revision=1,
        created_at=_utc_now(),
        reason="Isolated trial policy",
        by="trial-runner",
        kind="manual",
        approver_id=RESTRICTED_TEST_APPROVER,
        approver_mode="manual",
        summary="Isolated trial export.",
        trust=ExportTrust(
            root=trial_store,
            workspace=work_copy,
            production=False,
            public_pem=pub_pem,
            key_id=RESTRICTED_TEST_SIGNER,
        ),
    )
    del priv_key  # Never write or retain trial signing key past initial export.

    registry = {
        "schemaVersion": 1,
        "workspaces": [
            {
                "workspaceId": workspace_id,
                "workspaceRoot": str(work_copy.resolve()),
                "storeRoot": str(trial_store.resolve()),
                "enabled": True,
                "trustedSigners": [
                    {
                        "keyId": RESTRICTED_TEST_SIGNER,
                        "algorithm": "ed25519",
                        "publicKeyPem": pub_pem,
                    }
                ],
                "trustedApprovers": [RESTRICTED_TEST_APPROVER],
                "allowedFields": list(POLICY_FIELDS),
            }
        ],
    }
    reg_path = trial_rsh_home / "rsi" / "trusted-workspaces.json"
    reg_path.parent.mkdir(parents=True, exist_ok=True)
    reg_path.write_bytes(_pretty(registry))

    provider_id = "deepseek-official" if entry_profile == "native-sdk" else "deepseek"
    pi_ai_patch = {
        "id": "pi-ai",
        "config": {
            "providers": {
                provider_id: {
                    "apiKeyEnv": "DEEPSEEK_API_KEY",
                    "api": "openai-completions",
                    "baseURL": provider_base_url,
                    "models": [{"id": provider_model, "reasoningEfforts": {reasoning: reasoning}}],
                }
            }
        },
    }
    installations: list[dict[str, Any]] = [
        pi_ai_patch,
        {"id": "rsi-policy", "config": {"enabled": True}},
        {"id": "sandbox-policy", "config": {"mode": "workspace-write", "workspaceRoot": str(work_copy)}},
    ]
    if entry_profile == "native-sdk":
        installations.extend((
            {"id": "fs", "disabled": True},
            {"id": "p3-sandbox", "plugin": "@redspark/rsh-sandbox-local", "scope": "root"},
            {"id": "p3-fs", "plugin": "@redspark/rsh-fs-sandbox", "scope": "root"},
            {"id": "p3-file-policy", "plugin": "@redspark/rsh-fs-observation-policy", "scope": "root"},
            {"id": "p3-file-tools", "plugin": "@redspark/rsh-tool-fs", "scope": "root"},
        ))
    if entry_profile == "native-headless":
        installations.append(
            {
                "id": "app",
                "config": {
                    "provider": provider_id,
                    "model": provider_model,
                    "systemPrompt": "You are a helpful coding assistant.",
                    "maxSteps": 8,
                    "cwd": str(work_copy.resolve()),
                    "workspaceWriteRoot": str(work_copy),
                    "allowWorkspaceFileMutations": True,
                    "allowedTools": list(RSH_ADMISSIBLE_TOOLS),
                    "reasoningEffort": reasoning,
                },
            }
        )
    patch_doc = {
        "formatVersion": 1,
        "installations": installations,
    }
    patch_path = trial_root / "patch.json"
    patch_path.write_bytes(_pretty(patch_doc))
    return trial_rsh_home, trial_home, patch_path, export_res


def _run_dsh_sdk_confined(
    *,
    cmd: list[str],
    cwd: Path,
    env: dict[str, str],
    sandbox: Mapping[str, Any],
    timeout_s: float,
    provider_id: str,
    model_id: str,
    reasoning: str,
    prompt_text: str,
) -> tuple[int, str, str, bool, dict | None]:
    """Run ``dsh --profile native-sdk`` over JSON-RPC stdio behind namespace confinement."""
    driver = r"""
import json, subprocess, sys
cfg = json.loads(sys.stdin.read())
session_id = 'rsh-p3-trial'
proc = subprocess.Popen(cfg['cmd'], cwd=cfg['cwd'], stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
events = []

def send(method, request_id, params=None):
    request = {'jsonrpc': '2.0', 'id': request_id, 'method': method}
    if params is not None:
        request['params'] = params
    proc.stdin.write(json.dumps(request) + '\n')
    proc.stdin.flush()

def receive(predicate):
    for line in proc.stdout:
        frame = json.loads(line)
        params = frame.get('params', {})
        if frame.get('method') == 'session.event' and params.get('sessionId') == session_id:
            events.append(params['event'])
        if predicate(frame):
            return frame
    raise RuntimeError('SDK stream ended before confirmation: ' + proc.stderr.read())

def response(request_id):
    frame = receive(lambda f: f.get('id') == request_id)
    if 'error' in frame:
        raise RuntimeError(str(frame['error']))
    return frame['result']

try:
    send('initialize', 1, {'cwd': cfg['cwd'], 'provider': cfg['provider'], 'model': cfg['model'],
                           'reasoningEffort': cfg['reasoning'], 'allowedTools': cfg['tools'],
                           'workspaceWriteRoot': cfg['cwd']})
    response(1)
    send('session/prompt', 2, {'sessionId': session_id, 'contentBlocks': [{'type': 'text', 'text': cfg['prompt']}]})
    prompt_id = response(2).get('messageId')
    if not isinstance(prompt_id, str) or not prompt_id:
        raise RuntimeError('SDK did not acknowledge the prompt')
    receive(lambda f: f.get('method') == 'session.status' and
            f.get('params') == {'sessionId': session_id, 'status': 'idle'})
    admitted = [i for i, e in enumerate(events) if e['type'] == 'agent/inbox/spliced'
                and any(item['id'] == prompt_id for item in e['data']['inserted'])]
    endings = [i for i, e in enumerate(events) if e['type'] == 'turn/end']
    if len(admitted) != 1 or len(endings) != 1 or admitted[0] >= endings[0]:
        raise RuntimeError('SDK idle did not confirm a completed admitted turn')
    ending = events[endings[0]]['data']
    if ending['reason']['kind'] != 'completed':
        raise RuntimeError('SDK idle did not confirm a completed admitted turn')
    turn = ending['turn']
    messages = [e['data']['message'] for e in events[admitted[0] + 1:endings[0]]
                if e['type'] == 'assistant/message' and e['data']['turn'] == turn]
    delivery = messages[-1] if messages else {}
    answer = ''.join(block['text'] for block in delivery.get('content', []) if block['type'] == 'text')
    if not answer.strip() or not delivery.get('id'):
        raise RuntimeError('SDK completed without an assistant delivery')
    send('shutdown', 3)
    response(3)
    rc = proc.wait(timeout=10)
    print(json.dumps({'rc': rc, 'stdout': answer, 'stderr': proc.stderr.read(),
                      'completion': {'turn': turn, 'prompt_id': prompt_id, 'answer_id': delivery['id']}}))
except Exception as exc:
    if proc.poll() is None:
        proc.kill()
        proc.wait(timeout=5)
    print(json.dumps({'rc': 1, 'stdout': '', 'stderr': str(exc)}))
"""
    payload = json.dumps(
        {
            "cmd": cmd,
            "cwd": str(cwd),
            "provider": provider_id,
            "model": model_id,
            "reasoning": reasoning,
            "tools": list(RSH_ADMISSIBLE_TOOLS),
            "prompt": prompt_text,
        }
    )
    rc, out, err, timed_out = run_candidate(
        cmd=[str(Path(sys.executable).resolve()), "-I", "-c", driver],
        workspace=cwd,
        env=env,
        timeout_s=float(timeout_s),
        stdin_text=payload,
        **sandbox,
    )
    if timed_out or rc != 0:
        return rc, out, err, timed_out, None
    try:
        res = json.loads(out.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return 1, out, err, False, None
    return (
        int(res.get("rc", 1)),
        str(res.get("stdout", "")),
        str(res.get("stderr", "")),
        False,
        res.get("completion"),
    )


def execute_rsh_trial(
    workspace_bundle: RshP3Workspace,
    *,
    ident: Mapping[str, Any],
    snapshot: Mapping[str, Any],
    policy_doc: Mapping[str, Any],
    checklist_sha256: str,
    retry_limit: int,
    provider_base_url: str = "",
    provider_model: str = "deepseek-flash",
    repo_root: Path = DEFAULT_REPO_ROOT,
    built_bin: Path | None = None,
    trial_runner_fn: Callable[[Path, Mapping[str, Any], Mapping[str, Any]], dict[str, Any]]
    | None = None,
) -> Path:
    """Execute one pre-registered Stage-3 trial in an isolated clean copy and sign ``ExecutionReceipt``."""
    ident = check_rsh_identity(ident)
    _assert_rsh_snapshot(ident, snapshot)
    policy_doc = validate_rsh_policy_doc(policy_doc)
    tree = policy_tree_from_doc(policy_doc)
    if content_hash(tree) != ident["tree_digest"] or content_sha256(tree) != ident["tree_sha256"]:
        raise TrialError("trial policy tree digest does not match registered identity")
    if trial_runner_fn is None:
        checklist = _load_rsh_checklist(workspace_bundle.ledger, workspace_bundle.trust, ident["batch_id"])
        if (
            sha256_canonical(checklist) != checklist_sha256 or ident not in checklist["trials"]
            or snapshot != _snapshot_index(checklist).get(ident["task_id"])
        ):
            raise TrialError("product trial is not in the registered checklist")
        if checklist.get("provider_endpoint_sha256") != sha256_canonical(provider_base_url):
            raise TrialError("offline provider endpoint does not match the registered batch")
        if (
            ident["environment"] != RSH_OFFLINE_ENVIRONMENT or ident["permissions"] != "workspace-only"
            or ident["seed"] != "unseeded"
        ):
            raise TrialError("registered runtime controls do not admit an offline product trial")
        protected = (workspace_bundle.root, Path(snapshot["repo_path"])) + tuple(
            Path(source[key]) for source in checklist["evidence_sources"]
            for key in ("evidence_path", "grants_path", "revocations_path")
        )

    dest = run_dir(workspace_bundle.runs_root, ident)
    state = inspect_rsh_run(dest, ident, workspace_bundle.trust)
    if state in ("resume", "terminal"):
        receipt = _read_json(dest / "execution.json")
        if receipt is not None and receipt.get("checklist_sha256") != checklist_sha256:
            raise TrialError("execution credential is not bound to the registered checklist")
        if receipt is not None and _attempts_exceed_signed_retry(receipt, retry_limit):
            raise TrialError("sealed receipt attempts exceed the signed retry limit")
        if (
            trial_runner_fn is None and state == "resume" and receipt is not None
            and not _is_isolated_rsh_execution(receipt)
        ):
            raise TrialError("research execution cannot resume as an isolated product trial")
        return dest

    budget_s = int(ident["budget"])
    if budget_s <= 0:
        raise TrialError("trial budget must be positive")
    repo_path = Path(str(snapshot["repo_path"]))
    entry_profile = str(ident["entry_profile"])

    attempts: list[dict[str, Any]] = []
    status = "error"
    answer_text = ""
    transcript = ""
    error_msg = ""
    patch_bytes = b""
    tool_calls: list[str] = []
    policy_applied: dict[str, Any] | None = None
    seconds_ms = 0
    tokens: int | None = None
    model_actual = ""
    confined = False
    observed_facts: dict[str, Any] | None = None

    for attempt in range(int(retry_limit) + 1):
        trial_root = Path(tempfile.mkdtemp(prefix="rsh-p3-trial-"))
        started = time.monotonic()
        try:
            work_copy = trial_root / "workspace"
            _clone_pinned_snapshot(repo_path, str(ident["repo_snapshot"]), work_copy)
            assert_separated(work_copy, workspace_bundle.trust.root)
            trial_rsh_home, trial_home, patch_path, export_info = _prepare_trial_rsh_home(
                trial_root=trial_root,
                work_copy=work_copy,
                workspace_id=workspace_bundle.workspace_id,
                policy_doc=policy_doc,
                entry_profile=entry_profile,
                provider_base_url=provider_base_url,
                provider_model=provider_model,
                reasoning=str(ident["reasoning"]),
            )

            if trial_runner_fn is not None:
                outcome = trial_runner_fn(work_copy, policy_doc, ident)
                timed_out = bool(outcome.get("timed_out", False))
                rc = int(outcome.get("rc", 0 if not timed_out else -1))
                answer_text = str(outcome.get("stdout", ""))
                error_msg = str(outcome.get("error", ""))
                model_actual = str(outcome.get("model", model_actual))
                tokens = int(outcome["tokens"]) if outcome.get("tokens") is not None else None
                policy_applied = outcome.get("policy_applied") or {
                    "generationId": export_info["generation"],
                    "policyDigest": export_info["policyDigest"],
                    "manifestDigest": export_info["manifestDigest"],
                }
                tool_calls = list(outcome.get("tool_calls", []))
                transcript = str(outcome.get("transcript", ""))
            else:
                if provider_model != ident["model"] or ident["runtime"] != runtime_label():
                    raise TrialError("launch model or runtime does not match the registered trial")
                node_exe, dsh_entry, build = _measure_rsh_build(repo_root, built_bin)
                if build != checklist.get("rsh_build"):
                    raise TrialError("launch build does not match the registered RSH and Node build")
                env = {
                    "PATH": "/usr/bin:/bin",
                    "HOME": str(trial_home),
                    "RSH_HOME": str(trial_rsh_home),
                    "DEEPSEEK_API_KEY": "offline-model-placeholder",
                    "RSH_TELEMETRY_DISABLED": "1",
                }
                sandbox = {
                    "trial_home": trial_home,
                    "rsh_home": trial_rsh_home,
                    "patch_path": patch_path,
                    "repo_root": repo_root.resolve(),
                    "runtime_executable": node_exe,
                    "endpoint": provider_base_url,
                    "protected": protected,
                }
                sdk_delivery = None
                if entry_profile == "native-headless":
                    cmd = [
                        str(node_exe),
                        str(dsh_entry),
                        "--profile",
                        "native-headless",
                        "--patch",
                        str(patch_path),
                        str(snapshot["prompt"]),
                    ]
                    rc, answer_text, stderr_text, timed_out = run_candidate(
                        cmd=cmd,
                        workspace=work_copy,
                        env=env,
                        timeout_s=float(budget_s),
                        **sandbox,
                    )
                else:
                    cmd = [
                        str(node_exe),
                        str(dsh_entry),
                        "--profile",
                        "native-sdk",
                        "--patch",
                        str(patch_path),
                    ]
                    rc, answer_text, stderr_text, timed_out, sdk_delivery = _run_dsh_sdk_confined(
                        cmd=cmd,
                        cwd=work_copy,
                        env=env,
                        sandbox=sandbox,
                        timeout_s=float(budget_s),
                        provider_id="deepseek-official",
                        model_id=provider_model,
                        reasoning=str(ident["reasoning"]),
                        prompt_text=str(snapshot["prompt"]),
                    )
                confined = True
                error_msg = (stderr_text or answer_text).strip() if rc else ""
                if rc and not error_msg:
                    error_msg = f"dsh exit {rc}: {canonical(_read_trial_session(trial_rsh_home).endings)}"
                if rc == 0 and not timed_out:
                    if _measure_rsh_build(repo_root, built_bin)[2] != build:
                        raise TrialError("RSH or Node build changed during the trial")
                    observed_facts, tool_calls = _verified_trial_facts(
                        trial_rsh_home, workspace_bundle.workspace_id, ident, export_info,
                        answer=answer_text, sdk_delivery=sdk_delivery,
                    )
                    observed_facts.update(
                        provider_endpoint_sha256=sha256_canonical(provider_base_url),
                        runtime=runtime_label(), environment=RSH_OFFLINE_ENVIRONMENT,
                        permissions="workspace-only", seed="unseeded",
                        build=build,
                    )
                    policy_applied = observed_facts["policy"]
                    model_actual = observed_facts["route"]["model"]
                    tokens = observed_facts["usage"]["total_tokens"]
                transcript = answer_text

            seconds_ms = int(round((time.monotonic() - started) * 1000))
            patch_bytes = _capture_immutable_patch(work_copy)

            if timed_out:
                status = "timeout"
            elif model_actual and ident["model"] not in ("", "unspecified") and model_actual != ident["model"]:
                status = "model_mismatch"
            elif rc != 0:
                status = "error"
            elif not answer_text.strip() and not patch_bytes:
                status = "empty"
            else:
                status = "finished"
                error_msg = ""
        except ConfineError as exc:
            raise TrialError(f"candidate confinement refused the run: {exc}") from exc
        finally:
            shutil.rmtree(trial_root, ignore_errors=True)

        attempts.append({"n": attempt, "status": status, "error": error_msg[:400]})
        if status == "finished":
            break

    partial = (
        workspace_bundle.runs_root
        / "runs"
        / ".partial"
        / f"{ident['binding_digest']}-{os.getpid()}-{time.time_ns()}"
    )
    partial.mkdir(parents=True, exist_ok=True)
    answer_bytes = answer_text.encode("utf-8")
    (partial / "answer.txt").write_bytes(answer_bytes)
    (partial / "patch.diff").write_bytes(patch_bytes)
    (partial / "trajectory.md").write_text(transcript, encoding="utf-8", newline="\n")
    meta = {
        "binding_digest": ident["binding_digest"],
        "task": ident["task_id"],
        "status": status,
        "model": model_actual,
        "error": error_msg[:400],
        "seconds_ms": seconds_ms,
        "tokens": tokens,
        "identity": ident,
    }
    _atomic_text(partial / "meta.json", json.dumps(meta, indent=2, sort_keys=True))
    receipt: dict[str, Any] = {
        "contract": "ExecutionReceipt",
        "format_version": FORMAT_VERSION,
        "signer": "execution",
        "identity": ident,
        "checklist_sha256": checklist_sha256,
        "status": status,
        "answer_sha256": hashlib.sha256(answer_bytes).hexdigest(),
        "answer_bytes": len(answer_bytes),
        "patch_sha256": hashlib.sha256(patch_bytes).hexdigest(),
        "patch_bytes": len(patch_bytes),
        "attempts": attempts,
        "model_actual": model_actual,
        "seconds_ms": seconds_ms,
        "tokens": tokens,
        "tool_calls": tool_calls,
        "rsh_entry": entry_profile,
        "policy_applied": policy_applied,
        "observed_facts": observed_facts,
        "error": error_msg[:400],
        "channel": "independent-controlled" if confined else "research",
        "synthetic": not confined,
        "isolation": "bubblewrap-user-mount-network" if confined else "process",
    }
    receipt["signature"] = workspace_bundle.trust.sign("execution", receipt)
    _atomic_text(partial / "execution.json", canonical(receipt))

    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        grave = dest.parent / ".rejected" / f"{dest.name}-{time.time_ns()}"
        grave.parent.mkdir(parents=True, exist_ok=True)
        os.rename(dest, grave)
    os.rename(partial, dest)
    return dest


def run_rsh_batch(
    workspace_bundle: RshP3Workspace,
    batch: Mapping[str, Any],
    *,
    policies_by_side: Mapping[str, Mapping[str, Any]],
    budget: int,
    provider_base_url: str = "",
    provider_model: str = "deepseek-flash",
    repo_root: Path = DEFAULT_REPO_ROOT,
    built_bin: Path | None = None,
    trial_runner_fn: Callable[[Path, Mapping[str, Any], Mapping[str, Any]], dict[str, Any]]
    | None = None,
) -> list[dict[str, Any]]:
    """Run every trial listed in the persisted signed ``TrialBatch``."""
    batch_id = str(batch.get("batch_id") or "")
    persisted = _load_rsh_checklist(workspace_bundle.ledger, workspace_bundle.trust, batch_id)
    _verify_rsh_sources(persisted, now_utc=_utc_now(), workspace_id=workspace_bundle.workspace_id)
    if [row.get("binding_digest") for row in persisted["trials"]] != [
        row.get("binding_digest") for row in batch.get("trials") or []
    ]:
        raise TrialError("run_rsh_batch follows the persisted checklist, not a replacement list")
    signed_retry = int(persisted.get("retry_limit") or 0)
    if int(batch.get("retry_limit") or 0) != signed_retry:
        raise TrialError("run_rsh_batch follows the persisted retry limit, not a replacement")
    snaps = _snapshot_index(persisted)
    checklist_sha256 = sha256_canonical(persisted)
    rows: list[dict[str, Any]] = []
    for ident in persisted["trials"]:
        ident = check_rsh_identity(ident)
        if int(budget) != int(ident["budget"]):
            raise TrialError("run_rsh_batch follows the persisted budget, not a caller timeout")
        side = str(ident["side"])
        try:
            dest = execute_rsh_trial(
                workspace_bundle,
                ident=ident,
                snapshot=snaps[str(ident["task_id"])],
                policy_doc=policies_by_side[side],
                checklist_sha256=checklist_sha256,
                retry_limit=signed_retry,
                provider_base_url=provider_base_url,
                provider_model=provider_model,
                repo_root=repo_root,
                built_bin=built_bin,
                trial_runner_fn=trial_runner_fn,
            )
            rows.append(
                {
                    "identity": ident,
                    "dest": dest,
                    "state": inspect_rsh_run(dest, ident, workspace_bundle.trust),
                }
            )
        except TrialError:
            raise
        except Exception as exc:
            rows.append(
                {
                    "identity": ident,
                    "dest": None,
                    "state": "error",
                    "error": f"{type(exc).__name__}: {exc}",
                }
            )
    return rows


def _is_isolated_rsh_execution(receipt: Mapping[str, Any]) -> bool:
    return (
        receipt.get("channel") == "independent-controlled"
        and receipt.get("synthetic") is False
        and receipt.get("isolation") == "bubblewrap-user-mount-network"
        and isinstance(receipt.get("observed_facts"), dict)
    )


def _sign_score(trust: Trust, payload: dict[str, Any]) -> dict[str, Any]:
    body = {key: value for key, value in payload.items() if key not in ("signature", "score_sha256")}
    body["score_sha256"] = sha256_canonical(body)
    body["signature"] = trust.sign("scorer", body)
    return body


def score_rsh_trial(
    workspace_bundle: RshP3Workspace,
    *,
    ident: Mapping[str, Any],
    snapshot: Mapping[str, Any],
    receipt: Mapping[str, Any],
    execution_sha256: str,
    answer_bytes: bytes,
    patch_bytes: bytes,
    oracle_evaluator: Callable[[Path, Mapping[str, Any], Mapping[str, Any], bytes], dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    """Replay ``patch_bytes`` on a fresh copy and grade against hidden assertions in ``oracle_root``.

    If ``oracle_evaluator`` returns ``None``, raises, or the receipt is non-finished
    or mismatched, returns a failed ``ScoreReceipt`` with ``scoreable=False``.
    """
    ident = check_rsh_identity(ident)
    _assert_rsh_snapshot(ident, snapshot)
    if oracle_evaluator is None and _is_isolated_rsh_execution(receipt):
        checklist = _load_rsh_checklist(workspace_bundle.ledger, workspace_bundle.trust, ident["batch_id"])
        if (
            receipt.get("checklist_sha256") != sha256_canonical(checklist)
            or ident not in checklist["trials"]
            or snapshot != _snapshot_index(checklist).get(ident["task_id"])
        ):
            raise TrialError("isolated score requires the registered trial and assertion")
    scorer_view = _scorer_view(workspace_bundle.trust)
    scorer_trust = Trust(scorer_view)
    base: dict[str, Any] = {
        "contract": "ScoreReceipt",
        "format_version": FORMAT_VERSION,
        "signer": "scorer",
        "scorer_version": RSH_SCORER_VERSION,
        "binding_digest": str(ident.get("binding_digest") or ""),
        "execution_sha256": execution_sha256,
        "answer_sha256": hashlib.sha256(answer_bytes).hexdigest(),
        "patch_sha256": hashlib.sha256(patch_bytes).hexdigest(),
        "batch_id": str(ident.get("batch_id") or ""),
        "tree_sha256": str(ident.get("tree_sha256") or ""),
        "task_id": str(ident.get("task_id") or ""),
        "assertion_sha256": snapshot["assertion_version"],
        "scoreable": False,
        "passed": False,
        "value_ok": False,
        "shape": "rejected",
        "status": str(receipt.get("status") or "rejected"),
        "hidden": True,
        "synthetic": oracle_evaluator is not None or not _is_isolated_rsh_execution(receipt),
        "scoring_source": "research",
    }
    fresh_root = Path(tempfile.mkdtemp(prefix="rsh-p3-score-"))
    try:
        if (
            receipt.get("contract") != "ExecutionReceipt"
            or not verify_signature(workspace_bundle.trust, "execution", receipt)
            or receipt.get("identity") != ident
        ):
            base["status"] = "bad-execution"
            return _sign_score(scorer_trust, base)

        if (
            base["answer_sha256"] != receipt.get("answer_sha256")
            or len(answer_bytes) != receipt.get("answer_bytes")
            or base["patch_sha256"] != receipt.get("patch_sha256")
            or len(patch_bytes) != receipt.get("patch_bytes")
        ):
            base["status"] = "checksum"
            return _sign_score(scorer_trust, base)

        if receipt.get("status") != "finished":
            base["status"] = str(receipt.get("status") or "error")
            return _sign_score(scorer_trust, base)

        oracle_path = workspace_bundle.oracle_root / f"{snapshot['assertion_name']}.json"
        assert_no_symlink(oracle_path)
        if not oracle_path.is_file():
            base["status"] = "missing-oracle"
            return _sign_score(scorer_trust, base)
        oracle_bytes = oracle_path.read_bytes()
        if hashlib.sha256(oracle_bytes).hexdigest() != snapshot.get("assertion_version"):
            base["status"] = "oracle-mismatch"
            return _sign_score(scorer_trust, base)
        oracle_doc = json.loads(oracle_bytes.decode("utf-8"))

        fresh_work = fresh_root / "workspace"
        _clone_pinned_snapshot(Path(str(snapshot["repo_path"])), str(snapshot["repo_snapshot"]), fresh_work)
        if patch_bytes:
            apply_proc = subprocess.run(
                ["git", "-C", str(fresh_work), "apply", "--binary", "-"],
                env=_GIT_ENV,
                input=patch_bytes,
                capture_output=True,
                check=False,
            )
            if apply_proc.returncode != 0:
                base["status"] = "patch-apply-failed"
                return _sign_score(scorer_trust, base)

        try:
            if oracle_evaluator is None:
                observation = observe_behavior(
                    fresh_work, timeout_s=int(ident["budget"]),
                    protected=(workspace_bundle.root, Path(snapshot["repo_path"])),
                    behavior_file=snapshot["behavior_file"],
                )
                passed = observation == oracle_doc
                verdict = {"passed": passed, "value_ok": passed, "shape": "passed" if passed else "failed"}
                base["scoring_source"] = "isolated-behavior-observation"
                base["observation_sha256"] = sha256_canonical(observation)
            else:
                verdict = oracle_evaluator(fresh_work, snapshot, oracle_doc, answer_bytes)
        except Exception:
            base["status"] = "scorer-failed"
            return _sign_score(scorer_trust, base)

        if verdict is None or not isinstance(verdict, Mapping):
            base["status"] = "scorer-failed"
            return _sign_score(scorer_trust, base)

        base.update(
            scoreable=True,
            passed=bool(verdict.get("passed", False)),
            value_ok=bool(verdict.get("value_ok", verdict.get("passed", False))),
            shape=str(verdict.get("shape") or ("passed" if verdict.get("passed") else "failed")),
            status="finished",
        )
        return _sign_score(scorer_trust, base)
    finally:
        shutil.rmtree(fresh_root, ignore_errors=True)
        shutil.rmtree(scorer_view, ignore_errors=True)


def score_rsh_batch(
    workspace_bundle: RshP3Workspace,
    batch: Mapping[str, Any],
    *,
    oracle_evaluator: Callable[[Path, Mapping[str, Any], Mapping[str, Any], bytes], dict[str, Any] | None] | None = None,
) -> list[dict[str, Any]]:
    """Score every trial in a persisted ``TrialBatch`` on independent fresh copies."""
    batch_id = str(batch.get("batch_id") or "")
    persisted = _load_rsh_checklist(workspace_bundle.ledger, workspace_bundle.trust, batch_id)
    assert_cas_parent(workspace_bundle.cas_store, batch)
    assert_partition(list(persisted["trials"]))
    snaps = _snapshot_index(persisted)
    scores: list[dict[str, Any]] = []
    for ident in persisted["trials"]:
        ident = check_rsh_identity(ident)
        snap = snaps[str(ident["task_id"])]
        _assert_rsh_snapshot(ident, snap)
        dest = run_dir(workspace_bundle.runs_root, ident)
        exec_path = dest / "execution.json"
        ans_path = dest / "answer.txt"
        patch_path = dest / "patch.diff"
        if inspect_rsh_run(dest, ident, workspace_bundle.trust) not in ("resume", "terminal"):
            score = {
                "contract": "ScoreReceipt",
                "format_version": FORMAT_VERSION,
                "signer": "scorer",
                "scorer_version": RSH_SCORER_VERSION,
                "binding_digest": ident["binding_digest"],
                "execution_sha256": "",
                "answer_sha256": hashlib.sha256(b"").hexdigest(),
                "patch_sha256": hashlib.sha256(b"").hexdigest(),
                "batch_id": batch_id,
                "tree_sha256": ident["tree_sha256"],
                "task_id": ident["task_id"],
                "scoreable": False,
                "passed": False,
                "value_ok": False,
                "shape": "rejected",
                "status": "missing",
                "signature": "",
            }
            _atomic_text(
                workspace_bundle.ledger.diagnostic_path(ident["binding_digest"]),
                canonical(score),
            )
            scores.append(score)
            continue
        raw_exec = exec_path.read_bytes()
        receipt = json.loads(raw_exec.decode("utf-8"))
        if raw_exec != canonical(receipt).encode("utf-8"):
            raise TrialError("execution receipt file is not canonical bytes")
        if receipt.get("checklist_sha256") != sha256_canonical(persisted):
            raise TrialError("execution credential is not bound to the registered checklist")
        if _attempts_exceed_signed_retry(receipt, int(persisted.get("retry_limit") or 0)):
            raise TrialError("sealed receipt attempts exceed the signed retry limit")
        score = score_rsh_trial(
            workspace_bundle,
            ident=ident,
            snapshot=snap,
            receipt=receipt,
            execution_sha256=hashlib.sha256(raw_exec).hexdigest(),
            answer_bytes=ans_path.read_bytes(),
            patch_bytes=patch_path.read_bytes(),
            oracle_evaluator=oracle_evaluator,
        )
        score_path = workspace_bundle.ledger.diagnostic_path if score["synthetic"] else workspace_bundle.ledger.score_path
        _atomic_text(score_path(ident["binding_digest"]), canonical(score))
        scores.append(score)
    return scores


def collect_rsh_patch(
    cas_store: Store,
    *,
    parent_id: str,
    candidate_policy: Mapping[str, Any],
    ledger: Ledger,
    batch_id: str,
) -> dict[str, Any]:
    """Record the Stage-1 policy diff outside the trial."""
    parent_doc = parse_rsh_policy_tree(cas_store.tree_of(parent_id))
    record = _policy_patch_record(parent_doc, validate_rsh_policy_doc(candidate_policy))
    _atomic_text(ledger.patch_path(batch_id), canonical(record))
    return record


def _policy_patch_record(parent_doc: Mapping[str, Any], cand_doc: Mapping[str, Any]) -> dict[str, Any]:
    changed = [field for field in POLICY_FIELDS if parent_doc.get(field) != cand_doc.get(field)]
    summary = {
        "added": [field for field in changed if field not in parent_doc],
        "removed": [field for field in changed if field not in cand_doc],
        "modified": [field for field in changed if field in parent_doc and field in cand_doc],
    }
    return {
        "contract": "PatchCollection",
        "format_version": FORMAT_VERSION,
        "digest": sha256_canonical(summary),
        "summary": summary,
    }


def authorize_rsh_execution(
    ledger: Ledger, trust: Trust, batch: Mapping[str, Any], runs_root: Path
) -> dict[str, Any]:
    """Sign execution artifacts outside the trial after checking checklist binding."""
    batch_id = str(batch.get("batch_id") or "")
    registered = _load_rsh_checklist(ledger, trust, batch_id)
    if registered.get("candidate_sha256") != batch.get("candidate_sha256"):
        raise TrialError("execution authorization is not the registered batch")
    checklist_sha = sha256_canonical(registered)
    rows: list[dict[str, str]] = []
    for ident in registered["trials"]:
        frozen = check_rsh_identity(ident)
        dest = run_dir(runs_root, frozen)
        exec_path = dest / "execution.json"
        ans_path = dest / "answer.txt"
        patch_path = dest / "patch.diff"
        if not exec_path.is_file() or not ans_path.is_file() or not patch_path.is_file():
            raise TrialError("execution authorization needs sealed artifacts")
        raw_exec = exec_path.read_bytes()
        receipt = json.loads(raw_exec.decode("utf-8"))
        if raw_exec != canonical(receipt).encode("utf-8") or not verify_signature(
            trust, "execution", receipt
        ):
            raise TrialError("execution receipt is invalid")
        if receipt.get("checklist_sha256") != checklist_sha:
            raise TrialError("execution credential is not bound to the registered checklist")
        if receipt.get("identity") != frozen or not _is_isolated_rsh_execution(receipt):
            raise TrialError("execution authorization requires independently isolated product runs")
        rows.append(
            {
                "binding_digest": frozen["binding_digest"],
                "execution_sha256": hashlib.sha256(raw_exec).hexdigest(),
                "answer_sha256": hashlib.sha256(ans_path.read_bytes()).hexdigest(),
                "patch_sha256": hashlib.sha256(patch_path.read_bytes()).hexdigest(),
            }
        )
    body = {
        "contract": "ExecutionAuthorization",
        "format_version": FORMAT_VERSION,
        "batch_id": batch_id,
        "candidate_sha256": registered["candidate_sha256"],
        "checklist_sha256": checklist_sha,
        "trials": rows,
        "signer": "execution",
    }
    body["signature"] = trust.sign("execution", body)
    _atomic_text(ledger.authorization_path(batch_id), canonical(body))
    return body


def issue_rsh_adoption_approval(
    ledger: Ledger,
    trust: Trust,
    batch: Mapping[str, Any],
    *,
    operator_id: str,
    approval_id: str | None = None,
    issued_at: str | None = None,
) -> dict[str, Any]:
    """Issue a single-use manual approval bound to one registered batch and candidate digest."""
    if not operator_id or not operator_id.strip():
        raise AdoptionError("manual adoption approval requires a non-empty operator_id")
    batch_id = str(batch.get("batch_id") or "")
    registered = _load_rsh_checklist(ledger, trust, batch_id)
    caller = {key: value for key, value in batch.items() if key != "signature"}
    signed = {key: value for key, value in registered.items() if key != "signature"}
    if caller != signed:
        raise AdoptionError("adoption approval is not the registered batch")
    body = {
        "contract": "AdoptionApproval",
        "format_version": FORMAT_VERSION,
        "batch_id": batch_id,
        "candidate_sha256": registered["candidate_sha256"],
        "batch_sha256": sha256_canonical(registered),
        "approval_id": approval_id or f"appr_{uuid.uuid4().hex[:16]}",
        "approver_id": operator_id.strip(),
        "approver_mode": "manual",
        "issued_at": issued_at or _utc_now(),
        "signer": "orchestrator",
    }
    body["signature"] = trust.sign("orchestrator", body)
    _atomic_text(ledger.approval_path(batch_id), canonical(body))
    return body


def _consumed_approval_paths(ledger: Ledger, approval_sha256: str, approval_id: str) -> tuple[Path, Path]:
    base = ledger.root / "consumed_approvals"
    safe_id = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in approval_id)
    return base / f"{approval_sha256}.json", base / f"id-{safe_id}.json"


def _publication_path(bundle: RshP3Workspace) -> Path:
    return bundle.ledger.root / "pending-rsh-publication.json"


def _read_export_pointer(bundle: RshP3Workspace) -> dict:
    current = read_stable_ref(bundle.export_root, public_pem=bundle.public_pem, key_id=bundle.key_id)
    if current is None:
        raise ExportError("export root has no existing stable ref")
    return current


def _recover_publication(bundle: RshP3Workspace) -> None:
    """Reconcile a prepared test-store move to the signed export commit point under the stable lock."""
    path = _publication_path(bundle)
    if not path.exists():
        return
    journal = _canonical_file(path)
    if journal is None or not verify_signature(bundle.trust, "orchestrator", journal):
        raise AdoptionError("Stage-3 publication journal does not verify")
    with _publish_lock(bundle.export_root):
        _reconcile_publication(bundle, journal)
    path.unlink()
    _sync_directory(path.parent)


def _reconcile_publication(bundle: RshP3Workspace, journal: Mapping[str, Any]) -> None:
    export = _read_export_pointer(bundle)
    if export["revision"] == journal["previous_revision"] and export["generation"] == journal["previous"]:
        committed = False
    elif export["revision"] == journal["revision"] and export["generation"] == journal["target"]:
        committed = True
    else:
        raise AdoptionError("signed export pointer does not match the pending Stage-3 publication")
    generation = journal["target"] if committed else journal["previous"]
    if committed:
        verify_store(bundle.export_root, bundle.public_key_path)
        if journal["verdict_id"] is not None:
            manifest = _read_json(bundle.export_root / "generations" / generation / "manifest.v1.json")
            if manifest is None or manifest["verification"]["verdictId"] != journal["verdict_id"]:
                raise AdoptionError("published generation does not match the pending Stage-3 decision")
        _sync_directory(bundle.export_root / "refs")
    ref = bundle.cas_store.get_ref("stable")
    if not committed or ref is None or ref.generation != generation:
        bundle.cas_store.set_ref("stable", generation, by="p3-recovery", reason="reconcile signed export")
    _sync_directory(bundle.cas_store.refs_dir)
    consumed = journal["consumed"]
    if consumed is not None:
        by_sha, by_id = _consumed_approval_paths(bundle.ledger, consumed["approval_sha256"], consumed["approval_id"])
        payload = canonical(consumed)
        for record_path in (by_sha, by_id):
            if record_path.exists() and record_path.read_text(encoding="utf-8") != payload:
                raise AdoptionError("approval consumption conflicts with the pending publication")
            if committed and not record_path.exists():
                _create_exclusive(record_path, payload)
            elif not committed:
                record_path.unlink(missing_ok=True)
        if by_sha.parent.exists():
            _sync_directory(by_sha.parent)
        if not committed:
            draft = bundle.export_root / "generations" / journal["target"]
            if draft.exists():
                manifest = _read_json(draft / "manifest.v1.json")
                if manifest is None or manifest.get("verification", {}).get("verdictId") != journal["verdict_id"]:
                    raise AdoptionError("unpublished export draft does not match the pending decision")
                shutil.rmtree(draft)
                _sync_directory(draft.parent)
            bundle.cas_store._drop_generation(journal["target"])


def _publish_test_pointer(
    bundle: RshP3Workspace, *, previous: Mapping[str, Any], target: str, by: str, reason: str,
    publish: Callable[[], dict], consumed: dict | None = None, verdict_id: str | None = None,
) -> dict:
    """Prepare CAS and approval consumption, then commit by publishing export stable last."""
    if sys.platform != "linux":
        raise AdoptionError("Stage-3 test publication requires Linux directory durability and locking")
    path = _publication_path(bundle)
    journal = {
        "previous": previous["generation"], "previous_revision": previous["revision"],
        "target": target, "revision": previous["revision"] + 1, "consumed": consumed, "verdict_id": verdict_id,
    }
    journal["signature"] = bundle.trust.sign("orchestrator", journal)
    _create_exclusive(path, canonical(journal))
    _sync_directory(path.parent)
    try:
        bundle.cas_store.set_ref("stable", target, by=by, reason=reason)
        _sync_directory(bundle.cas_store.refs_dir)
        if consumed is not None:
            paths = _consumed_approval_paths(bundle.ledger, consumed["approval_sha256"], consumed["approval_id"])
            for record_path in paths:
                _create_exclusive(record_path, canonical(consumed))
            _sync_directory(paths[0].parent)
        result = publish()
    except Exception:
        export = _read_export_pointer(bundle)
        if export["generation"] != target or export["revision"] != journal["revision"]:
            _recover_publication(bundle)
            raise
        # Once the signed pointer is visible the authoritative publication succeeded.
        manifest = verify_store(bundle.export_root, bundle.public_key_path)
        result = {**manifest, "store": str(bundle.export_root)}
    try:
        _sync_directory(bundle.export_root / "refs")
        _recover_publication(bundle)
    except OSError:
        # The signed pointer committed. The next open can finish journal cleanup.
        result["recoveryPending"] = True
    return result


def _verify_single_use_approval(
    ledger: Ledger,
    trust: Trust,
    registered_batch: Mapping[str, Any],
    approval: object,
    workspace_path: str,
) -> tuple[str, str]:
    if not isinstance(approval, Mapping):
        if isinstance(approval, str) and _approval_is_workspace_mark(workspace_path, approval):
            raise AdoptionError("a workspace mark is not user approval or isolation proof")
        raise AdoptionError("manual adoption requires a signed per-batch AdoptionApproval object")
    if approval.get("contract") != "AdoptionApproval" or approval.get("format_version") != FORMAT_VERSION:
        raise AdoptionError("approval is not a valid AdoptionApproval v1 document")
    if not verify_signature(trust, "orchestrator", approval):
        raise AdoptionError("approval signature does not verify")
    if approval.get("approver_mode") != "manual":
        raise AdoptionError("only explicit manual approvals can adopt a Stage-3 candidate")
    approver_id = str(approval.get("approver_id") or "").strip()
    approval_id = str(approval.get("approval_id") or "").strip()
    if not approver_id or not approval_id:
        raise AdoptionError("approval is missing approver_id or approval_id")
    if approval.get("batch_id") != registered_batch["batch_id"]:
        raise AdoptionError("approval batch_id does not match this batch")
    if approval.get("candidate_sha256") != registered_batch["candidate_sha256"]:
        raise AdoptionError("approval candidate_sha256 does not match this candidate")
    if approval.get("batch_sha256") != sha256_canonical(dict(registered_batch)):
        raise AdoptionError("approval batch_sha256 does not match the registered batch")
    approval_sha = sha256_canonical(dict(approval))
    by_sha, by_id = _consumed_approval_paths(ledger, approval_sha, approval_id)
    if by_sha.exists() or by_id.exists():
        raise AdoptionError("this AdoptionApproval has already been consumed; request a new approval")
    return approval_sha, approval_id


def _load_and_verify_scores(
    workspace_bundle: RshP3Workspace,
    registered_batch: Mapping[str, Any],
    authorized_trials: object,
    scores: Sequence[Mapping[str, Any]] | None,
) -> list[dict[str, Any]]:
    ledger = workspace_bundle.ledger
    trust = workspace_bundle.trust
    batch_id = str(registered_batch["batch_id"])
    checklist_sha = sha256_canonical(dict(registered_batch))
    snaps = _snapshot_index(registered_batch)

    loaded: list[dict[str, Any]] = []
    expected_authorization: list[dict[str, str]] = []
    provided_by_digest: dict[str, Mapping[str, Any]] = {}
    if scores is not None:
        for item in scores:
            if not isinstance(item, Mapping):
                raise AdoptionError("score entry is not an object")
            require_score_credential(item)
            binding = str(item.get("binding_digest") or "")
            if binding in provided_by_digest:
                raise AdoptionError("duplicate ScoreReceipt for one trial")
            provided_by_digest[binding] = item

    for ident in registered_batch["trials"]:
        ident = check_rsh_identity(ident)
        _assert_rsh_snapshot(ident, snaps[str(ident["task_id"])])
        dest = run_dir(workspace_bundle.runs_root, ident)
        if inspect_rsh_run(dest, ident, trust) not in ("resume", "terminal"):
            raise AdoptionError("trial " + ident["trial_id"] + " has no sealed execution")
        raw_exec = (dest / "execution.json").read_bytes()
        receipt = json.loads(raw_exec.decode("utf-8"))
        if raw_exec != canonical(receipt).encode("utf-8") or not verify_signature(trust, "execution", receipt):
            raise AdoptionError("execution receipt is not canonical signed bytes")
        if receipt.get("checklist_sha256") != checklist_sha:
            raise AdoptionError("execution receipt is not bound to this registered batch")
        if _attempts_exceed_signed_retry(receipt, int(registered_batch.get("retry_limit") or 0)):
            raise AdoptionError("execution attempts exceed signed retry limit")
        if receipt.get("status") != "finished":
            raise AdoptionError(f"trial {ident['trial_id']} did not finish ({receipt.get('status')})")
        if not _is_isolated_rsh_execution(receipt):
            raise AdoptionError(f"trial {ident['trial_id']} has no isolated product execution")
        facts = receipt["observed_facts"]
        if (
            facts.get("provider_endpoint_sha256") != registered_batch.get("provider_endpoint_sha256")
            or facts.get("build") != registered_batch.get("rsh_build")
            or not isinstance(facts.get("build"), dict)
            or facts.get("turn_end") != "completed"
            or not isinstance(facts.get("usage"), dict)
            or receipt.get("tokens") != facts["usage"].get("total_tokens")
            or (ident["entry_profile"] == "native-sdk" and not isinstance(facts.get("sdk_delivery"), dict))
            or any(facts.get(key) != ident[key] for key in ("runtime", "environment", "permissions", "seed", "reasoning"))
            or facts.get("route", {}).get("model") != ident["model"]
        ):
            raise AdoptionError(f"trial {ident['trial_id']} observed controls do not match its registered identity")

        exec_sha = hashlib.sha256(raw_exec).hexdigest()
        ans_sha = hashlib.sha256((dest / "answer.txt").read_bytes()).hexdigest()
        patch_sha = hashlib.sha256((dest / "patch.diff").read_bytes()).hexdigest()

        b_digest = str(ident["binding_digest"])
        expected_authorization.append(
            {
                "binding_digest": b_digest,
                "execution_sha256": exec_sha,
                "answer_sha256": ans_sha,
                "patch_sha256": patch_sha,
            }
        )
        if scores is not None:
            if b_digest not in provided_by_digest:
                raise AdoptionError(f"missing ScoreReceipt for trial {ident['trial_id']}")
            score_obj = dict(provided_by_digest[b_digest])
        else:
            raw_score = ledger.score_path(b_digest)
            parsed_score = _canonical_file(raw_score)
            if parsed_score is None:
                raise AdoptionError(f"missing or non-canonical ScoreReceipt for trial {ident['trial_id']}")
            score_obj = parsed_score

        require_score_credential(score_obj)
        if score_obj.get("scoring_source") != "isolated-behavior-observation":
            raise AdoptionError(f"trial {ident['trial_id']} has no independent isolated score")
        if not verify_signature(trust, "scorer", score_obj):
            raise AdoptionError(f"ScoreReceipt signature invalid for {ident['trial_id']}")
        body = {k: v for k, v in score_obj.items() if k not in ("signature", "score_sha256")}
        if score_obj.get("score_sha256") != sha256_canonical(body):
            raise AdoptionError(f"score_sha256 mismatch for {ident['trial_id']}")
        if (
            score_obj.get("execution_sha256") != exec_sha
            or score_obj.get("answer_sha256") != ans_sha
            or score_obj.get("patch_sha256") != patch_sha
            or score_obj.get("batch_id") != batch_id
            or score_obj.get("tree_sha256") != ident["tree_sha256"]
            or score_obj.get("binding_digest") != b_digest
            or score_obj.get("task_id") != ident["task_id"]
            or score_obj.get("assertion_sha256") != ident["task_output_digest"]
        ):
            raise AdoptionError(f"ScoreReceipt is not bound to execution for {ident['trial_id']}")
        if not score_obj.get("scoreable"):
            raise AdoptionError(
                f"trial {ident['trial_id']} is not scoreable ({score_obj.get('status')})"
            )
        loaded.append(score_obj)
    if authorized_trials != expected_authorization:
        raise AdoptionError("ExecutionAuthorization trial digests do not match the verified trials")
    if scores is not None and len(provided_by_digest) != len(loaded):
        raise AdoptionError("provided ScoreReceipts include a trial outside the batch")
    return loaded


def adopt_rsh_candidate(
    workspace_bundle: RshP3Workspace,
    *,
    private_key: object,
    batch_id: str,
    candidate_policy: Mapping[str, Any],
    approval: object,
    scores: Sequence[Mapping[str, Any]] | None = None,
    candidate_experience: Mapping[str, Any] | None = None,
    workspace_path: str = "",
    note: str = "",
) -> dict[str, Any]:
    """Adopt a validated Stage-3 candidate into an independent test store on explicit approval.

    Refuses production stores (``_trusted_executor_id`` stays ``None``), missing
    or reused approvals, ``ReplayReceipt.v1``, incomplete/unscoreable trials,
    non-improving candidates, and concurrent pointer races.
    """
    cas_store = workspace_bundle.cas_store
    trust = workspace_bundle.trust
    ledger = workspace_bundle.ledger

    with cas_store.ref_lock("stable"):
        cas_store.reread()
        if cas_store.library == "production" or workspace_bundle.export_trust.production:
            raise AdoptionError("production admission is closed for Stage-3 manual adoption")
        _recover_publication(workspace_bundle)

    registered = _load_rsh_checklist(ledger, trust, batch_id)
    cand_doc = validate_rsh_policy_doc(candidate_policy)
    cand_tree = policy_tree_from_doc(cand_doc)
    cand_exp = (
        validate_rsh_experience_doc(candidate_experience)
        if candidate_experience is not None
        else None
    )
    if (
        content_hash(cand_tree) != registered["candidate_digest"]
        or content_sha256(cand_tree) != registered["candidate_sha256"]
    ):
        raise AdoptionError("candidate policy digest does not match the registered batch")
    if sha256_canonical(cand_exp) != registered.get("candidate_experience_sha256"):
        raise AdoptionError("candidate experience digest does not match the registered batch")
    try:
        _verify_rsh_sources(registered, now_utc=_utc_now(), workspace_id=workspace_bundle.workspace_id)
    except TrialError as exc:
        raise AdoptionError(str(exc)) from exc

    assert_cas_parent(cas_store, registered)
    assert_partition(list(registered["trials"]))

    approval_sha, approval_id = _verify_single_use_approval(
        ledger, trust, registered, approval, workspace_path
    )

    patch_doc = _canonical_file(ledger.patch_path(batch_id))
    parent_doc = parse_rsh_policy_tree(cas_store.tree_of(registered["parent_id"]))
    if patch_doc != _policy_patch_record(parent_doc, cand_doc):
        raise AdoptionError("PatchCollection does not match the registered parent and candidate")

    auth_doc = _canonical_file(ledger.authorization_path(batch_id))
    if (
        auth_doc is None
        or auth_doc.get("contract") != "ExecutionAuthorization"
        or not verify_signature(trust, "execution", auth_doc)
        or auth_doc.get("batch_id") != batch_id
        or auth_doc.get("candidate_sha256") != registered["candidate_sha256"]
        or auth_doc.get("checklist_sha256") != sha256_canonical(registered)
    ):
        raise AdoptionError("adoption needs an ExecutionAuthorization bound to this batch")

    verified_scores = _load_and_verify_scores(workspace_bundle, registered, auth_doc.get("trials"), scores)
    train_diff = diff_for(registered, verified_scores, "train")
    promo_diff = diff_for(registered, verified_scores, "promotion")
    expected_train = {
        row["task_id"] for row in registered["trials"] if row["purpose"] == "train"
    }
    expected_promo = {
        row["task_id"] for row in registered["trials"] if row["purpose"] == "promotion"
    }
    if train_diff["shared"] != len(expected_train) or promo_diff["shared"] != len(expected_promo):
        raise AdoptionError("not every registered task has a score on both sides")
    if train_diff["net"] <= 0:
        raise AdoptionError(f"train net {train_diff['net']:+d} does not improve on the parent")
    if promo_diff["net"] < 0:
        raise AdoptionError(f"promotion net {promo_diff['net']:+d} regressed")

    allowed_fields = [field for field in POLICY_FIELDS if field in cand_doc]
    now_iso = _utc_now()
    reason_text = note.strip() or f"Manual Stage-3 adoption for batch {batch_id}"
    decision = {
        "batch_sha256": sha256_canonical(registered),
        "approval_sha256": approval_sha,
        "authorization_sha256": sha256_canonical(auth_doc),
        "patch_collection_sha256": sha256_canonical(patch_doc),
        "score_sha256": [score["score_sha256"] for score in verified_scores],
        "train": train_diff,
        "promotion": promo_diff,
    }
    verdict_id = f"rsh-p3-{sha256_canonical(decision)}"

    with cas_store.ref_lock("stable"):
        cas_store.reread()
        if cas_store.library == "production" or workspace_bundle.export_trust.production:
            raise AdoptionError(
                "production admission is closed until a trusted executor is configured"
            )
        current_cas = cas_store.current("stable")
        if (
            current_cas.id != registered["parent_id"]
            or current_cas.content_hash != registered["parent_digest"]
        ):
            raise ParentMoved(
                f"stable is {current_cas.id} ({current_cas.content_hash}), not compared parent "
                f"{registered['parent_id']} ({registered['parent_digest']}); re-evaluate"
            )
        current_stable = _read_export_pointer(workspace_bundle)
        if current_stable.get("generation") != registered["parent_id"]:
            raise ParentMoved(
                f"export stable is {current_stable.get('generation')}, not compared parent "
                f"{registered['parent_id']}; re-evaluate"
            )
        by_sha, by_id = _consumed_approval_paths(ledger, approval_sha, approval_id)
        if by_sha.exists() or by_id.exists():
            raise AdoptionError("this AdoptionApproval has already been consumed")

        evidence_files = {
            "batch.json": canonical(registered),
            "approval.json": canonical(dict(approval)),  # type: ignore[arg-type]
            "decision.json": canonical(decision),
            "execution-authorization.json": canonical(auth_doc),
            "patch-collection.json": canonical(patch_doc),
            "scores.json": canonical(verified_scores),
            "train.json": canonical(train_diff),
            "promotion.json": canonical(promo_diff),
        }
        new_gen = cas_store.find_by_hash(registered["candidate_digest"])
        if new_gen is None:
            new_gen = cas_store.commit(
                registered["parent_id"], cand_tree, kind="manual", note=reason_text, ref=None, evidence=evidence_files,
            )
        elif (
            (workspace_bundle.export_root / "generations" / new_gen.id).exists()
            or cas_store.tree_of(new_gen.id) != cand_tree
            or any(
                not (path := cas_store.evidence_dir(new_gen.id) / name).is_file()
                or path.read_text(encoding="utf-8") != payload for name, payload in evidence_files.items()
            )
        ):
            raise AdoptionError("candidate tree already exists outside this pending Stage-3 decision")
        next_revision = int(current_stable["revision"]) + 1

        def publish() -> dict:
            return write_policy_export(
                workspace_bundle.export_root,
                private_key=private_key,
                key_id=workspace_bundle.key_id,
                public_pem=workspace_bundle.public_pem,
                workspace_id=workspace_bundle.workspace_id,
                generation_id=new_gen.id,
                policy=cand_doc,
                allowed_fields=allowed_fields,
                revision=next_revision,
                created_at=now_iso,
                reason=reason_text,
                by=str(approval["approver_id"]),  # type: ignore[index]
                kind="manual",
                approver_id=RESTRICTED_TEST_APPROVER,
                approver_mode="manual",
                experience=cand_exp,
                parent_generation_id=current_cas.id,
                parent_manifest_digest=str(current_stable["manifestDigest"]),
                last_usable_generation_id=current_cas.id,
                summary="Restricted test export. Not a production adoption.",
                verdict_id=verdict_id,
                trust=workspace_bundle.export_trust,
            )

        export_res = _publish_test_pointer(
            workspace_bundle,
            previous=current_stable,
            target=new_gen.id,
            by="manual-adopt",
            reason=reason_text,
            publish=publish,
            verdict_id=verdict_id,
            consumed={
                "approval_id": approval_id,
                "approval_sha256": approval_sha,
                "batch_id": batch_id,
                "generation": new_gen.id,
                "consumed_at": now_iso,
            },
        )

    return {
        "generation": new_gen.id,
        "revision": export_res["revision"],
        "manifestDigest": export_res["manifestDigest"],
        "policyDigest": export_res["policyDigest"],
        "export": export_res,
        "train": train_diff,
        "promotion": promo_diff,
        "approval_id": approval_id,
    }


def rollback_rsh_candidate(
    workspace_bundle: RshP3Workspace,
    *,
    private_key: object,
    target_generation_id: str,
    reason: str = "",
    by: str = "rollback",
) -> dict[str, Any]:
    """Roll back the independent test-store pointer and reconcile the CAS copy."""
    cas_store = workspace_bundle.cas_store
    with cas_store.ref_lock("stable"):
        cas_store.reread()
        if cas_store.library == "production" or workspace_bundle.export_trust.production:
            raise AdoptionError("production admission is closed for Stage-3 rollback")
        _recover_publication(workspace_bundle)
        try:
            cas_store._require_intact(target_generation_id)
        except StoreError as exc:
            raise ExportError("rollback target is not an intact CAS generation") from exc
        cas_store._guard_stable_move("stable", target_generation_id, by=by)
        current_stable = _read_export_pointer(workspace_bundle)
        if cas_store.current("stable").id != current_stable["generation"]:
            raise AdoptionError("CAS and export stable pointers disagree")
        rollback_reason = reason or f"rolled back to {target_generation_id}"

        def publish() -> dict:
            return rollback_policy_export(
                workspace_bundle.export_root,
                private_key=private_key,
                key_id=workspace_bundle.key_id,
                public_pem=workspace_bundle.public_pem,
                workspace_id=workspace_bundle.workspace_id,
                target_generation_id=target_generation_id,
                revision=int(current_stable["revision"]) + 1,
                updated_at=_utc_now(),
                reason=rollback_reason,
                by=by,
                require_ancestor=True,
                trust=workspace_bundle.export_trust,
            )

        res = _publish_test_pointer(
            workspace_bundle, previous=current_stable, target=target_generation_id,
            by=by, reason=rollback_reason, publish=publish,
        )
        verified = verify_store(workspace_bundle.export_root, workspace_bundle.public_key_path)
    return {
        "generation": res["generation"],
        "revision": res["revision"],
        "manifestDigest": res["manifestDigest"],
        "policyDigest": res["policyDigest"],
        "verified": verified,
    }


def load_ed25519_private_key_file(path: Path) -> object:
    """Load an Ed25519 PKCS8 private key from a symlink-free operator key file."""
    assert_no_symlink(Path(path))
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives.serialization import load_pem_private_key

    key = load_pem_private_key(Path(path).read_bytes(), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise ExportError("signing key must be an Ed25519 private key")
    return key


def open_rsh_p3_bundle(
    *,
    root: Path,
    workspace_root: Path,
    workspace_id: str,
    public_key_path: Path,
    production: bool = False,
) -> RshP3Workspace:
    """Open an existing Stage-3 workspace bundle from explicit independent paths."""
    root = Path(root)
    cas_root = root / "cas"
    export_root = root / "export"
    ledger_root = root / "ledger"
    trust_root = root / "trust"
    runs_root = root / "runs"
    oracle_root = root / "oracle"
    key_id, pub_pem, _pub = load_public_key_file(Path(public_key_path))
    cas_store = open_store(cas_root, RSH_POLICY_SURFACE)
    export_trust = ExportTrust(
        root=export_root,
        workspace=Path(workspace_root),
        research_store=cas_root,
        production=production,
        public_pem=pub_pem,
        key_id=key_id,
    )
    bundle = RshP3Workspace(
        root=root,
        workspace_id=workspace_id,
        cas_store=cas_store,
        export_root=export_root,
        ledger=Ledger(ledger_root),
        trust=Trust(trust_root),
        runs_root=runs_root,
        oracle_root=oracle_root,
        export_trust=export_trust,
        key_id=key_id,
        public_pem=pub_pem,
        public_key_path=Path(public_key_path),
    )
    if not production and cas_store.library != "production" and _publication_path(bundle).exists():
        with cas_store.ref_lock("stable"):
            _recover_publication(bundle)
    return bundle


__all__ = [
    "RSH_EXECUTION_POLICY",
    "RSH_IDENTITY_FIELDS",
    "RSH_SCORER_VERSION",
    "RSH_TOOLCHAIN",
    "RshP3Error",
    "RshP3Workspace",
    "adopt_rsh_candidate",
    "authorize_rsh_execution",
    "check_rsh_identity",
    "collect_rsh_patch",
    "execute_rsh_trial",
    "freeze_rsh_identity",
    "init_rsh_p3_test_store",
    "issue_rsh_adoption_approval",
    "load_ed25519_private_key_file",
    "open_rsh_p3_bundle",
    "plan_rsh_batch",
    "register_rsh_batch",
    "rollback_rsh_candidate",
    "run_rsh_batch",
    "score_rsh_batch",
    "score_rsh_trial",
]
