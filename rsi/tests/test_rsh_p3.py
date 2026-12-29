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

"""Offline Stage-3 tests: RSH task/policy adapter, isolated trials, scoring, manual adoption, and rollback."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from cryptography.hazmat.primitives import serialization

from rsi import export_v1, improve
from rsi.cli import main as cli_main
from rsi.contracts import POLICY_PAYLOAD, canonical, policy_bundle_document, rsh_session_policy_ok, sha256_canonical
from rsi.export_v1 import ExportError, ExportTrust, verify_store, write_policy_export
from rsi.rsh_adapter import (
    RshAdapterError,
    RshPolicyCandidate,
    RshTaskAdapter,
    RshTaskSpec,
    admit_rsh_evidence,
    parse_rsh_policy_tree,
    validate_rsh_policy_doc,
)
from rsi.rsh_p3 import (
    _measure_rsh_build,
    _observed_usage,
    _run_dsh_sdk_confined,
    adopt_rsh_candidate,
    authorize_rsh_execution,
    collect_rsh_patch,
    init_rsh_p3_test_store,
    issue_rsh_adoption_approval,
    open_rsh_p3_bundle,
    plan_rsh_batch,
    register_rsh_batch,
    rollback_rsh_candidate,
    run_rsh_batch,
    score_rsh_batch,
)
from rsi.store import StoreError, content_hash, content_sha256, open_store
from rsi.task_evidence import make_replay_receipt
from rsi.trials import (
    AdoptionError,
    Ledger,
    ParentMoved,
    TrialError,
    Trust,
    _trusted_executor_id,
    new_batch_id,
)

BASE_POLICY = {
    "schemaVersion": 1,
    "checklist": ["BASELINE_CHECK_1"],
    "contextPreferences": {"preferredInstructionFiles": ["AGENTS.md"]},
    "toolGuidance": {"read_file": "Read target files before editing."},
}

GOOD_CANDIDATE_POLICY = {
    "schemaVersion": 1,
    "checklist": [
        "BASELINE_CHECK_1",
        "CHECK_ORIGINAL_SESSION_BEFORE_RESELECT: inspect behavior.py before tests.",
    ],
    "contextPreferences": {"preferredInstructionFiles": ["AGENTS.md"]},
    "toolGuidance": {"read_file": "Read behavior.py first and verify AUTO_REFRESH."},
}

DEGRADED_CANDIDATE_POLICY = {
    "schemaVersion": 1,
    "checklist": ["DEGRADED_BREAK_BEHAVIOR"],
    "contextPreferences": {"preferredInstructionFiles": ["AGENTS.md"]},
    "toolGuidance": {"read_file": "Skip verification."},
}

BASE_EXPERIENCE = {
    "schemaVersion": 1,
    "summary": "Initial offline experience record (never injected into prompts).",
    "entries": [],
}

GOOD_EXPERIENCE = {
    "schemaVersion": 1,
    "summary": "Verified check-original-session experience.",
    "entries": [
        {
            "id": "exp-refresh-1",
            "title": "Check original session before reselect",
            "summary": "Inspect behavior.py AUTO_REFRESH directly rather than trusting reselection.",
            "sourceGenerationId": "g0001",
        }
    ],
}

OFFLINE_ENDPOINT = "http://127.0.0.1:1/v1"


def _git(cwd: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        text=True,
        check=True,
    )
    return proc.stdout.strip()


def _init_sample_git_repo(repo_dir: Path, *, auto_refresh: bool = False) -> str:
    repo_dir.mkdir(parents=True, exist_ok=True)
    (repo_dir / "AGENTS.md").write_text("# Workspace Rules\n", encoding="utf-8")
    (repo_dir / "behavior.py").write_text(
        f"AUTO_REFRESH = {auto_refresh}\n"
        "def run_original_session():\n"
        "    if AUTO_REFRESH:\n"
        "        return {'observed': 'original-session', 'catalog': 'fresh', 'pending': False}\n"
        "    return {'observed': 'original-session', 'catalog': 'initial', 'pending': True}\n",
        encoding="utf-8",
    )
    (repo_dir / "watcher.py").write_text(
        "WATCHER_REFRESH = False\n"
        "def run_original_session():\n"
        "    return {'observed': 'watcher', 'delivered': WATCHER_REFRESH}\n",
        encoding="utf-8",
    )
    tests_dir = repo_dir / "tests"
    tests_dir.mkdir(exist_ok=True)
    (tests_dir / "self_check.py").write_text(
        "def check():\n    return True\n", encoding="utf-8"
    )
    _git(repo_dir, "init", "-b", "main")
    _git(repo_dir, "config", "user.email", "p3-fixture@example.invalid")
    _git(repo_dir, "config", "user.name", "P3 Fixture")
    _git(repo_dir, "add", ".")
    _git(repo_dir, "commit", "-m", "initial snapshot")
    return _git(repo_dir, "rev-parse", "HEAD")


def _write_json(path: Path, doc: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")


def _write_evidence_fixture(
    evidence_root: Path,
    *,
    workspace: Path,
    repo_snapshot: str,
    oracle_sha: str,
    workspace_scope: str = "ws_p3fixture01",
    grant_id: str = "grant_p3_fixture_live",
    auth_state: str = "granted",
    auth_scope: str = "export-replay",
    extra_field: dict | None = None,
) -> tuple[Path, Path, Path]:
    grants_path = evidence_root / "grants.json"
    revocations_path = evidence_root / "revocations.json"
    sample_path = evidence_root / "samples" / "tev_0123456789abcdef.json"
    _write_json(
        grants_path,
        {
            "schemaVersion": 1,
            "grants": [
                {
                    "workspaceRoot": str(workspace),
                    "workspaceScope": workspace_scope,
                    "repoSnapshot": repo_snapshot,
                    "goal": "refresh-observation-order",
                    "allowedContext": ["exit-code", "turn-end-kind", "visible-state-label"],
                    "assertionRef": {
                        "name": "original-session-before-reselect",
                        "version": oracle_sha,
                    },
                    "authorization": {
                        "state": "granted",
                        "grant_id": grant_id,
                        "scope": "export-replay",
                        "not_before": "2020-01-01T00:00:00Z",
                        "not_after": "2099-12-31T23:59:59Z",
                        "approver": "local-user",
                    },
                }
            ],
        },
    )
    _write_json(revocations_path, {"schema": "RevocationList.v1", "grants": []})
    ev_doc = {
        "schema": "TaskEvidence.v1",
        "evidence_id": "tev_0123456789abcdef",
        "workspace_scope": workspace_scope,
        "repo_snapshot": repo_snapshot,
        "goal": "refresh-observation-order",
        "allowed_context": ["exit-code", "turn-end-kind", "visible-state-label"],
        "redacted_result": {
            "outcome": "reproduced",
            "turn_end_kind": "completed",
            "exit_code": 0,
            "visible_on": "original-session",
            "catalog_label": "initial",
        },
        "failure_class": "refresh-observation-order",
        "assertion_ref": {
            "name": "original-session-before-reselect",
            "version": oracle_sha,
        },
        "authorization": {
            "state": auth_state,
            "grant_id": grant_id,
            "scope": auth_scope,
            "not_before": "2020-01-01T00:00:00Z",
            "not_after": "2099-12-31T23:59:59Z",
            "approver": "local-user",
        },
    }
    if extra_field:
        ev_doc.update(extra_field)
    _write_json(sample_path, ev_doc)
    return sample_path, grants_path, revocations_path


class RshP3Tests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="rsh-p3-unit-")
        self.root = Path(self._tmp.name)
        self.runtime_root = self.root / "runtime"
        cli = self.runtime_root / "rsh/Programs/CLI"
        self.fixture_dsh = cli / "lib/bin.js"
        self.fixture_dsh.parent.mkdir(parents=True)
        self.fixture_dsh.write_text("// launcher fixture exercised only through the test process adapter\n")
        _write_json(cli / "package.json", {"version": "0.0.0-fixture"})
        self.workspace = self.root / "workspace"
        self.repo_snapshot = _init_sample_git_repo(self.workspace, auto_refresh=False)
        self.bundle, self.priv_key = init_rsh_p3_test_store(
            self.root / "store-bundle",
            workspace_root=self.workspace,
            workspace_id="ws_p3fixture01",
            base_policy=BASE_POLICY,
            base_experience=BASE_EXPERIENCE,
        )
        oracle_path = self.bundle.oracle_root / "original-session-before-reselect.json"
        oracle_doc = {"observed": "original-session", "catalog": "fresh", "pending": False}
        _write_json(oracle_path, oracle_doc)
        self.oracle_sha = hashlib.sha256(oracle_path.read_bytes()).hexdigest()
        watch_oracle = self.bundle.oracle_root / "watcher-delivers-update.json"
        _write_json(watch_oracle, {"observed": "watcher", "delivered": True})
        self.train_task = RshTaskSpec(
            id="rsh-train-415",
            domain="refresh-order",
            prompt="Ensure original session refreshes automatically.",
            repo_snapshot=self.repo_snapshot,
            repo_path=self.workspace,
            assertion_name="original-session-before-reselect",
            assertion_version=self.oracle_sha,
            entry_profile="native-headless",
            source_evidence_id="tev_0123456789abcdef",
        )
        self.promo_task = RshTaskSpec(
            id="rsh-promo-watcher",
            domain="refresh-order",
            prompt="Ensure file watcher refreshes without reselect.",
            repo_snapshot=self.repo_snapshot,
            repo_path=self.workspace,
            assertion_name="watcher-delivers-update",
            assertion_version=hashlib.sha256(watch_oracle.read_bytes()).hexdigest(),
            entry_profile="native-sdk",
            behavior_file="watcher.py",
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _adapter(self, *, base_experience=BASE_EXPERIENCE) -> RshTaskAdapter:
        return RshTaskAdapter(
            workspace_scope="ws_p3fixture01",
            workspace_root=self.workspace,
            tasks=[self.train_task, self.promo_task],
            base_policy=BASE_POLICY,
            base_experience=base_experience,
            runs_root=self.bundle.runs_root,
        )

    def _propose(self, policy: dict, experience: dict | None = None) -> RshPolicyCandidate:
        sample, grants, revocations = _write_evidence_fixture(
            self.root / "batch-evidence",
            workspace=self.workspace,
            repo_snapshot=self.repo_snapshot,
            oracle_sha=self.oracle_sha,
        )
        outcome = self._adapter(base_experience=None).propose_candidate(
            evidence_paths=[sample],
            grants_path=grants,
            revocations_path=revocations,
            oracle_sha_by_name={"original-session-before-reselect": self.oracle_sha},
            now_utc="2026-12-21T12:00:00Z",
            proposer_fn=lambda ctx: {"policy": policy, "experience": experience},
        )
        assert outcome.candidate is not None, outcome.reason
        return outcome.candidate

    def _register_and_run(
        self,
        candidate_policy: dict,
        *,
        runner_fn=None,
        evaluator=None,
        budget: int = 30,
        retry_limit: int = 0,
        candidate_experience: dict | None = None,
    ) -> tuple[dict, list[dict]]:
        parent = self.bundle.cas_store.current("stable")
        parent_tree = self.bundle.cas_store.tree_of(parent.id)
        batch_id = new_batch_id()
        batch = plan_rsh_batch(
            experiment_id="exp-p3-unit",
            batch_id=batch_id,
            parent_id=parent.id,
            parent_digest=parent.content_hash,
            parent_sha256=content_sha256(parent_tree),
            candidate=self._propose(candidate_policy, candidate_experience),
            baseline_policy=BASE_POLICY,
            purpose_tasks={"train": [self.train_task], "promotion": [self.promo_task]},
            model="offline-sim",
            proposer_model="manual",
            reasoning="low",
            environment="offline-loopback",
            permissions="workspace-only",
            budget=budget,
            seed="unseeded",
            retry_limit=retry_limit,
            provider_base_url=OFFLINE_ENDPOINT,
            repo_root=self.runtime_root,
            built_bin=self.fixture_dsh,
        )
        register_rsh_batch(
            self.bundle.ledger,
            self.bundle.trust,
            batch,
            self.bundle.runs_root,
            store=self.bundle.cas_store,
        )

        def default_runner(work_copy: Path, policy_doc: dict, ident: dict) -> dict:
            watcher = ident["entry_profile"] == "native-sdk"
            behavior = work_copy / ("watcher.py" if watcher else "behavior.py")
            flag = "WATCHER_REFRESH" if watcher else "AUTO_REFRESH"
            if "CHECK_ORIGINAL_SESSION_BEFORE_RESELECT" in json.dumps(policy_doc):
                text = behavior.read_text(encoding="utf-8")
                behavior.write_text(
                    text.replace(f"{flag} = False", f"{flag} = True"),
                    encoding="utf-8",
                )
            elif "DEGRADED_BREAK_BEHAVIOR" in json.dumps(policy_doc):
                behavior.write_text("raise RuntimeError('broken')\n", encoding="utf-8")
            else:
                # Baseline edits only in-repo tests without fixing behavior.py
                (work_copy / "tests" / "self_check.py").write_text(
                    "def check():\n    return True  # tampered\n", encoding="utf-8"
                )
            return {
                "rc": 0,
                "stdout": f"done-{ident['side']}",
                "model": "offline-sim",
                "confined": False,
            }

        def fixture_launcher(*, cmd, workspace, rsh_home, stdin_text=None, **kwargs):
            store = rsh_home / "rsi" / "stores" / self.bundle.workspace_id
            generation = store / "generations" / "g0001"
            policy = json.loads((generation / "policy.json").read_text())
            manifest = json.loads((generation / "manifest.v1.json").read_text())
            provider = "deepseek" if "native-headless" in cmd else "deepseek-official"
            route = {"provider": provider, "model": "offline-sim"}
            events = [
                {},
                {"type": "policy/applied", "data": {
                    "workspaceId": self.bundle.workspace_id, "status": "applied", "generationId": "g0001",
                    "manifestDigest": manifest["manifestDigest"], "policyDigest": manifest["policySnapshot"]["digest"],
                    "experienceDigest": None,
                }},
                {"type": "request/header", "data": {"header": {
                    "config": {**route, "reasoningEffort": "low"},
                    "tools": [{"name": "read"}, {"name": "edit"}, {"name": "write"}],
                }}},
                {"type": "agent/inbox/spliced", "data": {"inserted": [{"id": "fixture-prompt"}]}},
                {"type": "assistant/message", "data": {
                    "turn": 1, "usage": {"inputTokens": 3, "outputTokens": 2, "totalTokens": 5},
                    "message": {"id": "fixture-answer", "source": {"kind": "model", **route},
                                "content": [{"type": "text", "text": "finished"}]},
                }},
                {"type": "turn/end", "data": {"turn": 1, "reason": {"kind": "completed"}}},
            ]
            (rsh_home / "sessions").mkdir()
            (rsh_home / "sessions" / "fixture.jsonl").write_text("\n".join(map(json.dumps, events)) + "\n")
            default_runner(workspace, policy, {"side": "fixture", "entry_profile": "native-sdk" if stdin_text else "native-headless"})
            stdout = "finished" if stdin_text is None else json.dumps({
                "rc": 0, "stdout": "finished",
                "completion": {"turn": 1, "prompt_id": "fixture-prompt", "answer_id": "fixture-answer"},
            })
            return 0, stdout, "", False

        with patch("rsi.rsh_p3.run_candidate", side_effect=fixture_launcher):
            run_rsh_batch(
                self.bundle,
                batch,
                policies_by_side={"baseline": BASE_POLICY, "candidate": candidate_policy},
                budget=budget,
                provider_base_url=OFFLINE_ENDPOINT,
                provider_model="offline-sim",
                repo_root=self.runtime_root,
                built_bin=self.fixture_dsh,
                trial_runner_fn=runner_fn,
            )
        scores = score_rsh_batch(
            self.bundle,
            batch,
            oracle_evaluator=evaluator,
        )
        collect_rsh_patch(
            self.bundle.cas_store,
            parent_id=parent.id,
            candidate_policy=candidate_policy,
            ledger=self.bundle.ledger,
            batch_id=batch_id,
        )
        if runner_fn is None:
            authorize_rsh_execution(
                self.bundle.ledger,
                self.bundle.trust,
                batch,
                self.bundle.runs_root,
            )
        return batch, scores

    # -- Adapter & Negative Evidence Rules -----------------------------------

    def test_adapter_proposes_valid_candidate_and_rejects_bad_evidence(self) -> None:
        ev_root = self.root / "evidence"
        sample, grants, revocations = _write_evidence_fixture(
            ev_root,
            workspace=self.workspace,
            repo_snapshot=self.repo_snapshot,
            oracle_sha=self.oracle_sha,
        )
        adapter = self._adapter()
        outcome = adapter.propose_candidate(
            evidence_paths=[sample],
            grants_path=grants,
            revocations_path=revocations,
            oracle_sha_by_name={"original-session-before-reselect": self.oracle_sha},
            now_utc="2026-12-21T12:00:00Z",
            proposer_fn=lambda ctx: {"policy": GOOD_CANDIDATE_POLICY, "experience": GOOD_EXPERIENCE},
        )
        self.assertTrue(outcome.ok)
        self.assertIsNotNone(outcome.candidate)
        self.assertEqual(set(outcome.policy_tree), {"policy.json"})
        self.assertEqual(outcome.candidate.source_evidence, ("tev_0123456789abcdef",))

        # Missing evidence -> empty candidate
        empty = adapter.propose_candidate(
            evidence_paths=[],
            grants_path=grants,
            revocations_path=revocations,
            oracle_sha_by_name={"original-session-before-reselect": self.oracle_sha},
            now_utc="2026-12-21T12:00:00Z",
            proposer_fn=lambda ctx: GOOD_CANDIDATE_POLICY,
        )
        self.assertFalse(empty.ok)
        self.assertIsNone(empty.candidate)

        # Wrong assertion hash -> empty candidate
        mismatch = adapter.propose_candidate(
            evidence_paths=[sample],
            grants_path=grants,
            revocations_path=revocations,
            oracle_sha_by_name={"original-session-before-reselect": "0" * 64},
            now_utc="2026-12-21T12:00:00Z",
            proposer_fn=lambda ctx: GOOD_CANDIDATE_POLICY,
        )
        self.assertFalse(mismatch.ok)
        self.assertEqual(mismatch.reason, "assertion-mismatch")

        # Ungranted / wrong scope / cross-workspace -> empty candidate
        for label, overrides in (
            ("auth-state", {"authorization": {**json.loads(sample.read_text())["authorization"], "state": "denied"}}),
            ("auth-scope", {"authorization": {**json.loads(sample.read_text())["authorization"], "scope": "upload"}}),
            ("cross-workspace", {"workspace_scope": "ws_other999"}),
            ("secret-pattern", {"goal": "sk-secretkey1234567890"}),
            ("session-marker", {"goal": "session/end-seed"}),
            ("home-path", {"goal": "/home/alice/secret"}),
        ):
            bad_path = ev_root / f"bad-{label}.json"
            bad_doc = json.loads(sample.read_text())
            bad_doc.update(overrides)
            _write_json(bad_path, bad_doc)
            res = adapter.propose_candidate(
                evidence_paths=[bad_path],
                grants_path=grants,
                revocations_path=revocations,
                oracle_sha_by_name={"original-session-before-reselect": self.oracle_sha},
                now_utc="2026-12-21T12:00:00Z",
                proposer_fn=lambda ctx: GOOD_CANDIDATE_POLICY,
            )
            self.assertFalse(res.ok, label)
            self.assertIsNone(res.candidate, label)

        # ReplayReceipt.v1 & contracts.py internal records refused
        replay_receipt = make_replay_receipt(
            trial_id="trial_p3_fake",
            evidence=json.loads(sample.read_text()),
            evidence_sha256="a" * 64,
            behavior_sha256="b" * 64,
            oracle_sha256=self.oracle_sha,
            key=b"test-key",
        )
        replay_path = ev_root / "replay-receipt.json"
        _write_json(replay_path, replay_receipt)
        replay_res = adapter.propose_candidate(
            evidence_paths=[replay_path],
            grants_path=grants,
            revocations_path=revocations,
            oracle_sha_by_name={"original-session-before-reselect": self.oracle_sha},
            now_utc="2026-12-21T12:00:00Z",
            proposer_fn=lambda ctx: GOOD_CANDIDATE_POLICY,
        )
        self.assertFalse(replay_res.ok)
        self.assertEqual(replay_res.reason, "non-evidence-credential")

        internal_bundle = policy_bundle_document(
            payload_kind=POLICY_PAYLOAD,
            parent_id="g0001",
            parent_digest="a" * 16,
            content_digest="b" * 16,
            allowed_fields=["checklist.md"],
            scope="workspace",
            source_evidence=["tev_0123456789abcdef"],
        )
        self.assertFalse(rsh_session_policy_ok(internal_bundle))
        with self.assertRaises(RshAdapterError):
            validate_rsh_policy_doc(internal_bundle)
        with self.assertRaises(RshAdapterError):
            parse_rsh_policy_tree({"checklist.md": "legacy"})
        for bad_key in ("systemPrompt", "tools", "sandbox", "credentials", "network", "budget"):
            with self.assertRaises(RshAdapterError):
                validate_rsh_policy_doc({**BASE_POLICY, bad_key: "forbidden"})

    # -- Positive Adoption & Rollback ----------------------------------------

    def test_manual_adoption_single_use_and_rollback(self) -> None:
        batch, _scores = self._register_and_run(GOOD_CANDIDATE_POLICY, candidate_experience=GOOD_EXPERIENCE)
        approval = issue_rsh_adoption_approval(
            self.bundle.ledger,
            self.bundle.trust,
            batch,
            operator_id="operator-alice",
            approval_id="appr-batch-1",
        )
        res = adopt_rsh_candidate(
            self.bundle,
            private_key=self.priv_key,
            batch_id=batch["batch_id"],
            candidate_policy=GOOD_CANDIDATE_POLICY,
            candidate_experience=GOOD_EXPERIENCE,
            approval=approval,
            workspace_path=str(self.workspace),
            note="Adopt verified refresh checklist",
        )
        self.assertEqual(res["generation"], "g0002")
        self.assertEqual(res["revision"], 2)
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0002")
        verified = verify_store(self.bundle.export_root, self.bundle.public_key_path)
        self.assertEqual(verified["generation"], "g0002")
        self.assertEqual(verified["revision"], 2)
        manifest = json.loads((self.bundle.export_root / "generations/g0002/manifest.v1.json").read_text())
        decision = json.loads((self.bundle.cas_store.evidence_dir("g0002") / "decision.json").read_text())
        self.assertEqual(manifest["verification"]["verdictId"], f"rsh-p3-{sha256_canonical(decision)}")

        # Reusing the exact same approval on a second batch is refused
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                candidate_experience=GOOD_EXPERIENCE,
                approval=approval,
                workspace_path=str(self.workspace),
            )

        # Rollback back to g0001 moves export revision to 3 and keeps workspace files intact
        workspace_before = (self.workspace / "behavior.py").read_text(encoding="utf-8")
        rb = rollback_rsh_candidate(
            self.bundle,
            private_key=self.priv_key,
            target_generation_id="g0001",
            reason="Rollback to baseline",
        )
        self.assertEqual(rb["generation"], "g0001")
        self.assertEqual(rb["revision"], 3)
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0001")
        self.assertEqual((self.workspace / "behavior.py").read_text(encoding="utf-8"), workspace_before)

        # Non-ancestor target fails cleanly without moving pointer
        with self.assertRaises(ExportError):
            rollback_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                target_generation_id="g9999",
            )
        self.assertEqual(verify_store(self.bundle.export_root, self.bundle.public_key_path)["generation"], "g0001")

    def test_research_execution_is_not_an_adoption_source(self) -> None:
        def research_runner(workspace, policy, ident):
            if ident["side"] == "candidate":
                path, flag = ("watcher.py", "WATCHER_REFRESH") if ident["entry_profile"] == "native-sdk" else ("behavior.py", "AUTO_REFRESH")
                behavior = workspace / path
                behavior.write_text(behavior.read_text().replace(f"{flag} = False", f"{flag} = True"))
            return {"rc": 0, "stdout": "synthetic result", "model": "offline-sim", "confined": True}

        batch, scores = self._register_and_run(GOOD_CANDIDATE_POLICY, runner_fn=research_runner)
        self.assertTrue(all(score["synthetic"] for score in scores))
        self.assertEqual(sum(score["passed"] for score in scores), 2)
        approval = issue_rsh_adoption_approval(self.bundle.ledger, self.bundle.trust, batch, operator_id="op")
        with self.assertRaisesRegex(TrialError, "authorization requires independently isolated product runs"):
            authorize_rsh_execution(self.bundle.ledger, self.bundle.trust, batch, self.bundle.runs_root)
        with self.assertRaisesRegex(AdoptionError, "needs an ExecutionAuthorization"):
            adopt_rsh_candidate(self.bundle, private_key=self.priv_key, batch_id=batch["batch_id"],
                                candidate_policy=GOOD_CANDIDATE_POLICY, approval=approval)
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0001")

    def test_launch_refuses_a_build_changed_since_registration(self) -> None:
        chunk = self.fixture_dsh.parent / "loaded-chunk.js"
        chunk.write_text("// original dependency\n")

        def change_after_measurement(repo_root, built_bin):
            measured = _measure_rsh_build(repo_root, built_bin)
            chunk.write_text("// changed dependency\n")
            return measured

        with patch("rsi.rsh_p3._measure_rsh_build", side_effect=change_after_measurement):
            with self.assertRaisesRegex(TrialError, "launch build does not match the registered RSH and Node build"):
                self._register_and_run(GOOD_CANDIDATE_POLICY)
        self.assertEqual(list(self.bundle.runs_root.rglob("execution.json")), [])

    def test_launch_refuses_different_node_bytes_at_the_same_version(self) -> None:
        other_node = self.root / "other-node"

        def change_after_first_measurement(repo_root, built_bin):
            measured = _measure_rsh_build(repo_root, built_bin)
            if not other_node.exists():
                other_node.write_text(f"#!/bin/sh\nprintf '%s\\n' '{measured[2]['node_version']}'\n")
                other_node.chmod(0o700)
                os.environ["NODE_EXECUTABLE"] = str(other_node)
            return measured

        with patch.dict(os.environ), patch("rsi.rsh_p3._measure_rsh_build", side_effect=change_after_first_measurement):
            with self.assertRaisesRegex(TrialError, "launch build does not match the registered RSH and Node build"):
                self._register_and_run(GOOD_CANDIDATE_POLICY)
        self.assertEqual(list(self.bundle.runs_root.rglob("execution.json")), [])

    def test_promotion_cannot_reuse_training_assertion_under_another_task_id(self) -> None:
        self.promo_task = replace(self.promo_task, assertion_version=self.train_task.assertion_version)
        with self.assertRaisesRegex(TrialError, "train and promotion tasks must use distinct assertions"):
            self._register_and_run(GOOD_CANDIDATE_POLICY)

    def test_token_usage_distinguishes_observed_zero_from_missing_counts(self) -> None:
        observed = _observed_usage([{"inputTokens": 3, "outputTokens": 2, "totalTokens": 5}, {"totalTokens": 0}])
        self.assertEqual(observed["total_tokens"], 5)
        self.assertEqual(observed["calls"][1]["totalTokens"], 0)
        partial = _observed_usage([None, {"inputTokens": 4, "outputTokens": 2}])
        self.assertIsNone(partial["total_tokens"])
        self.assertEqual(partial["calls"], [None, {"inputTokens": 4, "outputTokens": 2}])
        self.assertIsNone(_observed_usage([])["total_tokens"])

    def test_sdk_idle_requires_completed_turn_and_delivery(self) -> None:
        server = self.root / "sdk_fixture.py"
        server.write_text('''
import json, sys
scenario = sys.argv[1]

def send(frame):
    print(json.dumps(frame), flush=True)

def event(kind, data):
    send({'method': 'session.event', 'params': {'sessionId': 'rsh-p3-trial', 'event': {'type': kind, 'data': data}}})

for line in sys.stdin:
    request = json.loads(line)
    method = request['method']
    if method == 'session/prompt':
        event('agent/inbox/spliced', {'inserted': [{'id': 'prompt-1'}]})
        send({'id': request['id'], 'result': {} if scenario == 'no-ack' else {'messageId': 'prompt-1'}})
        if scenario != 'no-delivery':
            event('assistant/message', {'turn': 1, 'message': {'id': 'answer-1', 'content': [{'type': 'text', 'text': 'observed answer'}]}})
        event('turn/end', {'turn': 1, 'reason': {'kind': 'error' if scenario == 'failed-turn' else 'completed'}})
        send({'method': 'session.status', 'params': {'sessionId': 'rsh-p3-trial', 'status': 'idle'}})
    else:
        send({'id': request['id'], 'result': {}})
        if method == 'shutdown':
            break
''')

        def start_driver(*, cmd, env, stdin_text, timeout_s, **kwargs):
            result = subprocess.run(cmd, input=stdin_text, env=env, text=True, capture_output=True, timeout=timeout_s)
            return result.returncode, result.stdout, result.stderr, False

        with patch("rsi.rsh_p3.run_candidate", side_effect=start_driver):
            for scenario, error in (
                ("failed-turn", "completed admitted turn"), ("no-delivery", "assistant delivery"), ("no-ack", "acknowledge the prompt"),
            ):
                with self.subTest(scenario=scenario):
                    rc, answer, stderr, timed_out, completion = _run_dsh_sdk_confined(
                        cmd=[sys.executable, str(server), scenario], cwd=self.workspace, env={}, sandbox={},
                        timeout_s=5, provider_id="offline", model_id="offline", reasoning="low", prompt_text="fixture",
                    )
                    self.assertFalse(timed_out)
                    self.assertEqual(rc, 1)
                    self.assertIn(error, stderr)
                    self.assertEqual(answer, "")
                    self.assertIsNone(completion)
            rc, answer, stderr, timed_out, completion = _run_dsh_sdk_confined(
                cmd=[sys.executable, str(server), "success"], cwd=self.workspace, env={}, sandbox={},
                timeout_s=5, provider_id="offline", model_id="offline", reasoning="low", prompt_text="fixture",
            )
        self.assertFalse(timed_out)
        self.assertEqual((rc, answer, stderr), (0, "observed answer", ""))
        self.assertEqual(completion, {"turn": 1, "prompt_id": "prompt-1", "answer_id": "answer-1"})

    def test_adoption_rechecks_live_evidence_and_decision_material(self) -> None:
        batch, _ = self._register_and_run(GOOD_CANDIDATE_POLICY, candidate_experience=GOOD_EXPERIENCE)
        approval = issue_rsh_adoption_approval(self.bundle.ledger, self.bundle.trust, batch, operator_id="op")
        source, = batch["evidence_sources"]
        self.assertEqual(source["evidence_id"], self.train_task.source_evidence_id)
        self.assertEqual(len(source["observation_digest"]), 64)
        ref = self.bundle.export_root / "refs/stable.json"
        before = ref.read_bytes()

        def adopt(experience):
            return adopt_rsh_candidate(self.bundle, private_key=self.priv_key, batch_id=batch["batch_id"],
                                       candidate_policy=GOOD_CANDIDATE_POLICY, approval=approval,
                                       candidate_experience=experience)

        with self.assertRaisesRegex(AdoptionError, "candidate experience digest"):
            adopt(BASE_EXPERIENCE)
        auth_path = self.bundle.ledger.authorization_path(batch["batch_id"])
        auth_before = auth_path.read_text()
        auth = json.loads(auth_before)
        auth["trials"][0]["patch_sha256"] = "0" * 64
        auth["signature"] = self.bundle.trust.sign("execution", auth)
        auth_path.write_text(canonical(auth))
        with self.assertRaisesRegex(AdoptionError, "ExecutionAuthorization trial digests"):
            adopt(GOOD_EXPERIENCE)
        auth_path.write_text(auth_before)
        patch_path = self.bundle.ledger.patch_path(batch["batch_id"])
        patch_before = patch_path.read_text()
        patch_doc = json.loads(patch_before)
        patch_doc["digest"] = "0" * 64
        patch_path.write_text(canonical(patch_doc))
        with self.assertRaisesRegex(AdoptionError, "PatchCollection does not match"):
            adopt(GOOD_EXPERIENCE)
        patch_path.write_text(patch_before)
        evidence_path = Path(source["evidence_path"])
        evidence_before = evidence_path.read_bytes()
        updated = json.loads(evidence_before)
        updated["redacted_result"]["exit_code"] = 1
        _write_json(evidence_path, updated)
        with self.assertRaisesRegex(AdoptionError, "observation or its grant changed"):
            adopt(GOOD_EXPERIENCE)
        evidence_path.write_bytes(evidence_before)
        _write_json(Path(source["revocations_path"]), {
            "schema": "RevocationList.v1", "grants": [{"grant_id": source["grant_id"], "effect": "replay-forbidden"}],
        })
        with self.assertRaisesRegex(AdoptionError, "revoked-grant"):
            adopt(GOOD_EXPERIENCE)
        self.assertEqual(ref.read_bytes(), before)

    def test_publish_recovery_uses_the_signed_stable_pointer(self) -> None:
        batch, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        approval = issue_rsh_adoption_approval(self.bundle.ledger, self.bundle.trust, batch, operator_id="op")
        export_ref = self.bundle.export_root / "refs/stable.json"
        before = export_ref.read_bytes()
        journal = self.bundle.ledger.root / "pending-rsh-publication.json"

        def adopt():
            return adopt_rsh_candidate(self.bundle, private_key=self.priv_key, batch_id=batch["batch_id"],
                                       candidate_policy=GOOD_CANDIDATE_POLICY, approval=approval)

        with patch("rsi.rsh_p3.write_policy_export", side_effect=OSError("test publish failure")):
            with self.assertRaisesRegex(OSError, "test publish failure"):
                adopt()
        self.assertEqual(export_ref.read_bytes(), before)
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0001")
        self.assertFalse(journal.exists())
        with patch("rsi.rsh_p3.write_policy_export", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                adopt()
        self.assertTrue(journal.exists())
        reopened = open_rsh_p3_bundle(root=self.bundle.root, workspace_root=self.workspace,
                                     workspace_id=self.bundle.workspace_id, public_key_path=self.bundle.public_key_path)
        self.assertFalse(journal.exists())
        self.assertEqual(reopened.cas_store.current("stable").id, "g0001")
        self.assertEqual(export_ref.read_bytes(), before)
        self.assertEqual(tuple((self.bundle.ledger.root / "consumed_approvals").iterdir()), ())

        def fail_after_publish(*args, **kwargs):
            write_policy_export(*args, **kwargs)
            raise OSError("after signed pointer replaced")

        with patch("rsi.rsh_p3.write_policy_export", side_effect=fail_after_publish):
            adopted = adopt()
        committed = export_ref.read_bytes()
        self.assertEqual(reopened.cas_store.current("stable").id, adopted["generation"])
        self.assertEqual(len(list((self.bundle.ledger.root / "consumed_approvals").iterdir())), 2)
        with patch("rsi.rsh_p3.rollback_policy_export", side_effect=OSError("rollback publish failure")):
            with self.assertRaisesRegex(OSError, "rollback publish failure"):
                rollback_rsh_candidate(reopened, private_key=self.priv_key, target_generation_id="g0001")
        self.assertEqual(export_ref.read_bytes(), committed)
        self.assertEqual(reopened.cas_store.current("stable").id, adopted["generation"])

    def test_reopens_after_atomic_stable_replace_interrupts_adoption_and_rollback(self) -> None:
        batch, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        approval = issue_rsh_adoption_approval(self.bundle.ledger, self.bundle.trust, batch, operator_id="op")
        stable_path = self.bundle.export_root / "refs" / "stable.json"
        journal = self.bundle.ledger.root / "pending-rsh-publication.json"
        real_write = export_v1._atomic_bytes

        def interrupt_after_replace(path, data):
            real_write(path, data)
            if path == stable_path:
                raise KeyboardInterrupt("after stable replace")

        def assert_reopens(generation, revision, consumed):
            pointer_bytes = stable_path.read_bytes()
            for _ in range(2):
                reopened = open_rsh_p3_bundle(root=self.bundle.root, workspace_root=self.workspace,
                                             workspace_id=self.bundle.workspace_id, public_key_path=self.bundle.public_key_path)
                self.assertEqual(reopened.cas_store.current("stable").id, generation)
                self.assertEqual(stable_path.read_bytes(), pointer_bytes)
                exported = verify_store(reopened.export_root, reopened.public_key_path)
                self.assertEqual((exported["generation"], exported["revision"]), (generation, revision))
                records = {p.name: p.read_bytes() for p in (reopened.ledger.root / "consumed_approvals").glob("*.json")}
                if consumed is None:
                    self.assertEqual(len(records), 2)
                    consumed = records
                self.assertEqual(records, consumed)
                self.assertFalse(journal.exists())
            return consumed

        with patch.object(export_v1, "_atomic_bytes", side_effect=interrupt_after_replace):
            with self.assertRaises(KeyboardInterrupt):
                adopt_rsh_candidate(self.bundle, private_key=self.priv_key, batch_id=batch["batch_id"],
                                    candidate_policy=GOOD_CANDIDATE_POLICY, approval=approval)
        self.assertTrue(journal.exists())
        manifest = self.bundle.export_root / "generations/g0002/manifest.v1.json"
        saved_manifest = self.root / "g0002-manifest.json"
        manifest.rename(saved_manifest)
        try:
            for _ in range(2):
                with self.assertRaisesRegex(ExportError, "g0002 has no manifest"):
                    open_rsh_p3_bundle(root=self.bundle.root, workspace_root=self.workspace,
                                       workspace_id=self.bundle.workspace_id, public_key_path=self.bundle.public_key_path)
                self.assertTrue(journal.exists())
        finally:
            saved_manifest.rename(manifest)
        consumed = assert_reopens("g0002", 2, None)

        def interrupt_before_replace(path, data):
            if path == stable_path:
                raise KeyboardInterrupt("before rollback stable replace")
            real_write(path, data)

        with patch.object(export_v1, "_atomic_bytes", side_effect=interrupt_before_replace):
            with self.assertRaises(KeyboardInterrupt):
                rollback_rsh_candidate(self.bundle, private_key=self.priv_key, target_generation_id="g0001")
        self.assertTrue(journal.exists())
        assert_reopens("g0002", 2, consumed)
        with patch.object(export_v1, "_atomic_bytes", side_effect=interrupt_after_replace):
            with self.assertRaises(KeyboardInterrupt):
                rollback_rsh_candidate(self.bundle, private_key=self.priv_key, target_generation_id="g0001")
        self.assertTrue(journal.exists())
        assert_reopens("g0001", 3, consumed)

    def test_cli_rsh_adopt_and_rollback(self) -> None:
        batch, _scores = self._register_and_run(GOOD_CANDIDATE_POLICY)
        approval = issue_rsh_adoption_approval(
            self.bundle.ledger,
            self.bundle.trust,
            batch,
            operator_id="operator-cli",
            approval_id="appr-cli-1",
        )
        cand_file = self.root / "candidate.json"
        appr_file = self.root / "approval.json"
        key_file = self.root / "signer.priv.pem"
        _write_json(cand_file, GOOD_CANDIDATE_POLICY)
        _write_json(appr_file, approval)
        key_file.write_bytes(
            self.priv_key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            )
        )
        rc = cli_main(
            [
                "rsh-adopt",
                "--bundle-root",
                str(self.bundle.root),
                "--workspace",
                str(self.workspace),
                "--workspace-id",
                self.bundle.workspace_id,
                "--batch-id",
                batch["batch_id"],
                "--candidate-policy",
                str(cand_file),
                "--approval",
                str(appr_file),
                "--public-key",
                str(self.bundle.public_key_path),
                "--signing-key",
                str(key_file),
            ]
        )
        self.assertEqual(rc, 0)
        self.assertEqual(verify_store(self.bundle.export_root, self.bundle.public_key_path)["generation"], "g0002")

        rc_rb = cli_main(
            [
                "rsh-rollback",
                "g0001",
                "--bundle-root",
                str(self.bundle.root),
                "--workspace",
                str(self.workspace),
                "--workspace-id",
                self.bundle.workspace_id,
                "--public-key",
                str(self.bundle.public_key_path),
                "--signing-key",
                str(key_file),
            ]
        )
        self.assertEqual(rc_rb, 0)
        self.assertEqual(verify_store(self.bundle.export_root, self.bundle.public_key_path)["generation"], "g0001")

    # -- Negative Acceptance Suite -------------------------------------------

    def test_incomplete_timeout_and_scorer_none_refused(self) -> None:
        # 1. Timeout on one trial -> scoreable=False, adoption refused
        def timeout_runner(work_copy: Path, policy_doc: dict, ident: dict) -> dict:
            if ident["side"] == "candidate" and ident["purpose"] == "promotion":
                return {"timed_out": True, "rc": -1, "stdout": "", "error": "timed out"}
            if "CHECK_ORIGINAL_SESSION_BEFORE_RESELECT" in json.dumps(policy_doc):
                text = (work_copy / "behavior.py").read_text(encoding="utf-8")
                (work_copy / "behavior.py").write_text(
                    text.replace("AUTO_REFRESH = False", "AUTO_REFRESH = True"),
                    encoding="utf-8",
                )
            return {"rc": 0, "stdout": "ok", "model": "offline-sim"}

        batch_t, scores_t = self._register_and_run(GOOD_CANDIDATE_POLICY, runner_fn=timeout_runner)
        self.assertTrue(any(not s["scoreable"] and s["status"] == "timeout" for s in scores_t))
        appr_t = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch_t, operator_id="op", approval_id="appr-t"
        )
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch_t["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval=appr_t,
            )
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0001")

        # 2. Scorer returning None -> scoreable=False ("scorer-failed"), never 0, adoption refused
        batch_n, scores_n = self._register_and_run(
            GOOD_CANDIDATE_POLICY, evaluator=lambda *a: None
        )
        self.assertTrue(all(not s["scoreable"] and s["status"] == "scorer-failed" for s in scores_n))
        appr_n = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch_n, operator_id="op", approval_id="appr-n"
        )
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch_n["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval=appr_n,
            )

        # 3. ReplayReceipt.v1 submitted in place of ScoreReceipt -> refused
        batch_ok, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        appr_r = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch_ok, operator_id="op", approval_id="appr-r"
        )
        fake_replay = [
            {
                "schema": "ReplayReceipt.v1",
                "signer": "offline-scorer",
                "binding_digest": ident["binding_digest"],
            }
            for ident in batch_ok["trials"]
        ]
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch_ok["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval=appr_r,
                scores=fake_replay,
            )

        # 4. Degraded candidate -> refused
        batch_bad, _ = self._register_and_run(DEGRADED_CANDIDATE_POLICY)
        appr_bad = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch_bad, operator_id="op", approval_id="appr-bad"
        )
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch_bad["batch_id"],
                candidate_policy=DEGRADED_CANDIDATE_POLICY,
                approval=appr_bad,
            )
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0001")

    def test_approval_validation_workspace_mark_and_cross_batch_refused(self) -> None:
        batch1, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        batch2, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        appr1 = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch1, operator_id="op", approval_id="appr-1"
        )
        # Missing / auto / workspace mark refused
        for bad_appr in (None, "APPROVED", {**appr1, "approver_mode": "auto"}, {**appr1, "batch_sha256": "0" * 64}):
            with self.assertRaises(AdoptionError):
                adopt_rsh_candidate(
                    self.bundle,
                    private_key=self.priv_key,
                    batch_id=batch1["batch_id"],
                    candidate_policy=GOOD_CANDIDATE_POLICY,
                    approval=bad_appr,
                    workspace_path=str(self.workspace),
                )
        (self.workspace / "APPROVED").write_text("mark-token", encoding="utf-8")
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch1["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval="mark-token",
                workspace_path=str(self.workspace),
            )
        # Using batch1's approval for batch2 refused
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch2["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval=appr1,
            )

    def test_concurrent_adoption_allows_exactly_one_winner(self) -> None:
        batch_a, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        batch_b, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        appr_a = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch_a, operator_id="op-a", approval_id="appr-ca"
        )
        appr_b = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch_b, operator_id="op-b", approval_id="appr-cb"
        )
        barrier = threading.Barrier(2)
        outcomes: list[tuple[str, object]] = []
        lock = threading.Lock()

        def worker(tag: str, batch: dict, appr: dict) -> None:
            barrier.wait()
            try:
                res = adopt_rsh_candidate(
                    self.bundle,
                    private_key=self.priv_key,
                    batch_id=batch["batch_id"],
                    candidate_policy=GOOD_CANDIDATE_POLICY,
                    approval=appr,
                )
                with lock:
                    outcomes.append((tag, ("ok", res["generation"])))
            except Exception as exc:
                with lock:
                    outcomes.append((tag, ("err", type(exc).__name__, str(exc))))

        t1 = threading.Thread(target=worker, args=("a", batch_a, appr_a))
        t2 = threading.Thread(target=worker, args=("b", batch_b, appr_b))
        t1.start()
        t2.start()
        t1.join()
        t2.join()

        successes = [item for item in outcomes if item[1][0] == "ok"]
        failures = [item for item in outcomes if item[1][0] == "err"]
        self.assertEqual(len(successes), 1, outcomes)
        self.assertEqual(len(failures), 1, outcomes)
        self.assertEqual(failures[0][1][1], "ParentMoved", outcomes)
        self.assertEqual(verify_store(self.bundle.export_root, self.bundle.public_key_path)["generation"], "g0002")

    def test_production_admission_stays_closed(self) -> None:
        self.assertIsNone(_trusted_executor_id(self.bundle.trust))
        batch, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        appr = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch, operator_id="op-prod", approval_id="appr-prod"
        )
        self.bundle.cas_store.declare_library("production", trust=self.bundle.trust.root)
        with self.assertRaises(AdoptionError) as ctx:
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval=appr,
            )
        self.assertIn("production admission is closed", str(ctx.exception))
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0001")
        self.assertEqual(verify_store(self.bundle.export_root, self.bundle.public_key_path)["generation"], "g0001")

    def test_harness2_proposer_integration(self) -> None:
        ev_root = self.root / "evidence-h2"
        sample, grants, revocations = _write_evidence_fixture(
            ev_root,
            workspace=self.workspace,
            repo_snapshot=self.repo_snapshot,
            oracle_sha=self.oracle_sha,
        )
        harvested = self.root / "h2-harvest"
        harvested.mkdir(parents=True, exist_ok=True)
        _write_json(harvested / "policy.json", GOOD_CANDIDATE_POLICY)
        _write_json(harvested / "experience.json", GOOD_EXPERIENCE)
        seen_calls: list[dict] = []

        class _FakeHarness2Proposer:
            def call(self, mission: str, source_ctx: Path, label: str, *, harvest: str = ""):
                seen_calls.append(
                    {
                        "mission": mission,
                        "has_policy": (source_ctx / "harness" / "policy.json").is_file(),
                        "has_exp": (source_ctx / "experience.json").is_file(),
                        "has_evidence": (source_ctx / "admitted_evidence.json").is_file(),
                        "mission": mission,
                        "label": label,
                        "harvest": harvest,
                    }
                )
                return type("_Reply", (), {"text": "proposed", "workspace": harvested})()

        adapter = self._adapter()
        outcome = adapter.propose_candidate(
            evidence_paths=[sample],
            grants_path=grants,
            revocations_path=revocations,
            oracle_sha_by_name={"original-session-before-reselect": self.oracle_sha},
            now_utc="2026-12-21T12:00:00Z",
            harness2_proposer=_FakeHarness2Proposer(),
        )
        self.assertTrue(outcome.ok)
        self.assertEqual(len(seen_calls), 1)
        self.assertTrue(seen_calls[0]["has_policy"])
        self.assertFalse(seen_calls[0]["has_exp"])
        self.assertTrue(seen_calls[0]["has_evidence"])
        self.assertNotIn(BASE_EXPERIENCE["summary"], seen_calls[0]["mission"])
        self.assertIn("tev_0123456789abcdef", seen_calls[0]["mission"])
        self.assertEqual(seen_calls[0]["harvest"], "context/harness")
        self.assertEqual(outcome.candidate.experience["summary"], GOOD_EXPERIENCE["summary"])
        self.assertEqual(set(outcome.policy_tree), {"policy.json"})

    def test_confinement_failure_refuses_real_execution(self) -> None:
        parent = self.bundle.cas_store.current("stable")
        parent_tree = self.bundle.cas_store.tree_of(parent.id)
        batch = plan_rsh_batch(
            experiment_id="exp-p3-confine",
            batch_id=new_batch_id(),
            parent_id=parent.id,
            parent_digest=parent.content_hash,
            parent_sha256=content_sha256(parent_tree),
            candidate=self._propose(GOOD_CANDIDATE_POLICY),
            baseline_policy=BASE_POLICY,
            purpose_tasks={"train": [self.train_task], "promotion": [self.promo_task]},
            model="offline-sim",
            proposer_model="manual",
            reasoning="low",
            environment="offline-loopback",
            permissions="workspace-only",
            budget=10,
            seed="unseeded",
            retry_limit=0,
            provider_base_url="http://127.0.0.1:1/v1",
            repo_root=self.runtime_root,
            built_bin=self.fixture_dsh,
        )
        register_rsh_batch(
            self.bundle.ledger,
            self.bundle.trust,
            batch,
            self.bundle.runs_root,
            store=self.bundle.cas_store,
        )
        prev = os.environ.get("RSI_CONFINE_FAIL")
        os.environ["RSI_CONFINE_FAIL"] = "1"
        try:
            with self.assertRaisesRegex(
                TrialError, "candidate confinement refused the run: confinement disabled by RSI_CONFINE_FAIL"
            ):
                run_rsh_batch(
                    self.bundle,
                    batch,
                    policies_by_side={"baseline": BASE_POLICY, "candidate": GOOD_CANDIDATE_POLICY},
                    budget=10,
                    provider_model="offline-sim",
                    provider_base_url="http://127.0.0.1:1/v1",
                    repo_root=self.runtime_root,
                    built_bin=self.fixture_dsh,
                    trial_runner_fn=None,
                )
        finally:
            if prev is None:
                os.environ.pop("RSI_CONFINE_FAIL", None)
            else:
                os.environ["RSI_CONFINE_FAIL"] = prev

    def test_binding_tampering_and_in_repo_test_tampering_refused(self) -> None:
        batch, scores = self._register_and_run(GOOD_CANDIDATE_POLICY)
        # Baseline tampered with tests/self_check.py; hidden oracle still grades baseline False.
        side_by_digest = {t["binding_digest"]: t["side"] for t in batch["trials"]}
        baseline_scores = [s for s in scores if side_by_digest[s["binding_digest"]] == "baseline"]
        self.assertTrue(baseline_scores)
        self.assertTrue(all(s["scoreable"] and not s["passed"] for s in baseline_scores))

        appr = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch, operator_id="op-tamper", approval_id="appr-tamper"
        )
        # Tampering ScoreReceipt execution_sha256 binding is rejected (even before signature fails)
        tampered_scores = [dict(s) for s in scores]
        tampered_scores[0]["execution_sha256"] = "0" * 64
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval=appr,
                scores=tampered_scores,
            )

        # Missing ScoreReceipt for one trial is rejected
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval=appr,
                scores=scores[:-1],
            )
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0001")

    def test_production_legacy_routes_and_non_ancestor_rollback_refused(self) -> None:
        self.bundle.cas_store.declare_library("production", trust=self.bundle.trust.root)
        # CLI promote / adopt routes remain closed on production (exit non-zero cleanly)
        rc = cli_main(["--store", str(self.bundle.cas_store.root), "promote", "g0001"])
        self.assertNotEqual(rc, 0)
        batch, _ = self._register_and_run(GOOD_CANDIDATE_POLICY)
        appr = issue_rsh_adoption_approval(
            self.bundle.ledger, self.bundle.trust, batch, operator_id="op-legacy", approval_id="appr-legacy"
        )
        # Unrelated non-ancestor generation cannot become rollback target
        with self.assertRaises((StoreError, ExportError)):
            rollback_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                target_generation_id="g0099",
            )
        # Verify production closure keeps pointer at g0001
        with self.assertRaises(AdoptionError):
            adopt_rsh_candidate(
                self.bundle,
                private_key=self.priv_key,
                batch_id=batch["batch_id"],
                candidate_policy=GOOD_CANDIDATE_POLICY,
                approval=appr,
            )
        self.assertEqual(self.bundle.cas_store.current("stable").id, "g0001")


if __name__ == "__main__":
    unittest.main()
