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

"""Bind a trial to the candidate that produced it, then adopt only a full batch.

``taskset`` used to treat ``runs/<tag>-<task>/answer.txt`` as a finished run.
The tag does not name the harness, the model, or the batch, so a later
candidate inherited the previous answer and could be promoted without solving
anything. A run is reusable only when a signed receipt matches the whole
identity and the answer bytes still hash to that receipt. Promotion recomputes
the score in another process and moves ``stable`` only while the parent is
still the generation that was compared.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Mapping

from .contracts import (
    FORMAT_VERSION,
    HARNESS_PAYLOAD,
    SCORER_VERSION,
    canonical,
    generation_manifest_document,
    policy_bundle_document,
    sha256_canonical,
)
from .store import Store, StoreError, content_hash, content_sha256

IDENTITY_FIELDS = (
    "format_version",
    "experiment_id",
    "batch_id",
    "purpose",
    "trial_id",
    "side",
    "task_id",
    "task_digest",
    "task_output_digest",
    "task_full_digest",
    "tree_digest",
    "tree_sha256",
    "candidate_digest",
    "parent_id",
    "parent_digest",
    "parent_sha256",
    "repo_snapshot",
    "model",
    "reasoning",
    "proposer_model",
    "runtime",
    "toolchain",
    "environment",
    "permissions",
    "budget",
    "seed",
    "scorer_version",
    "execution_policy",
)

PURPOSES = ("train", "promotion", "blind", "dev")
SIDES = ("baseline", "candidate")
TERMINAL = ("finished", "empty", "error", "timeout", "model_mismatch")
ROLES = ("orchestrator", "execution", "scorer")
CHANNELS = ("research", "independent-controlled")
REFUSED_ISOLATION = frozenset(
    {"workspace-mark", "same-uid", "same-process", "in-process", "uid"}
)
_SAFE_ID = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")


class TrialError(StoreError):
    """A trial record cannot be sealed, resumed, or scored."""


class AdoptionError(StoreError):
    """The batch is not evidence enough to move stable. The pointer stays."""


class ParentMoved(AdoptionError):
    """Stable is no longer the parent this batch was compared against."""


def runtime_label() -> str:
    return f"cpython-{sys.version_info.major}.{sys.version_info.minor}"


def task_input_digest(task_id: str, prompt: str, files: Mapping[str, str]) -> str:
    body = {
        "id": task_id,
        "prompt": prompt,
        "files": {name: files[name] for name in sorted(files)},
    }
    return sha256_canonical(body)


def task_output_digest(expected: str) -> str:
    """Full SHA-256 of the task's declared output, not of a trial answer."""
    return hashlib.sha256(expected.encode("utf-8")).hexdigest()


def task_full_digest(task_id: str, prompt: str, files: Mapping[str, str], expected: str) -> str:
    """Content, inputs, and the declared output in one digest."""
    return sha256_canonical(
        {
            "id": task_id,
            "prompt": prompt,
            "files": {name: files[name] for name in sorted(files)},
            "expected": expected,
        }
    )


def frozen_task_digests(task: object) -> dict[str, str]:
    """Digests of the task object that will actually be written and graded."""
    task_id = str(getattr(task, "id", "") or "")
    prompt = str(getattr(task, "prompt", "") or "")
    files = getattr(task, "files", {}) or {}
    try:
        expected = str(task.expected())  # type: ignore[attr-defined]
    except (AttributeError, KeyError, TypeError, ValueError) as exc:
        raise TrialError(f"task {task_id or '?'} output spec is unreadable: {exc}") from exc
    return {
        "task_digest": task_input_digest(task_id, prompt, files),
        "task_output_digest": task_output_digest(expected),
        "task_full_digest": task_full_digest(task_id, prompt, files, expected),
    }


def assert_frozen_task(
    ident: Mapping,
    task: object,
    *,
    answer: bytes | None = None,
    receipt: Mapping | None = None,
) -> None:
    """The live task bytes must still be the frozen content, inputs, and output spec.

    Registration checks the declared output. Scoring and adoption also check the
    sealed answer bytes against the execution receipt.
    """
    if str(getattr(task, "id", "") or "") != ident.get("task_id"):
        raise TrialError(
            "task "
            + str(getattr(task, "id", "") or "")
            + " is not trial task "
            + str(ident.get("task_id") or "")
        )
    live = frozen_task_digests(task)
    if ident.get("task_digest") != live["task_digest"]:
        raise TrialError(f"task {ident.get('task_id')} inputs do not match the frozen digest")
    if ident.get("task_output_digest") != live["task_output_digest"]:
        raise TrialError(f"task {ident.get('task_id')} output spec does not match the frozen digest")
    if ident.get("task_full_digest") != live["task_full_digest"]:
        raise TrialError(f"task {ident.get('task_id')} full digest does not match the frozen task")
    if answer is None and receipt is None:
        return
    if not isinstance(receipt, Mapping):
        raise TrialError("sealed output needs its execution receipt")
    got = hashlib.sha256(answer or b"").hexdigest()
    if got != receipt.get("answer_sha256") or len(answer or b"") != receipt.get("answer_bytes"):
        raise TrialError("trial output does not match the sealed receipt")
    embedded = receipt.get("identity")
    if isinstance(embedded, Mapping) and embedded.get("task_id") not in (None, ident.get("task_id")):
        raise TrialError("receipt task does not match the frozen trial")


def _snapshot_from_task(task: object) -> dict:
    """Prompt, files, and expected output captured from one task object."""
    task_id = str(getattr(task, "id", "") or "")
    files = getattr(task, "files", {}) or {}
    if not isinstance(files, Mapping):
        raise TrialError(f"task {task_id or '?'} files are not a map")
    try:
        expected = str(task.expected())  # type: ignore[attr-defined]
    except (AttributeError, KeyError, TypeError, ValueError) as exc:
        raise TrialError(f"task {task_id or '?'} output spec is unreadable: {exc}") from exc
    return {
        "id": task_id,
        "prompt": str(getattr(task, "prompt", "") or ""),
        "files": {str(name): str(files[name]) for name in sorted(files)},
        "expected": expected,
    }


def _snapshot_index(batch: Mapping) -> dict[str, dict]:
    raw = batch.get("task_snapshots")
    if not isinstance(raw, list) or not raw:
        raise TrialError("registered batch has no frozen task snapshot")
    found: dict[str, dict] = {}
    for item in raw:
        if not isinstance(item, dict):
            raise TrialError("frozen task snapshot is incomplete")
        task_id = str(item.get("id") or "")
        files = item.get("files")
        prompt = item.get("prompt")
        expected = item.get("expected")
        if (
            not task_id
            or task_id in found
            or not isinstance(files, Mapping)
            or not isinstance(prompt, str)
            or not isinstance(expected, str)
        ):
            raise TrialError("frozen task snapshot is incomplete")
        found[task_id] = {
            "id": task_id,
            "prompt": prompt,
            "files": {str(name): str(files[name]) for name in sorted(files)},
            "expected": expected,
        }
    return found


def _snapshot_for(batch: Mapping, ident: Mapping) -> dict:
    task_id = str(ident.get("task_id") or "")
    snapshot = _snapshot_index(batch).get(task_id)
    if snapshot is None:
        raise TrialError(f"registered batch has no frozen snapshot for {task_id}")
    return snapshot


def _assert_snapshot(ident: Mapping, snapshot: Mapping) -> None:
    """The snapshot bytes must be the digests frozen on this trial."""
    if str(snapshot.get("id") or "") != str(ident.get("task_id") or ""):
        raise TrialError("frozen snapshot is for another task")
    files = snapshot.get("files")
    prompt = snapshot.get("prompt")
    expected = snapshot.get("expected")
    if not isinstance(files, Mapping) or not isinstance(prompt, str) or not isinstance(expected, str):
        raise TrialError("frozen task snapshot is incomplete")
    task_id = str(ident.get("task_id") or "")
    if ident.get("task_digest") != task_input_digest(task_id, prompt, files):
        raise TrialError(f"task {task_id} inputs do not match the frozen digest")
    if ident.get("task_output_digest") != task_output_digest(expected):
        raise TrialError(f"task {task_id} output spec does not match the frozen digest")
    if ident.get("task_full_digest") != task_full_digest(task_id, prompt, files, expected):
        raise TrialError(f"task {task_id} full digest does not match the frozen task")


def assert_partition(trials: list) -> None:
    """One task id belongs to one purpose. Train, promotion, and blind do not share it."""
    owners: dict[str, str] = {}
    for ident in trials:
        task_id = str(ident.get("task_id") or "")
        purpose = str(ident.get("purpose") or "")
        previous = owners.get(task_id)
        if previous is not None and previous != purpose:
            raise TrialError(f"task {task_id} crosses partitions {previous} and {purpose}")
        owners[task_id] = purpose


def assert_cas_parent(store: Store, batch: Mapping) -> None:
    """The baseline named by the batch must be the parent generation's real tree."""
    parent_id = str(batch.get("parent_id") or "")
    if not parent_id:
        raise TrialError("the batch has no CAS parent")
    try:
        parent = store.get(parent_id)
        tree = store.tree_of(parent_id)
    except StoreError as exc:
        raise TrialError(f"baseline parent {parent_id} is not in the store") from exc
    full = content_sha256(tree)
    if parent.content_hash != batch.get("parent_digest") or full != batch.get("parent_sha256"):
        raise TrialError(
            f"parent {parent_id} is not the CAS tree "
            f"({parent.content_hash}/{full}); the batch names "
            f"{batch.get('parent_digest')}/{batch.get('parent_sha256')}"
        )
    if batch.get("baseline_digest") != parent.content_hash or batch.get("baseline_sha256") != full:
        raise TrialError("baseline is not the CAS parent")
    for ident in batch.get("trials") or []:
        if (
            ident.get("parent_id") != parent_id
            or ident.get("parent_digest") != parent.content_hash
            or ident.get("parent_sha256") != full
        ):
            raise TrialError("trial " + str(ident.get("trial_id")) + " does not name the CAS parent")
        if ident.get("side") == "baseline" and (
            ident.get("tree_digest") != parent.content_hash or ident.get("tree_sha256") != full
        ):
            raise TrialError("baseline trial is not bound to the CAS parent")


