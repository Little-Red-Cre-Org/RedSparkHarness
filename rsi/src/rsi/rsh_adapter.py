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

"""RSH Stage-3 task and policy-candidate adapter.

Consumes only admitted ``TaskEvidence.v1`` observations and Stage-1 product
policy fields (``checklist``, ``contextPreferences``, ``toolGuidance``).
Rejects internal ``rsi.contracts`` documents, ``ReplayReceipt.v1``, OpenCode
trees, and ungranted or tampered evidence without writing to any store.
"""

from __future__ import annotations

import json
import shutil
import tempfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any, Callable, Mapping, Sequence

from harness2.core import tree as harness_tree
from harness2.core.spec import BenchPrompts, BenchSpec, ChannelSpec
from harness2.core.tree import SurfaceSpec, Tree

from .contracts import rsh_session_policy_ok, sha256_canonical
from .export_v1 import (
    MAX_POLICY_BYTES,
    POLICY_FIELDS,
    ExportError,
    StrictJsonError,
    _pretty,
    _validate_experience,
    _validate_policy,
    parse_strict_json,
    refuse_internal_document,
)
from .store import content_sha256
from .task_evidence import (
    ASSERTION_NAME_RE,
    TASK_EVIDENCE_SCHEMA,
    TaskEvidenceError,
    _find_git_root,
    _is_disjoint_path,
    _load_and_match_live_grant,
    _resolve_git_head,
    admission_error,
    load_revocations,
    load_strict_json_file,
    sensitive_violation,
    walk_strings,
)

RSH_POLICY_FILE = "policy.json"

#: Editable Stage-1 RSH product policy surface (only ``policy.json``).
RSH_POLICY_SURFACE = SurfaceSpec(
    name="rsh-policy-v1",
    always_on=(RSH_POLICY_FILE,),
    always_on_max=MAX_POLICY_BYTES,
    always_on_cap_reason="RSH Stage-1 policy.json is capped at 32 KiB",
    skill_dir=".rsh-disabled-skills",
    skill_name_rule="RSH Stage-1 policies cannot add skills",
    trigger_hint="",
    autotrigger_file=RSH_POLICY_FILE,
    trigger_line="",
    subagent_requires_mode=False,
    plugin_dir=None,
    hooks_file=None,
    reject_empty_always_on=True,
)

_FORBIDDEN_INPUT_SCHEMAS = frozenset(
    {
        "ReplayReceipt.v1",
        "TaskEvidenceAudit.v1",
        "RevocationList.v1",
    }
)
_FORBIDDEN_CONTRACTS = frozenset(
    {
        "ExecutionReceipt",
        "ScoreReceipt",
        "ReplayReceipt",
        "GenerationManifest",
        "PolicyBundle",
        "Attestation",
        "TrialBatch",
    }
)
_LEGACY_PRODUCT_MD_FILES = frozenset(
    {"checklist.md", "context_preferences.md", "tool_guidance.md"}
)