def freeze_identity(fields: Mapping) -> dict:
    missing = [key for key in IDENTITY_FIELDS if key not in fields]
    if missing:
        raise TrialError("identity missing " + ", ".join(missing))
    body = {key: fields[key] for key in IDENTITY_FIELDS}
    if body["format_version"] != FORMAT_VERSION:
        raise TrialError(f"identity format {body['format_version']} is not {FORMAT_VERSION}")
    if body["purpose"] not in PURPOSES:
        raise TrialError(f"unknown purpose {body['purpose']!r}")
    if body["side"] not in SIDES:
        raise TrialError(f"unknown side {body['side']!r}")
    if body["scorer_version"] != SCORER_VERSION:
        raise TrialError("scorer version is not " + SCORER_VERSION)
    _hex64(body["tree_sha256"], "tree_sha256")
    _hex64(body["task_digest"], "task_digest")
    _hex64(body["task_output_digest"], "task_output_digest")
    _hex64(body["task_full_digest"], "task_full_digest")
    if body["parent_id"]:
        _hex64(body["parent_sha256"], "parent_sha256")
    elif body["parent_sha256"] != "":
        raise TrialError("an unbound parent has an empty parent_sha256")
    digest = sha256_canonical(body)
    sealed = dict(body)
    sealed["binding_digest"] = digest
    return sealed


def _hex64(value: object, label: str) -> None:
    if (
        not isinstance(value, str)
        or len(value) != 64
        or any(ch not in "0123456789abcdef" for ch in value)
    ):
        raise TrialError(f"{label} is not 64 lowercase hex characters")


def check_identity(identity: Mapping) -> dict:
    frozen = freeze_identity(identity)
    if frozen["binding_digest"] != identity.get("binding_digest"):
        raise TrialError("binding digest does not match the trial fields")
    return frozen


class Trust:
    """Role keys kept outside the candidate workspace."""

    def __init__(self, root: Path | str) -> None:
        self.root = Path(root)

    @classmethod
    def open(cls, root: Path | str) -> Trust:
        path = Path(root)
        path.mkdir(parents=True, exist_ok=True)
        os.chmod(path, 0o700)
        trust = cls(path)
        for role in ROLES:
            key = path / f"{role}.key"
            if not key.is_file():
                key.write_bytes(os.urandom(32))
            os.chmod(key, 0o600)
        roles = path / "roles.json"
        if not roles.is_file():
            _atomic_text(
                roles,
                json.dumps({"format_version": FORMAT_VERSION, "roles": list(ROLES)}, indent=2),
            )
        return trust

    def roles(self) -> list[str]:
        try:
            data = json.loads((self.root / "roles.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise TrialError(f"unreadable trust roles: {exc}") from exc
        found = data.get("roles")
        if not isinstance(found, list):
            raise TrialError("trust roles.json has no role list")
        return [str(role) for role in found]

    def _key(self, role: str) -> bytes:
        if role not in self.roles():
            raise TrialError(f"role {role!r} is not in the trust list")
        path = self.root / f"{role}.key"
        try:
            return path.read_bytes()
        except OSError as exc:
            raise TrialError(f"missing key for {role}: {exc}") from exc

    def sign(self, role: str, payload: Mapping) -> str:
        body = {key: value for key, value in payload.items() if key != "signature"}
        mac = hmac.new(self._key(role), canonical(body).encode("utf-8"), hashlib.sha256)
        return mac.hexdigest()


def verify_signature(trust: Trust, role: str, payload: Mapping) -> bool:
    got = payload.get("signature")
    if not isinstance(got, str) or len(got) != 64:
        return False
    try:
        expected = trust.sign(role, payload)
    except TrialError:
        return False
    return hmac.compare_digest(expected, got)


def _safe_name(value: str) -> str:
    if not value or any(ch not in _SAFE_ID for ch in value):
        raise TrialError(f"refused unsafe id {value!r}")
    return value


def _atomic_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


def _create_exclusive(path: Path, text: str) -> None:
    """Publish one complete file. A second writer cannot replace it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{time.time_ns()}.tmp")
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        try:
            os.link(tmp, path)
        except FileExistsError as exc:
            raise TrialError(
                f"batch {path.stem} is already registered; "
                "the first registration cannot be overwritten"
            ) from exc
    finally:
        tmp.unlink(missing_ok=True)


def _read_json(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def run_dir(root: Path | str, identity: Mapping) -> Path:
    digest = str(identity.get("binding_digest") or "")
    if len(digest) != 64 or any(ch not in "0123456789abcdef" for ch in digest):
        raise TrialError("binding digest is not 64 hex characters")
    return Path(root) / "runs" / digest


def assert_separated(workspace: Path, trust_root: Path) -> None:
    work = workspace.resolve()
    trust = trust_root.resolve()
    if trust == work or work in trust.parents or trust in work.parents:
        raise TrialError("trust keys must sit outside the candidate workspace")


class Ledger:
    def __init__(self, root: Path | str) -> None:
        self.root = Path(root)

    def batch_path(self, batch_id: str) -> Path:
        return self.root / "batches" / f"{_safe_name(batch_id)}.json"

    def score_path(self, binding_digest: str) -> Path:
        return self.root / "scores" / f"{_safe_name(binding_digest)}.json"

    def patch_path(self, batch_id: str) -> Path:
        return self.root / "patches" / f"{_safe_name(batch_id)}.json"

    def authorization_path(self, batch_id: str) -> Path:
        return self.root / "authorizations" / f"{_safe_name(batch_id)}.json"

    def approval_path(self, batch_id: str) -> Path:
        return self.root / "approvals" / f"{_safe_name(batch_id)}.json"

    def diagnostic_path(self, binding_digest: str) -> Path:
        """Unsigned missing or rejected rows. These are not score credentials."""
        return self.root / "diagnostics" / f"{_safe_name(binding_digest)}.json"

    def read_batch(self, batch_id: str) -> dict:
        data = _read_json(self.batch_path(batch_id))
        if data is None:
            raise TrialError(f"no registered batch {batch_id}")
        return data


def new_batch_id() -> str:
    return "b" + uuid.uuid4().hex


def plan_batch(
    *,
    experiment_id: str,
    batch_id: str,
    batch_kind: str,
    parent_id: str,
    parent_digest: str,
    parent_sha256: str,
    candidate_digest: str,
    candidate_sha256: str,
    baseline_digest: str,
    baseline_sha256: str,
    purpose_tasks: Mapping[str, list],
    sides: tuple[str, ...],
    model: str,
    proposer_model: str,
    reasoning: str,
    environment: str,
    repo_snapshot: str,
    permissions: str,
    budget: str,
    seed: str,
    retry_limit: int = 0,
    failure_policy: str = "record",
) -> dict:
    """The full trial list. Call this before any of those trials produce a result."""
    if not purpose_tasks:
        raise TrialError("a batch needs at least one purpose")
    _hex64(parent_sha256, "parent_sha256")
    _hex64(candidate_sha256, "candidate_sha256")
    _hex64(baseline_sha256, "baseline_sha256")
    if baseline_digest != parent_digest or baseline_sha256 != parent_sha256:
        raise TrialError("baseline is not the CAS parent")
    owners: dict[str, str] = {}
    trials: list[dict] = []
    snapshots: dict[str, dict] = {}
    for purpose, tasks in purpose_tasks.items():
        if purpose not in PURPOSES:
            raise TrialError(f"unknown purpose {purpose!r}")
        if not tasks:
            raise TrialError(f"purpose {purpose} has no tasks")
        for task in tasks:
            previous = owners.get(task.id)
            if previous is not None and previous != purpose:
                raise TrialError(f"task {task.id} crosses partitions {previous} and {purpose}")
            owners[task.id] = purpose
            snap = _snapshot_from_task(task)
            previous_snap = snapshots.get(str(task.id))
            if previous_snap is not None and previous_snap != snap:
                raise TrialError(f"task {task.id} snapshot changed inside one batch")
            snapshots[str(task.id)] = snap
            digests = frozen_task_digests(task)
            for side in sides:
                if side not in SIDES:
                    raise TrialError(f"unknown side {side!r}")
                tree = candidate_digest if side == "candidate" else baseline_digest
                tree_sha = candidate_sha256 if side == "candidate" else baseline_sha256
                trials.append(
                    freeze_identity(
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
                            "tree_digest": tree,
                            "tree_sha256": tree_sha,
                            "candidate_digest": candidate_digest,
                            "parent_id": parent_id,
                            "parent_digest": parent_digest,
                            "parent_sha256": parent_sha256,
                            "repo_snapshot": repo_snapshot,
                            "model": model,
                            "reasoning": reasoning,
                            "proposer_model": proposer_model,
                            "runtime": runtime_label(),
                            "toolchain": "rsi-taskset",
                            "environment": environment,
                            "permissions": permissions,
                            "budget": str(budget),
                            "seed": str(seed),
                            "scorer_version": SCORER_VERSION,
                            "execution_policy": "sealed-v1",
                        }
                    )
                )
    ids = [item["trial_id"] for item in trials]
    if len(ids) != len(set(ids)):
        raise TrialError("duplicate trial id in one batch")
    return {
        "contract": "TrialBatch",
        "format_version": FORMAT_VERSION,
        "batch_kind": batch_kind,
        "experiment_id": experiment_id,
        "batch_id": batch_id,
        "failure_policy": failure_policy,
        "retry_limit": int(retry_limit),
        "parent_id": parent_id,
        "parent_digest": parent_digest,
        "parent_sha256": parent_sha256,
        "candidate_digest": candidate_digest,
        "candidate_sha256": candidate_sha256,
        "baseline_digest": baseline_digest,
        "baseline_sha256": baseline_sha256,
        "signer": "orchestrator",
        "trials": trials,
        "task_snapshots": [snapshots[key] for key in sorted(snapshots)],
    }


def register_batch(
    ledger: Ledger, trust: Trust, batch: dict, runs_root: Path, *, store: Store
) -> Path:
    """Sign the batch. Refuse when a listed trial already has a sealed result."""
    path = ledger.batch_path(batch["batch_id"])
    listed = batch.get("trials")
    if not isinstance(listed, list) or not listed:
        raise TrialError("a batch needs at least one trial")
    assert_cas_parent(store, batch)
    assert_partition(listed)
    snaps = _snapshot_index(batch)
    for ident in listed:
        check_identity(ident)
        if ident["batch_id"] != batch["batch_id"]:
            raise TrialError("trial " + ident["trial_id"] + " belongs to another batch")
        _assert_catalog_task(ident)
        _assert_snapshot(ident, snaps[str(ident["task_id"])])
        state = inspect_run(run_dir(runs_root, ident), ident, trust)
        if state in ("resume", "terminal"):
            raise TrialError(
                "trial "
                + ident["trial_id"]
                + " already has a result; register the batch before running it"
            )
    body = dict(batch)
    body["signature"] = trust.sign("orchestrator", body)
    _create_exclusive(path, canonical(body))
    return path


def adhoc_identity(adapter, task_id: str, harness_dir: Path | None, run_id: str, *, timeout) -> dict:
    """Identity for a caller that did not pre-register. Not adoptable."""
    task = adapter.by_id[task_id]
    digests = frozen_task_digests(task)
    tree = adapter._harness_tree(harness_dir)
    model = str(getattr(adapter, "eval_model", "") or os.environ.get("RSI_AGENT_MODEL") or "unspecified")
    environment = str(getattr(adapter, "eval_environment", "") or os.environ.get("RSI_EVAL_ENVIRONMENT") or "local")
    return freeze_identity(
        {
            "format_version": FORMAT_VERSION,
            "experiment_id": "adhoc",
            "batch_id": "adhoc",
            "purpose": "dev",
            "trial_id": run_id,
            "side": "candidate",
            "task_id": task_id,
            "task_digest": digests["task_digest"],
            "task_output_digest": digests["task_output_digest"],
            "task_full_digest": digests["task_full_digest"],
            "tree_digest": content_hash(tree),
            "tree_sha256": content_sha256(tree),
            "candidate_digest": content_hash(tree),
            "parent_id": "",
            "parent_digest": "",
            "parent_sha256": "",
            "repo_snapshot": str(getattr(adapter, "eval_snapshot", "") or "unpinned"),
            "model": model,
            "reasoning": "",
            "proposer_model": "",
            "runtime": runtime_label(),
            "toolchain": "rsi-taskset",
            "environment": environment,
            "permissions": "workspace-only",
            "budget": str(timeout or ""),
            "seed": "0",
            "scorer_version": SCORER_VERSION,
            "execution_policy": "sealed-v1",
        }
    )


def inspect_run(dest: Path, identity: Mapping, trust: Trust) -> str:
    """Why ``dest`` may be resumed, kept as a recorded failure, or ignored."""
    if not dest.is_dir():
        return "missing"
    receipt = _read_json(dest / "execution.json")
    meta = _read_json(dest / "meta.json")
    answer_path = dest / "answer.txt"
    if receipt is None or meta is None or not answer_path.is_file():
        return "partial"
    if receipt.get("format_version") != FORMAT_VERSION or receipt.get("contract") != "ExecutionReceipt":
        return "old-format"
    if not verify_signature(trust, "execution", receipt):
        return "bad-signature"
    if receipt.get("identity") != identity:
        return "identity"
    if meta.get("binding_digest") != identity.get("binding_digest"):
        return "identity"
    data = answer_path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != receipt.get("answer_sha256") or len(data) != receipt.get("answer_bytes"):
        return "checksum"
    status = receipt.get("status")
    if status == "finished" and data.strip():
        return "resume"
    if status in TERMINAL:
        return "terminal"
    return "old-format"


def _answer_bytes(text: str) -> bytes:
    data = text.encode("utf-8")
    if data and not data.endswith(b"\n"):
        data += b"\n"
    return data


def _assert_catalog_task(ident: Mapping, adapter=None) -> object:
    """Resolve the task that will be written, and require it to match the freeze."""
    task_id = str(ident.get("task_id") or "")
    if adapter is not None:
        task = adapter.by_id.get(task_id) if hasattr(adapter, "by_id") else None
    else:
        from . import taskset

        task = taskset.TASKS_BY_ID.get(task_id)
    if task is None:
        raise TrialError(f"unknown task {task_id}")
    assert_frozen_task(ident, task)
    return task


def _assert_trial_parent(
    ident: Mapping, store: Store | None, harness: Mapping[str, str] | None = None
) -> None:
    """A baseline harness is the CAS parent. A named parent must be that generation."""
    if ident.get("side") == "baseline" and ident.get("parent_id"):
        mismatched = (
            ident.get("tree_digest") != ident.get("parent_digest")
            or ident.get("tree_sha256") != ident.get("parent_sha256")
        )
        if harness is not None and (
            content_hash(harness) != ident.get("parent_digest")
            or content_sha256(harness) != ident.get("parent_sha256")
        ):
            mismatched = True
        if mismatched:
            raise TrialError("baseline harness is not the CAS parent")
    if store is None or not ident.get("parent_id"):
        return
    try:
        parent = store.get(str(ident["parent_id"]))
        tree = store.tree_of(parent.id)
    except StoreError as exc:
        raise TrialError(
            "parent " + str(ident.get("parent_id")) + " is not in the store"
        ) from exc
    full = content_sha256(tree)
    if parent.content_hash != ident.get("parent_digest") or full != ident.get("parent_sha256"):
        raise TrialError("parent id does not match the CAS tree")


def _execution_channel(channel: str, isolation: str) -> tuple[str, str]:
    """A caller-supplied label is not an execution credential.

    ``execute_sealed`` always records a research receipt. Production adoption
    accepts a separate signed authorization, not this string.
    """
    if channel != "research" or isolation not in ("", "research"):
        raise TrialError(
            "a caller-supplied channel is not an execution credential; "
            "workspace marks and same-uid processes are not isolation proof"
        )
    return "research", "research"


def _snapshot_for_execution(
    ident: Mapping,
    adapter,
    ledger: Ledger,
    trust: Trust,
    checklist_sha256: str,
) -> tuple[dict, str]:
    """The bytes this run will write, checked before any cached result is reused.

    A registered batch uses its signed snapshot. An ad hoc trial still uses the
    live catalog, and that catalog has to match the frozen digests.
    """
    batch_id = str(ident.get("batch_id") or "")
    if batch_id and batch_id != "adhoc" and ledger.batch_path(batch_id).is_file():
        registered = _load_run_checklist(ledger, trust, batch_id)
        snapshot = _snapshot_for(registered, ident)
        _assert_snapshot(ident, snapshot)
        signed = sha256_canonical(registered)
        if checklist_sha256 and checklist_sha256 != signed:
            raise TrialError("execution checklist does not match the registered batch")
        return snapshot, signed, _signed_batch_limits(registered)
    task = _assert_catalog_task(ident, adapter)
    return _snapshot_from_task(task), checklist_sha256, None


def _signed_budget(row: Mapping) -> int:
    """The positive budget signed on one checklist row."""
    raw = str(row.get("budget") or "")
    if not raw.isdigit() or int(raw) <= 0:
        raise TrialError("persisted checklist budget must be a positive number of seconds")
    return int(raw)


def _signed_batch_limits(registered: Mapping) -> tuple[dict[str, int], int]:
    """Each trial's signed budget, plus the checklist retry limit."""
    budgets: dict[str, int] = {}
    for row in registered.get("trials") or []:
        if not isinstance(row, Mapping):
            raise TrialError("persisted checklist budget must be a positive number of seconds")
        budgets[str(row.get("binding_digest") or "")] = _signed_budget(row)
    if not budgets:
        raise TrialError("persisted checklist budget must be a positive number of seconds")
    return budgets, int(registered.get("retry_limit") or 0)


def _attempts_exceed_signed_retry(receipt: Mapping, signed_retry: int) -> bool:
    """A signed retry of 0 allows one attempt. A second attempt is not that receipt."""
    attempts = receipt.get("attempts")
    if not isinstance(attempts, list):
        return True
    return len(attempts) > int(signed_retry) + 1


def _scripted_runner_spec(factory) -> dict | None:
    """Serializable test double, when the caller patched in ``ScriptedRunner``.

    The production runner has no cassette. A test double's answers are the
    simulated model output, computed in this process, and are not part of the
    job digest the isolation proof signs.
    """
    owner = getattr(factory, "__self__", None)
    if owner is None or type(owner).__name__ != "ScriptedRunner" or not hasattr(owner, "_calls_path"):
        return None
    globs = getattr(getattr(factory, "__func__", None), "__globals__", {})
    answers: dict[str, str] = {}
    base_prompt = ""
    tasks = globs.get("TS")
    expect = globs.get("expected_for")
    if tasks is not None and expect is not None:
        # The same prompt can appear on more than one task. The in-process
        # double uses the first match, so a later task must not replace it.
        for item in tasks.TASKS:
            answers.setdefault(item.prompt, expect(item.id))
        base_prompt = str(getattr(tasks, "BASE_SYSTEM_PROMPT", "") or "")
    return {
        "mode": str(getattr(owner, "mode", "bare") or "bare"),
        "calls_path": str(owner._calls_path),
        "record_prompt": bool(getattr(owner, "record_prompt", False)),
        "scripts": list(getattr(owner, "scripts", []) or []),
        "answers": answers,
        "base_prompt": base_prompt,
        "strict": str(globs.get("STRICT") or ""),
        "bad_prompt": str(globs.get("BAD_PROMPT") or ""),
    }


def _apply_scripted_result(factory, value: Mapping) -> None:
    owner = getattr(factory, "__self__", None)
    if owner is None or type(owner).__name__ != "ScriptedRunner":
        return
    if isinstance(value.get("scripts"), list):
        owner.scripts = list(value["scripts"])
    if value.get("proposed"):
        owner.proposer_lines.append(str(value.get("proposer_line") or ""))


def _isolation_proof(trust: Trust, job_sha256: str) -> dict:
    body = {
        "contract": "IsolationProof",
        "format_version": FORMAT_VERSION,
        "executor": "independent-controlled",
        "interpreter": "fresh",
        "boundary": "user-mount-namespace",
        "job_sha256": job_sha256,
        "signer": "execution",
    }
    body["signature"] = trust.sign("execution", body)
    return body


def _trusted_executor_id(trust: Trust) -> str | None:
    """The executor appointed outside this process.

    This version has none. A file beside the role keys, the local execution
    HMAC, and a scripted test double cannot appoint one.
    """
    del trust
    return None


def _production_source_error(receipt: Mapping, trust: Trust) -> str:
    """Why this receipt cannot authorize or adopt a production generation.

    Empty only for a configured trusted executor. No such executor is
    installed, so research receipts and locally signed proofs stay closed.
    """
    del receipt
    if _trusted_executor_id(trust) is None:
        return (
            "production admission is closed until a trusted executor is configured; "
            "a research credential or a test double is not an execution source"
        )
    return ""


def _independent_proof_error(receipt: Mapping, trust: Trust) -> str:
    """Empty when ``receipt`` carries a fresh confined execution proof."""
    message = (
        "production adoption needs an independent execution proof; "
        "a research credential is not an execution source"
    )
    proof = receipt.get("isolation_proof")
    job = proof.get("job_sha256") if isinstance(proof, Mapping) else ""
    if (
        receipt.get("channel") != "independent-controlled"
        or receipt.get("synthetic") is not False
        or receipt.get("isolation") != "user-mount-namespace"
        or not isinstance(proof, Mapping)
        or proof.get("contract") != "IsolationProof"
        or proof.get("executor") != "independent-controlled"
        or proof.get("interpreter") != "fresh"
        or proof.get("boundary") != "user-mount-namespace"
        or not isinstance(job, str)
        or len(job) != 64
        or not verify_signature(trust, "execution", proof)
    ):
        return message
    return ""


def execute_sealed(
    adapter,
    task_id: str,
    harness_dir: Path | None,
    run_id: str,
    *,
    timeout: int | None = None,
    identity: dict | None = None,
    trust: Trust | None = None,
    retry_limit: int | None = None,
    store: Store | None = None,
    channel: str = "research",
    isolation: str = "",
    ledger: Ledger | None = None,
    checklist_sha256: str = "",
    attest: bool = False,
) -> Path:
    """Run one trial, or return a sealed directory for this same identity.

    The directory name is the binding digest. ``runs/<run_id>/answer.txt`` is
    not consulted: copying that legacy file, or an empty file, does not count.
    """
    from .agent import harness_system_prompt
    from .runner import make_runner

    ident = check_identity(identity) if identity is not None else adhoc_identity(
        adapter, task_id, harness_dir, run_id, timeout=timeout
    )
    if ident["task_id"] != task_id:
        raise TrialError(f"trial task {ident['task_id']} != requested {task_id}")
    channel, isolation = _execution_channel(channel, isolation)
    trust = trust or Trust.open(Path(adapter.root) / ".trust")
    bound_ledger = ledger or Ledger(Path(adapter.root) / "ledger")
    snapshot, checklist_sha256, signed_limits = _snapshot_for_execution(
        ident, adapter, bound_ledger, trust, checklist_sha256
    )
    signed_retry: int | None = None
    if signed_limits is not None:
        budgets, signed_retry = signed_limits
        signed_budget = budgets.get(str(ident.get("binding_digest") or ""))
        if signed_budget is None:
            raise TrialError("execution follows the registered budget, not a caller timeout")
        if timeout is not None and int(timeout) != signed_budget:
            raise TrialError("execution follows the registered budget, not a caller timeout")
        if retry_limit is not None and int(retry_limit) != signed_retry:
            raise TrialError("execution follows the registered retry limit, not a replacement")
        timeout = signed_budget
        retry_limit = signed_retry
    elif retry_limit is None:
        retry_limit = 0
    dest = run_dir(adapter.root, ident)
    _refuse_foreign_credential_pair(bound_ledger, trust, ident, dest)
    state = inspect_run(dest, ident, trust)
    if state in ("resume", "terminal"):
        _refuse_replaced_score(
            ledger or Ledger(Path(adapter.root) / "ledger"), trust, ident, dest
        )
        resumed = _read_canonical_execution(dest)[1]
        if signed_retry is not None and _attempts_exceed_signed_retry(resumed, signed_retry):
            raise TrialError("sealed receipt attempts exceed the signed retry limit")
        # A scripted double stays on the research receipt it already wrote.
        # Asking it for an isolation proof would reject that same receipt on
        # the next call. Any other factory still has to present the proof.
        if attest and _scripted_runner_spec(make_runner) is None:
            message = _independent_proof_error(resumed, trust)
            if message:
                raise TrialError(message)
        return dest

    tree = adapter._harness_tree(harness_dir)
    _assert_trial_parent(ident, store, tree)
    if content_hash(tree) != ident["tree_digest"] or content_sha256(tree) != ident["tree_sha256"]:
        raise TrialError(
            "harness digest "
            + content_hash(tree)
            + "/"
            + content_sha256(tree)
            + " != trial tree "
            + ident["tree_digest"]
            + "/"
            + ident["tree_sha256"]
        )
    if timeout is None:
        seconds = 120.0
    elif int(timeout) <= 0:
        raise TrialError("trial budget must be a positive number of seconds")
    else:
        seconds = float(timeout)
    partial = (
        Path(adapter.root)
        / "runs"
        / ".partial"
        / f"{ident['binding_digest']}-{os.getpid()}-{time.time_ns()}"
    )
    work = partial / "workspace"
    work.mkdir(parents=True)
    assert_separated(work, trust.root)
    prompt_text = str(snapshot["prompt"])
    for name, body in snapshot["files"].items():
        target = work / str(name)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(str(body), encoding="utf-8", newline="\n")
    bound_ledger.root.mkdir(parents=True, exist_ok=True)
    from . import taskset as taskset_module
    from .isolate import ConfineError, job_digest, run_confined

    hide = [
        Path(trust.root),
        Path(bound_ledger.root),
        Path(taskset_module.__file__).resolve(),
    ]
    harness = {str(key): str(value) for key, value in dict(tree).items()}
    model_value = ident["model"]
    digest = job_digest(prompt_text, harness, model_value, seconds)
    scripted = _scripted_runner_spec(make_runner)
    attempts: list[dict] = []
    status = "error"
    answer = b""
    error = ""
    transcript = ""
    model_actual = ident["model"]
    seconds_ms = 0
    tokens = 0
    limit = max(0, int(retry_limit))
    for attempt in range(limit + 1):
        try:
            payload = run_confined(
                hide=hide,
                workspace=work,
                timeout=max(seconds, 1.0) + 30.0,
                job={
                    "op": "run",
                    "prompt": prompt_text,
                    "harness": harness,
                    "model": model_value,
                    "timeout": seconds,
                    "scripted": scripted,
                },
            )
        except ConfineError as exc:
            raise TrialError("candidate confinement refused the run: " + str(exc)) from exc
        if payload.get("job_sha256") != digest or payload.get("interpreter") != "fresh":
            raise TrialError("candidate confinement refused the run: fresh interpreter digest")
        value = payload["value"]
        _apply_scripted_result(make_runner, value)
        kind = str(value.get("kind") or "")
        if kind == "timeout":
            status, error, transcript = "timeout", str(value.get("error") or ""), ""
        elif kind == "error":
            status, error, transcript = "error", str(value.get("error") or ""), ""
        else:
            model_actual = str(value.get("model") or ident["model"])
            answer = _answer_bytes(str(value.get("final") or ""))
            error = str(value.get("error") or "")
            seconds_ms = int(round(float(value.get("seconds") or 0) * 1000))
            tokens = int(value.get("prompt_tokens") or 0) + int(value.get("completion_tokens") or 0)
            transcript = str(value.get("transcript") or "")
            if ident["model"] not in ("", "unspecified") and model_actual != ident["model"]:
                status = "model_mismatch"
            elif not answer.strip():
                status = "empty"
            elif error:
                status = "error"
            else:
                status = "finished"
        attempts.append({"n": attempt, "status": status, "error": error})
        if status == "finished":
            break
    prompt = harness_system_prompt(adapter.surface(), tree)
    # A scripted cassette is the test double. It can exercise the namespace,
    # and it cannot mint an independent execution credential.
    issue_proof = attest and scripted is None
    proof = _isolation_proof(trust, digest) if issue_proof else None
    if issue_proof:
        channel = "independent-controlled"
        isolation = "user-mount-namespace"
    _write_sealed(
        partial,
        ident,
        trust,
        answer=answer,
        status=status,
        attempts=attempts,
        transcript=transcript,
        prompt=prompt,
        error=error,
        model_actual=model_actual,
        seconds_ms=seconds_ms,
        tokens=tokens,
        task_id=task_id,
        channel=channel,
        isolation=isolation,
        checklist_sha256=checklist_sha256,
        isolation_proof=proof,
    )
    _publish(partial, dest)
    return dest


def _write_sealed(
    partial: Path,
    ident: dict,
    trust: Trust,
    *,
    answer: bytes,
    status: str,
    attempts: list[dict],
    transcript: str,
    prompt: str,
    error: str,
    model_actual: str,
    seconds_ms: int,
    tokens: int,
    task_id: str,
    channel: str,
    isolation: str,
    checklist_sha256: str = "",
    isolation_proof: Mapping | None = None,
) -> None:
    (partial / "answer.txt").write_bytes(answer)
    (partial / "trajectory.md").write_text(transcript, encoding="utf-8", newline="\n")
    meta = {
        "binding_digest": ident["binding_digest"],
        "task": task_id,
        "status": status,
        "model": model_actual,
        "error": error,
        "seconds_ms": seconds_ms,
        "tokens": tokens,
        "system_prompt": prompt,
        "identity": ident,
    }
    _atomic_text(partial / "meta.json", json.dumps(meta, indent=2, sort_keys=True))
    receipt = {
        "contract": "ExecutionReceipt",
        "format_version": FORMAT_VERSION,
        "signer": "execution",
        "identity": ident,
        "status": status,
        "answer_sha256": hashlib.sha256(answer).hexdigest(),
        "answer_bytes": len(answer),
        "attempts": attempts,
        "model_actual": model_actual,
        "seconds_ms": seconds_ms,
        "tokens": tokens,
        "error": error,
        "channel": channel,
        "synthetic": channel != "independent-controlled",
        "isolation": isolation,
    }
    if isolation_proof is not None:
        receipt["isolation_proof"] = dict(isolation_proof)
    if checklist_sha256:
        receipt["checklist_sha256"] = checklist_sha256
    receipt["signature"] = trust.sign("execution", receipt)
    _atomic_text(partial / "execution.json", canonical(receipt))


def _publish(partial: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        grave = dest.parent / ".rejected" / f"{dest.name}-{time.time_ns()}"
        grave.parent.mkdir(parents=True, exist_ok=True)
        os.rename(dest, grave)
    os.rename(partial, dest)


def _binding_list(batch: Mapping) -> list[str]:
    return [str(ident.get("binding_digest") or "") for ident in batch.get("trials") or []]


def _load_run_checklist(ledger: Ledger, trust: Trust, batch_id: str) -> dict:
    """The signed registration on disk. An in-memory list cannot replace it."""
    batch = ledger.read_batch(batch_id)
    if not verify_signature(trust, "orchestrator", batch):
        raise TrialError("persisted checklist signature does not verify")
    if batch.get("format_version") != FORMAT_VERSION:
        raise TrialError("persisted checklist format is not supported")
    if batch.get("batch_id") != batch_id:
        raise TrialError("persisted checklist is for another batch")
    trials = batch.get("trials")
    if not isinstance(trials, list) or not trials:
        raise TrialError("persisted checklist has no trials")
    for ident in trials:
        frozen = check_identity(ident)
        if frozen["batch_id"] != batch_id:
            raise TrialError("trial " + frozen["trial_id"] + " belongs to another batch")
    return batch


def run_batch(
    adapter,
    batch: dict,
    harness_dirs: Mapping[str, Path | None],
    trust: Trust,
    *,
    timeout: int,
    ledger: Ledger,
    store: Store | None = None,
    channel: str = "research",
    isolation: str = "",
) -> list[dict]:
    """Execute the persisted checklist. One failure does not drop the rest."""
    return _run_registered_batch(
        adapter,
        batch,
        harness_dirs,
        trust,
        timeout=timeout,
        ledger=ledger,
        store=store,
        channel=channel,
        isolation=isolation,
        attest=False,
    )


def run_independent_batch(
    adapter,
    batch: dict,
    harness_dirs: Mapping[str, Path | None],
    trust: Trust,
    *,
    timeout: int,
    ledger: Ledger,
    store: Store | None = None,
) -> list[dict]:
    """Execute the persisted checklist in a fresh confined interpreter.

    The receipt carries an execution-signed isolation proof. A research
    ``run_batch`` cannot mint that proof by passing a channel string.
    """
    return _run_registered_batch(
        adapter,
        batch,
        harness_dirs,
        trust,
        timeout=timeout,
        ledger=ledger,
        store=store,
        channel="research",
        isolation="",
        attest=True,
    )


def _run_registered_batch(
    adapter,
    batch: dict,
    harness_dirs: Mapping[str, Path | None],
    trust: Trust,
    *,
    timeout: int,
    ledger: Ledger,
    store: Store | None,
    channel: str,
    isolation: str,
    attest: bool,
) -> list[dict]:
    persisted = _load_run_checklist(ledger, trust, str(batch.get("batch_id") or ""))
    if _binding_list(persisted) != _binding_list(batch):
        raise TrialError("run_batch follows the persisted checklist, not a replacement list")
    signed_retry = int(persisted.get("retry_limit") or 0)
    if int(batch.get("retry_limit") or 0) != signed_retry:
        raise TrialError("run_batch follows the persisted retry limit, not a replacement")
    budgets, _parsed_retry = _signed_batch_limits(persisted)
    distinct = set(budgets.values())
    if len(distinct) == 1 and int(timeout) != next(iter(distinct)):
        raise TrialError("run_batch follows the persisted budget, not a caller timeout")
    checklist_sha256 = sha256_canonical(persisted)
    rows = []
    for ident in persisted["trials"]:
        try:
            ident = check_identity(ident)
            dest = execute_sealed(
                adapter,
                ident["task_id"],
                harness_dirs[ident["side"]],
                ident["trial_id"],
                timeout=budgets[str(ident.get("binding_digest") or "")],
                identity=ident,
                trust=trust,
                retry_limit=signed_retry,
                store=store,
                channel=channel,
                isolation=isolation,
                ledger=ledger,
                checklist_sha256=checklist_sha256,
                attest=attest,
            )
            rows.append({"identity": ident, "dest": dest, "state": inspect_run(dest, ident, trust)})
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


def _scorer_env() -> dict[str, str]:
    """Environment for the scorer child.

    The child cwd is the scorer view, so a relative ``PYTHONPATH`` would not
    find this package. Pin the directory that actually contains it.
    """
    env = os.environ.copy()
    root = str(Path(__file__).resolve().parent.parent)
    current = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = root if not current else root + os.pathsep + current
    return env


def _scorer_view(trust: Trust) -> Path:
    """A directory the scorer may read. It has only the scorer key.

    The parent verifies the execution receipt before the child starts. The
    child does not receive the execution signing key or the orchestrator key.
    """
    view = trust.root / "views" / "scorer"
    view.mkdir(parents=True, exist_ok=True)
    os.chmod(view, 0o700)
    source = trust.root / "scorer.key"
    target = view / "scorer.key"
    target.write_bytes(source.read_bytes())
    os.chmod(target, 0o600)
    for role in ("execution", "orchestrator"):
        leaked = view / f"{role}.key"
        if leaked.exists():
            leaked.unlink()
    _atomic_text(
        view / "roles.json",
        json.dumps({"format_version": FORMAT_VERSION, "roles": ["scorer"]}, indent=2),
    )
    return view


def require_score_credential(score: Mapping) -> None:
    """A replay or execution receipt is not an independent score."""
    contract = score.get("contract")
    if contract != "ScoreReceipt" or score.get("signer") != "scorer":
        raise AdoptionError(
            "adoption needs an independent scorer credential; "
            "a replay or execution receipt cannot replace it"
        )
    if score.get("replay") is True or score.get("synthetic") is True:
        raise AdoptionError("a synthetic replay receipt cannot replace a score credential")


def score_sealed(
    task_id: str,
    answer: bytes,
    receipt: dict,
    trust: Trust,
    *,
    store: Store | None = None,
    batch_id: str = "",
    tree_sha256: str = "",
    execution_sha256: str = "",
    snapshot: Mapping | None = None,
) -> dict:
    """Grade sealed bytes in a child process. The child is not given a workspace path.

    The parent verifies the execution receipt before the child starts. The child
    receives only the scorer key. It does not receive the execution key, the
    orchestrator key, or a path inside the candidate workspace.
    """
    if not isinstance(receipt, Mapping) or receipt.get("contract") != "ExecutionReceipt":
        raise TrialError(
            "the scorer only grades an execution receipt; a replay receipt is not a score credential"
        )
    if not verify_signature(trust, "execution", receipt):
        raise TrialError("execution receipt signature does not verify")
    embedded = receipt.get("identity") if isinstance(receipt.get("identity"), Mapping) else {}
    if embedded.get("task_id") != task_id:
        raise TrialError(f"score task {task_id} does not match the sealed trial {embedded.get('task_id')}")
    if snapshot is None:
        task = _assert_catalog_task(embedded)
        assert_frozen_task(embedded, task)
        snapshot = _snapshot_from_task(task)
    else:
        _assert_snapshot(embedded, snapshot)
    if store is not None:
        _assert_trial_parent(embedded, store, None)
    import shutil
    import tempfile

    view = _scorer_view(trust)
    outer = Path(tempfile.mkdtemp(prefix="rsi-scorer-"))
    try:
        for item in view.iterdir():
            if not item.is_file():
                continue
            target = outer / item.name
            target.write_bytes(item.read_bytes())
            os.chmod(target, 0o600)
        request = {
            "task_id": task_id,
            "answer_b64": base64.b64encode(answer).decode("ascii"),
            "receipt": receipt,
            "trust_root": str(outer),
            "batch_id": batch_id,
            "tree_sha256": tree_sha256,
            "execution_sha256": execution_sha256,
            "task_snapshot": dict(snapshot),
        }
        from .isolate import ConfineError, run_confined

        try:
            payload = run_confined(
                hide=[Path(trust.root)],
                workspace=outer,
                timeout=60,
                job={"op": "score", "request": request},
            )
        except ConfineError as exc:
            raise TrialError("independent scorer failed: " + str(exc)) from exc
        score = payload.get("value")
    finally:
        shutil.rmtree(outer, ignore_errors=True)
    if not isinstance(score, dict) or not verify_signature(trust, "scorer", score):
        raise TrialError("scorer returned an unsigned receipt")
    return score


def score_batch(
    ledger: Ledger, trust: Trust, batch: dict, runs_root: Path, *, store: Store
) -> list[dict]:
    """Score every trial. Missing and rejected trials stay in the list."""
    assert_cas_parent(store, batch)
    assert_partition(list(batch["trials"]))
    persisted = _load_run_checklist(ledger, trust, str(batch.get("batch_id") or ""))
    scores = []
    for ident in batch["trials"]:
        ident = check_identity(ident)
        snapshot = _snapshot_for(persisted, ident)
        _assert_snapshot(ident, snapshot)
        _assert_trial_parent(ident, store, None)
        dest = run_dir(runs_root, ident)
        _refuse_replaced_score(ledger, trust, ident, dest)
        receipt_path = dest / "execution.json"
        answer_path = dest / "answer.txt"
        receipt = _read_json(receipt_path)
        answer = answer_path.read_bytes() if answer_path.is_file() else b""
        execution_sha = ""
        if receipt is None or inspect_run(dest, ident, trust) not in ("resume", "terminal"):
            score = _unsigned_rejection(ident, answer, status="missing")
        elif _attempts_exceed_signed_retry(receipt, int(persisted.get("retry_limit") or 0)):
            raise TrialError("sealed receipt attempts exceed the signed retry limit")
        else:
            execution_sha = _canonical_execution_sha256(dest)
            score = score_sealed(
                ident["task_id"],
                answer,
                receipt,
                trust,
                store=store,
                batch_id=str(ident.get("batch_id") or ""),
                tree_sha256=str(ident.get("tree_sha256") or ""),
                execution_sha256=execution_sha,
                snapshot=snapshot,
            )
            if score.get("binding_digest") != ident["binding_digest"]:
                score = _unsigned_rejection(ident, answer, status="identity")
        _persist_score(ledger, trust, ident["binding_digest"], score)
        scores.append(score)
    return scores


def _unsigned_rejection(ident: Mapping, answer: bytes, *, status: str) -> dict:
    return {
        "contract": "ScoreReceipt",
        "format_version": FORMAT_VERSION,
        "signer": "scorer",
        "scorer_version": SCORER_VERSION,
        "binding_digest": ident.get("binding_digest", ""),
        "execution_sha256": "",
        "answer_sha256": hashlib.sha256(answer).hexdigest(),
        "task_id": ident.get("task_id", ""),
        "scoreable": False,
        "passed": False,
        "value_ok": False,
        "shape": "rejected",
        "status": status,
        "signature": "",
    }


def diff_for(batch: dict, scores: list[dict], purpose: str) -> dict:
    by_binding = {score.get("binding_digest"): score for score in scores}
    base: dict[str, dict] = {}
    cand: dict[str, dict] = {}
    for ident in batch["trials"]:
        if ident["purpose"] != purpose:
            continue
        score = by_binding.get(ident["binding_digest"]) or {}
        if not score.get("scoreable"):
            continue
        bucket = base if ident["side"] == "baseline" else cand
        bucket[ident["task_id"]] = score
    shared = sorted(set(base) & set(cand))
    gained = [task for task in shared if cand[task]["passed"] and not base[task]["passed"]]
    lost = [task for task in shared if base[task]["passed"] and not cand[task]["passed"]]
    return {
        "shared": len(shared),
        "gained": gained,
        "lost": lost,
        "net": len(gained) - len(lost),
        "baseline_pass": sum(1 for task in shared if base[task]["passed"]),
        "candidate_pass": sum(1 for task in shared if cand[task]["passed"]),
    }


def prompt_summary(adapter, batch: dict, scores: list[dict], runs_root: Path):
    """Rows the proposer may see. Blind rows are left marked so the prompt refuses them."""
    from . import taskset as TS

    by_binding = {score.get("binding_digest"): score for score in scores}
    rows = []
    for ident in batch["trials"]:
        score = by_binding.get(ident["binding_digest"]) or {}
        answer = run_dir(runs_root, ident) / "answer.txt"
        text = answer.read_text(encoding="utf-8", errors="replace") if answer.is_file() else ""
        scoreable = bool(score.get("scoreable"))
        rows.append(
            {
                "task": ident["task_id"],
                "domain": adapter.domain_of(ident["task_id"]),
                "purpose": ident["purpose"],
                "passed": bool(score.get("passed")) and scoreable,
                "value_ok": bool(score.get("value_ok")) and scoreable,
                "shape": score.get("shape") or score.get("status") or "missing",
                "delivered": text.strip()[:400],
                "seconds": 0.0,
                "tokens": 0,
            }
        )
    return TS.summarise(rows)


def _load_signed_batch(ledger: Ledger, trust: Trust, batch_id: str) -> dict:
    batch = ledger.read_batch(batch_id)
    if not verify_signature(trust, "orchestrator", batch):
        raise AdoptionError("batch signature is not from the orchestrator role")
    if batch.get("format_version") != FORMAT_VERSION or batch.get("batch_kind") != "promotion-decision":
        raise AdoptionError("only a registered promotion-decision batch can move stable")
    if any(ident.get("purpose") == "blind" for ident in batch.get("trials") or []):
        raise AdoptionError("a blind trial cannot be part of a promotion batch")
    ids = [ident.get("trial_id") for ident in batch["trials"]]
    if len(ids) != len(set(ids)):
        raise AdoptionError("duplicate trial id")
    return batch


def _fresh_scores(trust: Trust, batch: dict, runs_root: Path) -> list[dict]:
    scores = []
    for ident in batch["trials"]:
        ident = check_identity(ident)
        try:
            snapshot = _snapshot_for(batch, ident)
            _assert_snapshot(ident, snapshot)
        except TrialError as exc:
            raise AdoptionError(str(exc)) from exc
        if ident["batch_id"] != batch["batch_id"]:
            raise AdoptionError("trial " + ident["trial_id"] + " belongs to another batch")
        if ident["side"] == "candidate" and (
            ident["tree_digest"] != batch["candidate_digest"]
            or ident["tree_sha256"] != batch["candidate_sha256"]
        ):
            raise AdoptionError("candidate trial is not bound to the candidate tree")
        if ident["side"] == "baseline" and (
            ident["tree_digest"] != batch["baseline_digest"]
            or ident["tree_sha256"] != batch["baseline_sha256"]
        ):
            raise AdoptionError("baseline trial is not bound to the parent tree")
        if ident["parent_sha256"] != batch["parent_sha256"]:
            raise AdoptionError("trial parent sha256 does not match the registered batch")
        dest = run_dir(runs_root, ident)
        if inspect_run(dest, ident, trust) not in ("resume", "terminal"):
            raise AdoptionError("trial " + ident["trial_id"] + " has no sealed execution")
        try:
            raw, receipt = _read_canonical_execution(dest)
            answer = (dest / "answer.txt").read_bytes()
        except TrialError as exc:
            raise AdoptionError(str(exc)) from exc
        except OSError as exc:
            raise AdoptionError("trial " + ident["trial_id"] + " has no sealed execution") from exc
        execution_sha = hashlib.sha256(raw).hexdigest()
        answer_sha = hashlib.sha256(answer).hexdigest()
        try:
            _assert_snapshot(ident, snapshot)
        except TrialError as exc:
            raise AdoptionError(str(exc)) from exc
        got = hashlib.sha256(answer).hexdigest()
        if got != receipt.get("answer_sha256") or len(answer) != receipt.get("answer_bytes"):
            raise AdoptionError("trial output does not match the sealed receipt")
        if _attempts_exceed_signed_retry(receipt, int(batch.get("retry_limit") or 0)):
            raise AdoptionError("sealed receipt attempts exceed the signed retry limit")
        score = score_sealed(
            ident["task_id"],
            answer,
            receipt,
            trust,
            batch_id=str(ident.get("batch_id") or ""),
            tree_sha256=str(ident.get("tree_sha256") or ""),
            execution_sha256=execution_sha,
            snapshot=snapshot,
        )
        require_score_credential(score)
        if score.get("execution_sha256") != execution_sha or score.get("answer_sha256") != answer_sha:
            raise AdoptionError(
                "trial " + ident["trial_id"] + " score is not bound to the sealed bytes"
            )
        if not score.get("scoreable") or score.get("binding_digest") != ident["binding_digest"]:
            raise AdoptionError(
                "trial " + ident["trial_id"] + " is not scoreable (" + str(score.get("status")) + ")"
            )
        scores.append(score)
    return scores


def _require_complete(batch: dict, scores: list[dict]) -> None:
    purposes = {ident["purpose"] for ident in batch["trials"]}
    if purposes != {"train", "promotion"}:
        raise AdoptionError("a promotion batch needs the train split and the promotion split")
    for purpose in ("train", "promotion"):
        tasks = {ident["task_id"] for ident in batch["trials"] if ident["purpose"] == purpose}
        if not tasks:
            raise AdoptionError(f"{purpose} split is empty")
        for side in SIDES:
            got = {
                ident["task_id"]
                for ident in batch["trials"]
                if ident["purpose"] == purpose and ident["side"] == side
            }
            if got != tasks:
                raise AdoptionError(f"{purpose} {side} does not cover every task")
    if len(scores) != len(batch["trials"]):
        raise AdoptionError("score count does not match the registered trial list")


def collect_patch(surface, parent_tree: Mapping[str, str], candidate_tree: Mapping[str, str], dest: Path) -> dict:
    """Record the candidate diff outside the trial. A boolean flag is not a patch."""
    from harness2.core import tree as harness_tree

    summary = harness_tree.diff_summary(surface, parent_tree, candidate_tree)
    record = {
        "contract": "PatchCollection",
        "format_version": FORMAT_VERSION,
        "digest": sha256_canonical(summary),
        "summary": summary,
    }
    _atomic_text(dest, canonical(record))
    return record


def _canonical_file(path: Path) -> dict | None:
    """The document at ``path`` when its bytes are exactly canonical JSON."""
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    try:
        doc = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError):
        return None
    if not isinstance(doc, dict) or raw != canonical(doc).encode("utf-8"):
        return None
    return doc


def authorize_execution(ledger: Ledger, trust: Trust, batch: Mapping, runs_root: Path) -> dict:
    """Sign the sealed execution bytes. ``execute_sealed`` does not do this.

    The signature covers the registered checklist digest and each TrialSpec
    digest. A credential signed for another checklist is not this batch.
    """
    registered = ledger.read_batch(str(batch.get("batch_id") or ""))
    if not verify_signature(trust, "orchestrator", registered):
        raise TrialError("execution authorization needs the registered checklist")
    if registered.get("candidate_sha256") != batch.get("candidate_sha256"):
        raise TrialError("execution authorization is not the registered batch")
    listed = registered.get("trials")
    if not isinstance(listed, list) or not listed:
        raise TrialError("execution authorization needs at least one trial")
    trials = []
    for ident in listed:
        frozen = check_identity(ident)
        dest = run_dir(runs_root, frozen)
        try:
            execution, receipt = _read_canonical_execution(dest)
            answer = (dest / "answer.txt").read_bytes()
        except TrialError:
            raise
        except OSError as exc:
            raise TrialError("execution authorization needs the sealed artifacts") from exc
        if receipt.get("checklist_sha256") != sha256_canonical(registered):
            raise TrialError("execution credential is not bound to the registered checklist")
        source = _production_source_error(receipt, trust)
        if source:
            raise TrialError(source)
        trials.append(
            {
                "binding_digest": frozen["binding_digest"],
                "execution_sha256": hashlib.sha256(execution).hexdigest(),
                "answer_sha256": hashlib.sha256(answer).hexdigest(),
            }
        )
    body = {
        "contract": "ExecutionAuthorization",
        "format_version": FORMAT_VERSION,
        "batch_id": registered["batch_id"],
        "candidate_sha256": registered["candidate_sha256"],
        "checklist_sha256": sha256_canonical(registered),
        "trials": trials,
        "signer": "execution",
    }
    body["signature"] = trust.sign("execution", body)
    _atomic_text(ledger.authorization_path(str(batch["batch_id"])), canonical(body))
    return body


def approve_adoption(ledger: Ledger, trust: Trust, batch: Mapping) -> dict:
    """Sign an approval bound to the registered batch. A bare string is not this document.

    The digest covers the whole signed registration, so the same batch id and
    candidate hash in another ledger are not this approval.
    """
    registered = ledger.read_batch(str(batch.get("batch_id") or ""))
    if not verify_signature(trust, "orchestrator", registered):
        raise TrialError("adoption approval needs the registered batch")
    caller = {key: value for key, value in batch.items() if key != "signature"}
    signed = {key: value for key, value in registered.items() if key != "signature"}
    if caller != signed:
        raise TrialError("adoption approval is not the registered batch")
    body = {
        "contract": "AdoptionApproval",
        "format_version": FORMAT_VERSION,
        "batch_id": registered["batch_id"],
        "candidate_sha256": registered["candidate_sha256"],
        "batch_sha256": sha256_canonical(registered),
        "signer": "orchestrator",
    }
    body["signature"] = trust.sign("orchestrator", body)
    _atomic_text(ledger.approval_path(str(batch["batch_id"])), canonical(body))
    return body


def _approval_is_workspace_mark(workspace: str, approval: str) -> bool:
    if not workspace or not approval.strip():
        return False
    root = Path(workspace)
    if not root.is_dir():
        return False
    for name in (".isolated", "APPROVED", "library.json"):
        path = root / name
        try:
            text = path.read_text(encoding="utf-8").strip()
        except OSError:
            continue
        if text and text == approval.strip():
            return True
    return False


def _require_production_adoption(
    store: Store,
    batch: Mapping,
    scores: list[dict],
    tree: Mapping[str, str],
    runs_root: Path,
    ledger: Ledger,
    trust: Trust,
    user_approval: str,
    workspace: str,
    *,
    require_independent: bool = False,
) -> None:
    """A caller-supplied channel or approval string does not move production.

    The execution role signs the sealed artifact bytes, the orchestrator signs
    the approval, and the scorer signs a score bound to the same batch. All
    three have to match this candidate. A workspace file is not any of them.
    """
    if _approval_is_workspace_mark(workspace, user_approval):
        raise AdoptionError("a workspace mark is not user approval or isolation proof")
    batch_id = str(batch["batch_id"])
    authorization = _canonical_file(ledger.authorization_path(batch_id))
    if (
        authorization is None
        or authorization.get("contract") != "ExecutionAuthorization"
        or not verify_signature(trust, "execution", authorization)
        or authorization.get("batch_id") != batch_id
        or authorization.get("candidate_sha256") != batch["candidate_sha256"]
        or authorization.get("checklist_sha256") != sha256_canonical(dict(batch))
    ):
        raise AdoptionError(
            "production adoption needs an execution authorization bound to this batch"
        )
    listed = {
        item.get("binding_digest"): item
        for item in authorization.get("trials") or []
        if isinstance(item, dict)
    }
    if len(scores) != len(list(batch["trials"])):
        raise AdoptionError("score is not bound to this batch and candidate")
    for ident, score in zip(batch["trials"], scores):
        item = listed.get(ident["binding_digest"])
        if (
            item is None
            or item.get("execution_sha256") != score.get("execution_sha256")
            or item.get("answer_sha256") != score.get("answer_sha256")
        ):
            raise AdoptionError(
                "execution authorization is not bound to this batch and candidate"
            )
    approval = _canonical_file(ledger.approval_path(batch_id))
    if (
        approval is None
        or approval.get("contract") != "AdoptionApproval"
        or not verify_signature(trust, "orchestrator", approval)
        or approval.get("batch_id") != batch_id
        or approval.get("candidate_sha256") != batch["candidate_sha256"]
        or approval.get("batch_sha256") != sha256_canonical(dict(batch))
    ):
        raise AdoptionError("production adoption needs a signed approval bound to this batch")
    patch = _read_json(ledger.patch_path(batch_id))
    if patch is None or patch.get("contract") != "PatchCollection":
        raise AdoptionError("production adoption needs a collected patch")
    from harness2.core import tree as harness_tree

    summary = harness_tree.diff_summary(
        store.surface, store.tree_of(str(batch["parent_id"])), dict(tree)
    )
    if patch.get("digest") != sha256_canonical(summary) or patch.get("summary") != summary:
        raise AdoptionError("collected patch does not match the candidate tree")
    if not (summary.get("added") or summary.get("removed") or summary.get("modified")):
        raise AdoptionError("collected patch does not change the CAS parent")
    if len(scores) != len(batch["trials"]):
        raise AdoptionError("score is not bound to this batch and candidate")
    for ident, score in zip(batch["trials"], scores):
        require_score_credential(score)
        if not verify_signature(trust, "scorer", score):
            raise AdoptionError("score is not bound to this batch and candidate")
        if score.get("batch_id") != batch_id or score.get("tree_sha256") != ident["tree_sha256"]:
            raise AdoptionError("score is not bound to this batch and candidate")
        if require_independent:
            receipt = _require_scored_execution(run_dir(runs_root, ident), ident, score, trust)
            message = _production_source_error(receipt, trust)
            if message:
                raise AdoptionError(message)


def _require_scored_execution(
    dest: Path, ident: Mapping, score: Mapping, trust: Trust
) -> dict:
    """The execution file whose bytes were scored, read again inside the lock.

    A different file between the score and this read is refused before the
    closed-admission check, so a swapped receipt cannot hide behind it.
    """
    path = dest / "execution.json"
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise AdoptionError("execution receipt bytes do not match the scored digest") from exc
    if hashlib.sha256(raw).hexdigest() != score.get("execution_sha256"):
        raise AdoptionError("execution receipt bytes do not match the scored digest")
    try:
        receipt = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError) as exc:
        raise AdoptionError("execution receipt bytes do not match the scored digest") from exc
    if (
        not isinstance(receipt, dict)
        or raw != canonical(receipt).encode("utf-8")
        or receipt.get("contract") != "ExecutionReceipt"
        or not verify_signature(trust, "execution", receipt)
        or receipt.get("identity") != ident
        or receipt.get("answer_sha256") != score.get("answer_sha256")
    ):
        raise AdoptionError("execution receipt is not bound to the scored trial")
    return receipt


def _library_trust(store: Store, caller: Trust) -> Trust:
    """The trust directory recorded on a production library.

    A caller-selected directory is not that record. This does not create keys:
    a missing directory is a refusal, not a new trust root.
    """
    recorded = store.trust_root
    if recorded is None or not Path(recorded).is_dir():
        raise AdoptionError(
            "production adoption uses the trust root recorded in library.json"
        )
    recorded = Path(recorded).resolve()
    if recorded != Path(caller.root).resolve():
        raise AdoptionError(
            "production adoption uses the trust root recorded in library.json"
        )
    return Trust(recorded)


def adopt(
    store: Store,
    *,
    tree: Mapping[str, str],
    ledger: Ledger,
    trust: Trust,
    batch_id: str,
    runs_root: Path,
    note: str = "",
    ref: str = "stable",
    workspace: str = "",
    user_approval: str = "",
) -> "object":
    """Move ``ref`` only when the sealed batch still compares against the live parent."""
    checked_library = store.library
    if checked_library == "production":
        trust = _library_trust(store, trust)
    batch = _load_signed_batch(ledger, trust, batch_id)
    _hex64(str(batch.get("candidate_sha256") or ""), "candidate_sha256")
    _hex64(str(batch.get("parent_sha256") or ""), "parent_sha256")
    if content_hash(tree) != batch["candidate_digest"] or content_sha256(tree) != batch["candidate_sha256"]:
        raise AdoptionError("candidate tree digest does not match the registered batch")
    try:
        assert_cas_parent(store, batch)
        assert_partition(list(batch["trials"]))
    except TrialError as exc:
        raise AdoptionError(str(exc)) from exc
    for ident in batch["trials"]:
        try:
            frozen = check_identity(ident)
            _assert_snapshot(frozen, _snapshot_for(batch, frozen))
            _refuse_foreign_credential_pair(
                ledger, trust, frozen, run_dir(runs_root, frozen)
            )
            _refuse_replaced_score(ledger, trust, frozen, run_dir(runs_root, frozen))
        except TrialError as exc:
            raise AdoptionError(str(exc)) from exc
    scores = _fresh_scores(trust, batch, runs_root)
    _require_complete(batch, scores)
    stored_mismatch = _stored_scores_mismatch(ledger, scores)
    if stored_mismatch:
        raise AdoptionError(stored_mismatch)
    train = diff_for(batch, scores, "train")
    promotion = diff_for(batch, scores, "promotion")
    expected_train = {ident["task_id"] for ident in batch["trials"] if ident["purpose"] == "train"}
    expected_promotion = {
        ident["task_id"] for ident in batch["trials"] if ident["purpose"] == "promotion"
    }
    if train["shared"] != len(expected_train) or promotion["shared"] != len(expected_promotion):
        raise AdoptionError("not every registered task has a score on both sides")
    if train["net"] <= 0:
        raise AdoptionError(f"train net {train['net']:+d} does not improve on the parent")
    if promotion["net"] < 0:
        raise AdoptionError(f"promotion net {promotion['net']:+d} regressed")
    try:
        persisted = _load_run_checklist(ledger, trust, batch["batch_id"])
    except TrialError as exc:
        raise AdoptionError(str(exc)) from exc
    if _binding_list(persisted) != _binding_list(batch) or len(scores) != len(persisted["trials"]):
        raise AdoptionError("attestation does not match the persisted checklist")
    try:
        for ident in persisted["trials"]:
            check_identity(ident)
            _assert_snapshot(ident, _snapshot_for(persisted, ident))
    except TrialError as exc:
        raise AdoptionError(str(exc)) from exc
    if checked_library == "production":
        _require_production_adoption(
            store,
            batch,
            scores,
            tree,
            runs_root,
            ledger,
            trust,
            user_approval,
            workspace,
        )

    attestation_body = {
        "contract": "Attestation",
        "format_version": FORMAT_VERSION,
        "batch_id": batch["batch_id"],
        "experiment_id": batch["experiment_id"],
        "parent_id": batch["parent_id"],
        "parent_digest": batch["parent_digest"],
        "parent_sha256": batch["parent_sha256"],
        "candidate_digest": batch["candidate_digest"],
        "candidate_sha256": batch["candidate_sha256"],
        "trial_ids": [ident["trial_id"] for ident in batch["trials"]],
        "score_digests": [sha256_canonical(score) for score in scores],
        "train": train,
        "promotion": promotion,
        "signer": "orchestrator",
    }
    bundle = policy_bundle_document(
        payload_kind=HARNESS_PAYLOAD,
        parent_id=batch["parent_id"],
        parent_digest=batch["parent_digest"],
        content_digest=batch["candidate_digest"],
        allowed_fields=sorted(tree),
        scope="harness",
        source_evidence=[batch["batch_id"]],
    )
    with store.ref_lock(ref):
        store.reread()
        if store.library != checked_library:
            raise AdoptionError("library kind changed while adopting; stable was not moved")
        if store.library == "production":
            _library_trust(store, trust)
            _require_production_adoption(
                store,
                batch,
                scores,
                tree,
                runs_root,
                ledger,
                trust,
                user_approval,
                workspace,
                require_independent=True,
            )
        current = store.current(ref)
        parent_full = content_sha256(store.tree_of(current.id))
        if current.id != batch["parent_id"] or current.content_hash != batch["parent_digest"]:
            raise ParentMoved(
                f"stable is {current.id} ({current.content_hash}), not compared parent "
                f"{batch['parent_id']} ({batch['parent_digest']}); re-evaluate"
            )
        if parent_full != batch["parent_sha256"]:
            raise AdoptionError(
                "parent tree sha256 does not match the registered batch; "
                "the 16-character index is not sufficient"
            )
        if store.library == "production":
            _library_trust(store, trust)
        predicted = f"g{store._top + 1:04d}"
        gen = None
        published_ok = False
        attestation = dict(attestation_body)
        attestation["generation"] = predicted
        attestation["signature"] = trust.sign("orchestrator", attestation)
        manifest = generation_manifest_document(
            payload_kind=HARNESS_PAYLOAD,
            workspace=workspace,
            stable_generation=predicted,
            policy_digest=batch["candidate_digest"],
            experience_digest="",
            parent_id=batch["parent_id"],
            parent_digest=batch["parent_digest"],
            signers=["orchestrator", "execution", "scorer"],
            approver="orchestrator" if store.library == "production" else "attested-batch",
            allowed_fields=sorted(tree),
            validation={
                "batch_id": batch["batch_id"],
                "train_net": train["net"],
                "promotion_net": promotion["net"],
            },
            last_good_generation=batch["parent_id"],
        )
        evidence = {
            "attestation.json": canonical(attestation),
            "policy-bundle.json": canonical(bundle),
            "generation-manifest.json": canonical(manifest),
            "train.json": canonical(train),
            "promotion.json": canonical(promotion),
            "heldout.json": canonical(promotion),
        }
        try:
            with store.attested(predicted):
                if store.library == "production":
                    _library_trust(store, trust)
                gen = store.commit(
                    batch["parent_id"],
                    tree,
                    kind="auto",
                    note=note,
                    ref=None,
                    evidence=evidence,
                )
                if gen.id != predicted:
                    raise AdoptionError(
                        "generation id was taken while adopting; stable was not moved"
                    )
                published = store.tree_of(gen.id)
                if (
                    content_hash(published) != batch["candidate_digest"]
                    or content_sha256(published) != batch["candidate_sha256"]
                ):
                    raise AdoptionError("published tree does not match the candidate digest")
                store.set_ref(ref, gen.id, by="auto-commit", reason=note)
                published_ok = True
        except FileExistsError as exc:
            raise AdoptionError(
                "generation id was taken while adopting; stable was not moved"
            ) from exc
        finally:
            if gen is not None and gen.id == predicted and not published_ok:
                current_ref = store.get_ref(ref)
                if current_ref is None or current_ref.generation != gen.id:
                    store._drop_generation(gen.id)
        if store.current(ref).id != gen.id:
            if store.get_ref(ref) and store.get_ref(ref).generation == gen.id:
                store.rollback(batch["parent_id"], name=ref, by="rollback")
            raise AdoptionError("adopt did not publish the predicted generation")
        return gen


def _stored_scores_mismatch(ledger: Ledger, scores: list[dict]) -> str:
    for score in scores:
        path = ledger.score_path(str(score.get("binding_digest") or ""))
        expected = canonical(score).encode("utf-8")
        try:
            actual = path.read_bytes()
        except OSError:
            actual = b""
        if actual != expected:
            return "stored score bytes do not match a fresh score for " + str(score.get("task_id"))
    return ""


def _read_canonical_execution(dest: Path) -> tuple[bytes, dict]:
    """The sealed ``execution.json`` bytes and the document those bytes are.

    Callers that score and authorize must keep this pair. A second read can
    observe a replaced directory.
    """
    path = dest / "execution.json"
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise TrialError("execution receipt file is not canonical bytes") from exc
    try:
        doc = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError) as exc:
        raise TrialError("execution receipt file is not canonical bytes") from exc
    if not isinstance(doc, dict) or raw != canonical(doc).encode("utf-8"):
        raise TrialError("execution receipt file is not canonical bytes")
    return raw, doc