class RshAdapterError(RuntimeError):
    """Raised when RSH evidence or candidate policy violates Stage-3 contracts."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code


@dataclass(frozen=True)
class RshAdmittedSample:
    """Sanitized ``TaskEvidence.v1`` metadata admitted for candidate generation."""

    evidence_id: str
    workspace_scope: str
    repo_snapshot: str
    goal: str
    allowed_context: tuple[str, ...]
    redacted_result: dict[str, Any]
    failure_class: str
    assertion_name: str
    assertion_version: str
    grant_id: str
    evidence_path: Path
    grants_path: Path
    revocations_path: Path
    workspace_root: Path
    evidence_digest: str
    grant_digest: str

    def trial_source(self) -> dict[str, Any]:
        """Return digests and source locations for checklist verification by the operator."""
        return {
            "evidence_id": self.evidence_id,
            "workspace_scope": self.workspace_scope,
            "repo_snapshot": self.repo_snapshot,
            "goal": self.goal,
            "assertion_name": self.assertion_name,
            "assertion_version": self.assertion_version,
            "grant_id": self.grant_id,
            "evidence_digest": self.evidence_digest,
            "grant_digest": self.grant_digest,
            "observation_digest": sha256_canonical(self.to_sanitized_dict()),
            "evidence_path": str(self.evidence_path),
            "grants_path": str(self.grants_path),
            "revocations_path": str(self.revocations_path),
            "workspace_root": str(self.workspace_root),
        }

    def to_sanitized_dict(self) -> dict[str, Any]:
        """Return only redacted structural observation fields (never secrets or oracles)."""
        return {
            "schema": TASK_EVIDENCE_SCHEMA,
            "evidence_id": self.evidence_id,
            "workspace_scope": self.workspace_scope,
            "repo_snapshot": self.repo_snapshot,
            "goal": self.goal,
            "allowed_context": list(self.allowed_context),
            "redacted_result": dict(self.redacted_result),
            "failure_class": self.failure_class,
            "assertion_ref": {
                "name": self.assertion_name,
                "version": self.assertion_version,
            },
        }


@dataclass(frozen=True)
class RshPolicyCandidate:
    """Validated Stage-1 product policy candidate and optional proposal experience."""

    policy: dict[str, Any]
    allowed_fields: tuple[str, ...]
    diff_summary: dict[str, Any]
    baseline_sha256: str
    experience: dict[str, Any] | None = None
    admitted_samples: tuple[RshAdmittedSample, ...] = ()
    proposer_model: str | None = None

    @property
    def source_evidence(self) -> tuple[str, ...]:
        """The admitted observation IDs used by the proposal."""
        return tuple(sample.evidence_id for sample in self.admitted_samples)

    def to_tree(self) -> Tree:
        """Serialize the candidate policy into the single-file CAS surface tree."""
        return policy_tree_from_doc(self.policy)


@dataclass(frozen=True)
class RshProposalOutcome:
    """Result of Stage-3 candidate generation (empty candidate on rejected evidence)."""

    ok: bool
    candidate: RshPolicyCandidate | None
    policy_tree: Tree
    reason: str
    admitted_evidence: tuple[RshAdmittedSample, ...] = ()


@dataclass(frozen=True)
class RshTaskSpec:
    """One RSH task registered for isolated execution (never carries hidden oracle data)."""

    id: str
    domain: str
    prompt: str
    repo_snapshot: str
    repo_path: Path
    assertion_name: str
    assertion_version: str
    entry_profile: str = "native-headless"
    note: str = ""
    source_evidence_id: str | None = None
    behavior_file: str = "behavior.py"

    def __post_init__(self) -> None:
        if not ASSERTION_NAME_RE.fullmatch(self.assertion_name):
            raise ValueError("RSH task assertion_name must be a local assertion identifier")
        file = PurePosixPath(self.behavior_file)
        if file.is_absolute() or ".." in file.parts or file.suffix != ".py" or str(file) != self.behavior_file:
            raise ValueError("RSH task behavior_file must be a normalized checkout-relative Python file")
        if self.entry_profile not in ("native-headless", "native-sdk"):
            raise ValueError(
                f"unsupported RSH entry_profile {self.entry_profile!r}; "
                "expected 'native-headless' or 'native-sdk'"
            )


class _RshPolicySubstrate:
    name = "rsh"

    def surface(self) -> SurfaceSpec:
        return RSH_POLICY_SURFACE


def policy_tree_from_doc(policy: Mapping[str, Any]) -> Tree:
    """Validate ``policy`` and serialize it to ``{'policy.json': ...}``."""
    validated = validate_rsh_policy_doc(policy)
    raw = _pretty(validated).decode("utf-8")
    if len(raw.encode("utf-8")) > MAX_POLICY_BYTES:
        raise RshAdapterError("oversized-policy", "policy.json exceeds 32 KiB")
    return {RSH_POLICY_FILE: raw}


def validate_rsh_policy_doc(doc: object) -> dict[str, Any]:
    """Validate one Stage-1 product policy object against ``export_v1`` rules."""
    if not isinstance(doc, Mapping):
        raise RshAdapterError("invalid-policy", "policy must be a JSON object")
    if rsh_session_policy_ok(doc):
        raise RshAdapterError("internal-document", "internal contracts documents are refused")
    try:
        refuse_internal_document(doc)
    except ExportError as exc:
        raise RshAdapterError("internal-document", str(exc)) from exc
    if doc.get("schema") in _FORBIDDEN_INPUT_SCHEMAS:
        raise RshAdapterError("forbidden-schema", f"{doc.get('schema')} is not a product policy")
    raw = json.dumps(dict(doc), ensure_ascii=False).encode("utf-8")
    if len(raw) > MAX_POLICY_BYTES:
        raise RshAdapterError("oversized-policy", "policy.json exceeds 32 KiB")
    try:
        parsed = parse_strict_json(raw, ascii_keys=False)
        _validate_policy(parsed, list(POLICY_FIELDS))
    except (StrictJsonError, ExportError) as exc:
        raise RshAdapterError("invalid-policy", str(exc)) from exc
    return parsed


def validate_rsh_experience_doc(doc: object) -> dict[str, Any]:
    """Validate an optional Stage-1 ``experience.json`` snapshot (never injected into prompts)."""
    if not isinstance(doc, Mapping):
        raise RshAdapterError("invalid-experience", "experience must be a JSON object")
    try:
        refuse_internal_document(doc)
        raw = json.dumps(dict(doc), ensure_ascii=False).encode("utf-8")
        if len(raw) > MAX_POLICY_BYTES:
            raise RshAdapterError("oversized-experience", "experience.json exceeds 32 KiB")
        parsed = parse_strict_json(raw, ascii_keys=True)
        _validate_experience(parsed)
    except (StrictJsonError, ExportError) as exc:
        raise RshAdapterError("invalid-experience", str(exc)) from exc
    return parsed


def parse_rsh_policy_tree(tree: Mapping[str, str]) -> dict[str, Any]:
    """Validate a CAS tree contains only valid ``policy.json`` and return the parsed object."""
    if not isinstance(tree, Mapping) or set(tree) != {RSH_POLICY_FILE}:
        extra = sorted(key for key in (tree or {}) if key != RSH_POLICY_FILE)
        if any(name in _LEGACY_PRODUCT_MD_FILES for name in extra):
            raise RshAdapterError(
                "legacy-markdown-policy",
                "contracts.py markdown policy files are not the Stage-1 product format",
            )
        raise RshAdapterError(
            "invalid-surface",
            f"RSH policy tree must contain only {RSH_POLICY_FILE}; got {sorted(tree or {})}",
        )
    raw = str(tree[RSH_POLICY_FILE]).encode("utf-8")
    if len(raw) > MAX_POLICY_BYTES:
        raise RshAdapterError("oversized-policy", "policy.json exceeds 32 KiB")
    try:
        parsed = parse_strict_json(raw, ascii_keys=False)
    except StrictJsonError as exc:
        raise RshAdapterError("invalid-policy", str(exc)) from exc
    return validate_rsh_policy_doc(parsed)


def _reject_non_evidence_object(doc: Mapping[str, Any]) -> None:
    schema = doc.get("schema")
    contract = doc.get("contract")
    if schema in _FORBIDDEN_INPUT_SCHEMAS:
        raise RshAdapterError(
            "non-evidence-credential",
            f"{schema} is not admitted TaskEvidence.v1 and cannot replace evidence or scoring",
        )
    if contract in _FORBIDDEN_CONTRACTS or "payload_kind" in doc:
        raise RshAdapterError(
            "internal-document",
            "internal rsi.contracts records cannot be consumed as TaskEvidence.v1",
        )
    if rsh_session_policy_ok(doc):
        raise RshAdapterError("internal-document", "internal contract refused")


def admit_rsh_evidence(
    evidence_path: Path,
    *,
    grants_path: Path,
    revocations_path: Path,
    workspace_root: Path,
    pinned_repo_snapshot: str,
    pinned_workspace_scope: str,
    oracle_sha: str,
    now_utc: str,
    vocab: Mapping[str, Any] | None = None,
    oracle_name: str | None = None,
) -> RshAdmittedSample:
    """Strictly verify and admit one ``TaskEvidence.v1`` file from an isolated store."""
    try:
        if not workspace_root.exists() or not workspace_root.is_dir():
            raise RshAdapterError("untrusted-path", "workspace_root must exist")
        canonical_workspace = workspace_root.resolve()
        ws_git_root = _find_git_root(canonical_workspace)
        for trusted in (evidence_path, grants_path, revocations_path):
            if not _is_disjoint_path(trusted, canonical_workspace) or not _is_disjoint_path(
                trusted, ws_git_root
            ):
                raise RshAdapterError(
                    "untrusted-path", "evidence, grants, and revocations must sit outside workspace"
                )
        doc = load_strict_json_file(evidence_path)
        _reject_non_evidence_object(doc)
        for text in walk_strings(doc):
            hit = sensitive_violation(text)
            if hit is not None:
                raise RshAdapterError(hit, "sensitive string rejected in task evidence")
        actual_head = _resolve_git_head(canonical_workspace)
        if actual_head != pinned_repo_snapshot:
            raise RshAdapterError("unpinned-snapshot", "workspace Git HEAD does not match pinned snapshot")
        revocations = load_revocations(revocations_path)
        assertion = doc.get("assertion_ref")
        if not isinstance(assertion, Mapping):
            raise RshAdapterError("assertion-ref", "missing assertion_ref")
        ev_assertion_name = str(assertion.get("name") or "")
        if oracle_name is not None and ev_assertion_name != oracle_name:
            raise RshAdapterError("assertion-name", "assertion_ref.name does not match expected assertion")
        auth = doc.get("authorization")
        if not isinstance(auth, Mapping) or not isinstance(auth.get("grant_id"), str):
            raise RshAdapterError("authorization", "missing authorization grant_id")
        grant_id = str(auth["grant_id"])
        live_grant = _load_and_match_live_grant(
            grants_path,
            canonical_workspace=canonical_workspace,
            pinned_workspace_scope=pinned_workspace_scope,
            live_grant_id=grant_id,
            pinned_repo_snapshot=pinned_repo_snapshot,
            oracle_name=ev_assertion_name,
            oracle_sha=oracle_sha,
            now_utc=now_utc,
        )
        err = admission_error(
            doc,
            vocab,
            now_utc=now_utc,
            oracle_sha=oracle_sha,
            revocations=revocations,
            pinned_repo_snapshot=pinned_repo_snapshot,
            pinned_workspace_scope=pinned_workspace_scope,
            live_grant_id=grant_id,
        )
        if err is not None:
            raise RshAdapterError(err, f"evidence admission failed: {err}")
        granted_context = live_grant.get("allowedContext")
        if (
            live_grant.get("goal") != doc["goal"]
            or not isinstance(granted_context, list)
            or not all(isinstance(item, str) for item in granted_context)
            or list(dict.fromkeys(granted_context)) != doc["allowed_context"]
            or live_grant.get("authorization") != auth
        ):
            raise RshAdapterError("authorization", "observation does not match its live grant")
    except TaskEvidenceError as exc:
        raise RshAdapterError(exc.code, str(exc)) from None

    return RshAdmittedSample(
        evidence_id=str(doc["evidence_id"]),
        workspace_scope=str(doc["workspace_scope"]),
        repo_snapshot=str(doc["repo_snapshot"]),
        goal=str(doc["goal"]),
        allowed_context=tuple(str(item) for item in doc["allowed_context"]),
        redacted_result=dict(doc["redacted_result"]),
        failure_class=str(doc["failure_class"]),
        assertion_name=str(doc["assertion_ref"]["name"]),
        assertion_version=str(doc["assertion_ref"]["version"]),
        grant_id=str(doc["authorization"]["grant_id"]),
        evidence_path=evidence_path.absolute(),
        grants_path=grants_path.absolute(),
        revocations_path=revocations_path.absolute(),
        workspace_root=canonical_workspace,
        evidence_digest=sha256_canonical(doc),
        grant_digest=sha256_canonical(live_grant),
    )


def _policy_diff_summary(baseline: Mapping[str, Any], candidate: Mapping[str, Any]) -> dict[str, Any]:
    changed_fields: list[str] = []
    for name in POLICY_FIELDS:
        if baseline.get(name) != candidate.get(name):
            changed_fields.append(name)
    return {
        "changed_fields": changed_fields,
        "added": [name for name in changed_fields if name not in baseline],
        "removed": [name for name in changed_fields if name not in candidate],
        "modified": [name for name in changed_fields if name in baseline and name in candidate],
    }


def _default_proposal_prompt(
    samples: Sequence[RshAdmittedSample],
    baseline_policy: Mapping[str, Any],
) -> str:
    payload = {
        "allowed_fields": list(POLICY_FIELDS),
        "baseline_policy": dict(baseline_policy),
        "admitted_evidence": [sample.to_sanitized_dict() for sample in samples],
    }
    return (
        "# PROPOSE ONE RSH STAGE-1 POLICY EDIT\n\n"
        "Edit ONLY `policy.json` using fields from `checklist`, `contextPreferences`, "
        "and `toolGuidance`. Never include system prompts, tools, scripts, budgets, "
        "network settings, secrets, or hidden oracle expectations.\n\n"
        + json.dumps(payload, indent=2, ensure_ascii=False)
    )


class RshTaskAdapter:
    """Adapter exposing admitted RSH tasks and Harness²-style policy candidate generation.

    Never delegates to ``rsi.taskset.TaskSetAdapter`` and never embeds reference
    assertions inside the candidate context or editable surface.
    """

    def __init__(
        self,
        *,
        workspace_scope: str,
        workspace_root: Path,
        tasks: Sequence[RshTaskSpec],
        base_policy: Mapping[str, Any],
        base_experience: Mapping[str, Any] | None = None,
        runs_root: Path | None = None,
        execute_fn: Callable[[RshTaskSpec, Tree, str, int | None], Path] | None = None,
        score_fn: Callable[[Path, str], dict | None] | None = None,
    ) -> None:
        self.workspace_scope = workspace_scope
        self.workspace_root = Path(workspace_root)
        self._tasks = list(tasks)
        self.by_id = {task.id: task for task in self._tasks}
        self._base_policy = validate_rsh_policy_doc(base_policy)
        self._base_experience = (
            validate_rsh_experience_doc(base_experience) if base_experience is not None else None
        )
        self.substrate = _RshPolicySubstrate()
        self.runs_root = Path(runs_root) if runs_root is not None else self.workspace_root.parent / "runs"
        self._execute_fn = execute_fn
        self._score_fn = score_fn
        self.spec = BenchSpec(
            name="rsh-p3",
            runs_root=self.runs_root,
            install_mode="workspace_agents_md",
            prompts=BenchPrompts(
                work="Resolve RSH workspace failures using Stage-1 advisory policy fields.",
                domain_word="workflow",
            ),
            channels={
                "proposer": ChannelSpec("opencode", "offline/rsh-proposer"),
                "selector": ChannelSpec("opencode", "offline/rsh-selector"),
            },
            state_deliverable=True,
        )

    def tasks(self, split: str = "all") -> list[str]:
        del split
        return [task.id for task in self._tasks]

    def domain_of(self, task_id: str) -> str:
        return self.by_id[task_id].domain

    def task_prompt(self, task_id: str) -> str:
        return self.by_id[task_id].prompt

    def task_files(self, task_id: str) -> Path | None:
        return self.by_id[task_id].repo_path

    def base_harness(self) -> Path:
        dest = self.runs_root / ".base-policy"
        harness_tree.write_tree(RSH_POLICY_SURFACE, policy_tree_from_doc(self._base_policy), dest, stubs=False)
        return dest

    def validate_tree(self, tree: dict[str, str]) -> None:
        parse_rsh_policy_tree(tree)

    def execute(
        self, task_id: str, harness_dir: Path | None, run_id: str, *, timeout: int | None = None
    ) -> Path:
        if self._execute_fn is None:
            raise RshAdapterError(
                "missing-executor",
                "RshTaskAdapter requires an isolated RSH trial executor; TaskSetAdapter is forbidden",
            )
        task = self.by_id[task_id]
        tree = (
            policy_tree_from_doc(self._base_policy)
            if harness_dir is None
            else harness_tree.read_tree(RSH_POLICY_SURFACE, harness_dir)
        )
        parse_rsh_policy_tree(tree)
        return self._execute_fn(task, tree, run_id, timeout)

    def delivered(self, run_dir: Path) -> bool:
        return (Path(run_dir) / "execution.json").is_file() and (Path(run_dir) / "patch.diff").is_file()

    def trajectory(self, run_dir: Path, *, obs_trunc: int) -> str:
        path = Path(run_dir) / "trajectory.md"
        if not path.is_file():
            return "(no trajectory)"
        return path.read_text(encoding="utf-8", errors="replace")[:obs_trunc]

    def deliverable_text(self, run_dir: Path) -> str:
        path = Path(run_dir) / "answer.txt"
        if not path.is_file():
            return ""
        return path.read_text(encoding="utf-8", errors="replace")

    def score(self, run_dir: Path, task_id: str) -> dict | None:
        """Delegate only to an independent external scorer; ``None`` means grading failed."""
        if self._score_fn is None:
            return None
        return self._score_fn(Path(run_dir), task_id)

    def propose_candidate(
        self,
        *,
        evidence_paths: Sequence[Path],
        grants_path: Path,
        revocations_path: Path,
        oracle_sha_by_name: Mapping[str, str],
        now_utc: str,
        baseline_policy: Mapping[str, Any] | None = None,
        experience: Mapping[str, Any] | None = None,
        proposer_fn: Callable[[dict[str, Any]], Mapping[str, Any] | None] | None = None,
        harness2_proposer: Any = None,
    ) -> RshProposalOutcome:
        """Admit ``evidence_paths`` and propose one Stage-1 policy candidate.

        Missing, unauthorized, cross-workspace, revoked, or hash-mismatched
        evidence returns an empty candidate (``ok=False``, ``candidate=None``)
        without touching any store.
        """
        if not evidence_paths:
            return RshProposalOutcome(
                ok=False,
                candidate=None,
                policy_tree={},
                reason="missing-evidence",
            )
        admitted: list[RshAdmittedSample] = []
        for path in evidence_paths:
            try:
                raw_doc = load_strict_json_file(path)
                _reject_non_evidence_object(raw_doc)
                assertion = raw_doc.get("assertion_ref")
                a_name = str(assertion.get("name") or "") if isinstance(assertion, Mapping) else ""
                expected_sha = oracle_sha_by_name.get(a_name, "")
                if not expected_sha:
                    return RshProposalOutcome(
                        ok=False,
                        candidate=None,
                        policy_tree={},
                        reason="assertion-mismatch",
                    )
                repo_snapshot = str(raw_doc.get("repo_snapshot") or "")
                sample = admit_rsh_evidence(
                    path,
                    grants_path=grants_path,
                    revocations_path=revocations_path,
                    workspace_root=self.workspace_root,
                    pinned_repo_snapshot=repo_snapshot,
                    pinned_workspace_scope=self.workspace_scope,
                    oracle_sha=expected_sha,
                    now_utc=now_utc,
                    oracle_name=a_name,
                )
            except (TaskEvidenceError, RshAdapterError) as exc:
                code = exc.code if hasattr(exc, "code") else "rejected"
                return RshProposalOutcome(
                    ok=False,
                    candidate=None,
                    policy_tree={},
                    reason=str(code),
                )
            admitted.append(sample)

        base_doc = validate_rsh_policy_doc(
            baseline_policy if baseline_policy is not None else self._base_policy
        )
        base_exp = (
            validate_rsh_experience_doc(experience)
            if experience is not None
            else self._base_experience
        )

        proposal_context = {
            "workspace_scope": self.workspace_scope,
            "allowed_fields": list(POLICY_FIELDS),
            "baseline_policy": base_doc,
            "admitted_evidence": [item.to_sanitized_dict() for item in admitted],
        }

        raw_proposal: Mapping[str, Any] | None = None
        if proposer_fn is not None:
            raw_proposal = proposer_fn(proposal_context)
        elif harness2_proposer is not None:
            raw_proposal = self._call_harness2_proposer(
                harness2_proposer, admitted, base_doc, base_exp
            )
        else:
            return RshProposalOutcome(
                ok=False,
                candidate=None,
                policy_tree={},
                reason="no-proposer",
                admitted_evidence=tuple(admitted),
            )

        if raw_proposal is None:
            return RshProposalOutcome(
                ok=False,
                candidate=None,
                policy_tree={},
                reason="empty-proposal",
                admitted_evidence=tuple(admitted),
            )

        # Accept either {"policy": ..., "experience": ...} or a direct policy dict.
        if "policy" in raw_proposal and isinstance(raw_proposal["policy"], Mapping):
            extra_keys = set(raw_proposal) - {"policy", "experience"}
            if extra_keys:
                raise RshAdapterError(
                    "invalid-proposal",
                    f"proposal wrapper rejects unexpected keys: {sorted(extra_keys)}",
                )
            candidate_policy = validate_rsh_policy_doc(raw_proposal["policy"])
            candidate_exp = (
                validate_rsh_experience_doc(raw_proposal["experience"])
                if raw_proposal.get("experience") is not None
                else base_exp
            )
        else:
            candidate_policy = validate_rsh_policy_doc(raw_proposal)
            candidate_exp = base_exp

        diff = _policy_diff_summary(base_doc, candidate_policy)
        if not diff["changed_fields"]:
            return RshProposalOutcome(
                ok=False,
                candidate=None,
                policy_tree={},
                reason="no-change",
                admitted_evidence=tuple(admitted),
            )

        allowed = tuple(field for field in POLICY_FIELDS if field in candidate_policy)
        candidate = RshPolicyCandidate(
            policy=candidate_policy,
            allowed_fields=allowed,
            diff_summary=diff,
            baseline_sha256=content_sha256(policy_tree_from_doc(base_doc)),
            experience=candidate_exp,
            admitted_samples=tuple(admitted),
            proposer_model=(
                getattr(getattr(harness2_proposer, "spec", None), "model", None) if proposer_fn is None else None
            ),
        )
        return RshProposalOutcome(
            ok=True,
            candidate=candidate,
            policy_tree=candidate.to_tree(),
            reason="proposed",
            admitted_evidence=tuple(admitted),
        )

    def _call_harness2_proposer(
        self,
        proposer: Any,
        samples: Sequence[RshAdmittedSample],
        base_doc: Mapping[str, Any],
        base_exp: Mapping[str, Any] | None,
    ) -> Mapping[str, Any] | None:
        """Invoke a Harness² ``Proposer`` over a temporary context holding only sanitized files."""
        tmp = Path(tempfile.mkdtemp(prefix="rsh-p3-prop-ctx-"))
        try:
            harness_dir = tmp / "harness"
            harness_dir.mkdir(parents=True)
            (harness_dir / RSH_POLICY_FILE).write_bytes(_pretty(base_doc))
            (tmp / "admitted_evidence.json").write_text(
                json.dumps([item.to_sanitized_dict() for item in samples], indent=2),
                encoding="utf-8",
            )
            mission = _default_proposal_prompt(samples, base_doc)
            reply = proposer.call(
                mission,
                tmp,
                f"rsh-p3-{samples[0].evidence_id}",
                harvest="context/harness",
            )
            if reply.workspace is None:
                return None
            policy_path = Path(reply.workspace) / RSH_POLICY_FILE
            if not policy_path.is_file():
                return None
            parsed = parse_strict_json(policy_path.read_bytes(), ascii_keys=False)
            exp_path = Path(reply.workspace) / "experience.json"
            if exp_path.is_file():
                exp_doc = parse_strict_json(exp_path.read_bytes(), ascii_keys=True)
                return {"policy": parsed, "experience": exp_doc}
            return {"policy": parsed, "experience": base_exp}
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


__all__ = [
    "RSH_POLICY_FILE",
    "RSH_POLICY_SURFACE",
    "RshAdapterError",
    "RshAdmittedSample",
    "RshPolicyCandidate",
    "RshProposalOutcome",
    "RshTaskAdapter",
    "RshTaskSpec",
    "admit_rsh_evidence",
    "parse_rsh_policy_tree",
    "policy_tree_from_doc",
    "validate_rsh_experience_doc",
    "validate_rsh_policy_doc",
]