def _canonical_execution_sha256(dest: Path) -> str:
    """SHA-256 of ``execution.json`` when those bytes are canonical JSON.

    Scoring and resume both use this digest. A re-indented file still verifies
    as HMAC, but it is not the credential that was sealed, so it is refused
    before a score is issued.
    """
    raw, _doc = _read_canonical_execution(dest)
    return hashlib.sha256(raw).hexdigest()


def _persist_score(ledger: Ledger, trust: Trust, binding_digest: str, score: Mapping) -> None:
    """A signed receipt lives on the score path. A missing row does not.

    An unsigned diagnostic must not occupy the file resume treats as a
    credential. A later sealed run can then be scored.
    """
    if verify_signature(trust, "scorer", score):
        _atomic_text(ledger.score_path(binding_digest), canonical(score))
        diagnostic = ledger.diagnostic_path(binding_digest)
        if diagnostic.is_file():
            diagnostic.unlink()
        return
    _atomic_text(ledger.diagnostic_path(binding_digest), canonical(dict(score)))


def _legacy_unsigned_diagnostic(raw: bytes) -> dict | None:
    """An unsigned missing-row left on the score path before ``diagnostics/`` existed.

    A file with a signature, a scoreable flag, or non-canonical bytes is not
    this record. Those still have to verify as a signed score.
    """
    try:
        score = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError):
        return None
    if not isinstance(score, dict) or raw != canonical(score).encode("utf-8"):
        return None
    if score.get("signature") not in ("", None):
        return None
    if score.get("contract") != "ScoreReceipt" or score.get("signer") != "scorer":
        return None
    if score.get("scoreable") is not False:
        return None
    return score


def _refuse_foreign_credential_pair(
    ledger: Ledger, trust: Trust, ident: Mapping, dest: Path
) -> None:
    """Refuse a credential pair that was signed for another batch.

    The local checklist, checkpoint, trial row, and artifact stay in place.
    Swapping in an execution receipt and score that verify for a different
    batch must not resume or adopt this trial.
    """
    meta = _read_json(dest / "meta.json")
    if (
        not isinstance(meta, dict)
        or meta.get("binding_digest") != ident.get("binding_digest")
        or not (dest / "answer.txt").is_file()
    ):
        return
    receipt = _read_json(dest / "execution.json")
    if (
        not isinstance(receipt, dict)
        or receipt.get("contract") != "ExecutionReceipt"
        or not verify_signature(trust, "execution", receipt)
    ):
        return
    expected_checklist = ""
    batch_id = str(ident.get("batch_id") or "")
    if batch_id and batch_id != "adhoc":
        try:
            expected_checklist = sha256_canonical(
                _load_run_checklist(ledger, trust, batch_id)
            )
        except TrialError:
            expected_checklist = ""
    got_checklist = receipt.get("checklist_sha256")
    if expected_checklist and not got_checklist:
        raise TrialError("execution credential is not bound to the registered checklist")
    checklist_mismatch = bool(expected_checklist) and got_checklist != expected_checklist
    if receipt.get("identity") != ident or checklist_mismatch:
        raise TrialError("execution credential belongs to another batch")


def _refuse_replaced_score(ledger: Ledger, trust: Trust, ident: Mapping, dest: Path) -> None:
    """Refuse resume when the independent score file is not this execution.

    A credential pair signed for another batch is refused first, while the
    checkpoint and artifact are still this trial's. A missing file has not
    been scored yet. Once a sealed run has a score file, that file has to be
    the canonical signed receipt: its bytes bind the full execution receipt,
    the same answer, and the score body's own digest. Replacing only that
    file leaves the other credentials untouched and is refused.
    """
    _refuse_foreign_credential_pair(ledger, trust, ident, dest)
    if inspect_run(dest, ident, trust) not in ("resume", "terminal"):
        return
    path = ledger.score_path(str(ident.get("binding_digest") or ""))
    if not path.is_file():
        return
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise TrialError("score artifact bytes are not the signed receipt") from exc
    legacy = _legacy_unsigned_diagnostic(raw)
    if legacy is not None:
        diagnostic = ledger.diagnostic_path(str(ident.get("binding_digest") or ""))
        if not diagnostic.is_file():
            _atomic_text(diagnostic, raw.decode("utf-8"))
        path.unlink()
        return
    try:
        score = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError) as exc:
        raise TrialError("score artifact bytes are not the signed receipt") from exc
    if not isinstance(score, dict) or raw != canonical(score).encode("utf-8"):
        raise TrialError("score artifact bytes are not the signed receipt")
    if not verify_signature(trust, "scorer", score):
        raise TrialError("score artifact bytes are not the signed receipt")
    try:
        execution_sha = _canonical_execution_sha256(dest)
        answer_sha = hashlib.sha256((dest / "answer.txt").read_bytes()).hexdigest()
    except TrialError:
        raise
    except OSError as exc:
        raise TrialError("score artifact is not bound to this execution") from exc
    body = {key: value for key, value in score.items() if key not in ("signature", "score_sha256")}
    if (
        score.get("execution_sha256") != execution_sha
        or score.get("answer_sha256") != answer_sha
        or score.get("binding_digest") != ident.get("binding_digest")
        or score.get("score_sha256") != sha256_canonical(body)
    ):
        raise TrialError("score artifact is not bound to this execution")


def export_generation_manifest(store: Store, gen_id: str, trust: Trust, *, workspace: str = "") -> dict:
    """Rebuild the v1 manifest from an attested generation. Research commits have none."""
    path = store.evidence_dir(gen_id) / "attestation.json"
    attestation = _read_json(path)
    if attestation is None:
        raise StoreError(
            f"{gen_id} has no attestation; a research promote cannot be exported as a manifest"
        )
    if not verify_signature(trust, "orchestrator", attestation):
        raise StoreError(f"{gen_id} attestation signature does not verify")
    gen = store.get(gen_id)
    published = store.tree_of(gen.id)
    if gen.content_hash != attestation.get("candidate_digest") or content_sha256(published) != attestation.get(
        "candidate_sha256"
    ):
        raise StoreError(f"{gen_id} tree does not match its attestation")
    if gen.parent != attestation.get("parent_id"):
        raise StoreError(f"{gen_id} parent does not match its attestation")
    on_disk = _read_json(store.evidence_dir(gen_id) / "generation-manifest.json")
    if on_disk is None:
        raise StoreError(f"{gen_id} is missing generation-manifest.json")
    if workspace and on_disk.get("workspace") not in ("", workspace):
        raise StoreError("manifest workspace does not match the requested workspace")
    if on_disk.get("policy_digest") != gen.content_hash:
        raise StoreError("manifest policy digest does not match the tree")
    if on_disk.get("stable_generation") != gen.id:
        raise StoreError("manifest generation id does not match the store")
    return on_disk


__all__ = [
    "AdoptionError",
    "Ledger",
    "ParentMoved",
    "TrialError",
    "Trust",
    "approve_adoption",
    "authorize_execution",
    "collect_patch",
    "adhoc_identity",
    "adopt",
    "assert_cas_parent",
    "assert_frozen_task",
    "assert_partition",
    "diff_for",
    "frozen_task_digests",
    "execute_sealed",
    "export_generation_manifest",
    "inspect_run",
    "new_batch_id",
    "plan_batch",
    "prompt_summary",
    "register_batch",
    "require_score_credential",
    "run_batch",
    "run_dir",
    "score_batch",
    "score_sealed",
    "task_full_digest",
    "task_input_digest",
    "task_output_digest",
    "verify_signature",
]
