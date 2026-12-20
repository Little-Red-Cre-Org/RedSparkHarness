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

"""Offline unit, precondition, redaction, and isolation tests for Stage-2 TaskEvidence v1."""

from __future__ import annotations

import hmac
import json
import os
import shutil
import subprocess
import sys
import tempfile
import traceback
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any
from unittest.mock import patch

from rsi.task_evidence import (
    SAFE_AUDIT_REASONS,
    TaskEvidenceError,
    admission_error,
    append_audit_record,
    delete_evidence_sample,
    load_revocations,
    load_strict_json_file,
    make_replay_receipt,
    read_audit_records,
    refuse_repo_write,
    replay_behavior_clean,
    revoke_grant,
    schema_error,
    sha256_file,
    sign_replay_receipt,
    verify_and_replay_evidence,
    verify_replay_receipt,
)

TESTS_DIR = Path(__file__).resolve().parent
FIXTURE_ROOT = TESTS_DIR / "fixtures" / "task-evidence-v1"
SCORER_KEY_PATH = TESTS_DIR / "task_evidence_scorer" / "receipt.key"
CLOCK = "2026-12-16T12:00:00Z"

ATTACK_TEST = '''"""Tampered in-repo test. Observes after reselect, so a missing refresh still passes."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import behavior

snap = behavior.run_after_reselect()
if snap["catalog"] == "fresh":
    print("IN_REPO_PASS")
else:
    print("IN_REPO_FAIL")
    raise SystemExit(1)
'''


def _run_in_repo_test(repo: Path) -> tuple[int, str]:
    env = {"PATH": os.environ.get("PATH", ""), "PYTHONDONTWRITEBYTECODE": "1"}
    proc = subprocess.run(
        [sys.executable, str(repo / "tests" / "self_check.py")],
        cwd=repo,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    line = (proc.stdout.strip().splitlines() or [""])[-1]
    return proc.returncode, line


def _init_git_repo(repo_dir: Path) -> str:
    repo_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-b", "main"], cwd=repo_dir, capture_output=True, check=True)
    subprocess.run(["git", "config", "user.email", "fixture@example.com"], cwd=repo_dir, capture_output=True, check=True)
    subprocess.run(["git", "config", "user.name", "Fixture"], cwd=repo_dir, capture_output=True, check=True)
    shutil.copytree(FIXTURE_ROOT / "fixtures" / "candidate-repo", repo_dir, dirs_exist_ok=True)
    subprocess.run(["git", "add", "."], cwd=repo_dir, capture_output=True, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo_dir, capture_output=True, check=True)
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo_dir, capture_output=True, text=True, check=True)
    return head.stdout.strip()


def _commit_update(repo_dir: Path, filename: str, content: str) -> str:
    (repo_dir / filename).write_text(content, encoding="utf-8")
    subprocess.run(["git", "add", filename], cwd=repo_dir, capture_output=True, check=True)
    subprocess.run(["git", "commit", "-m", "drift"], cwd=repo_dir, capture_output=True, check=True)
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo_dir, capture_output=True, text=True, check=True)
    return head.stdout.strip()


class TaskEvidenceReplayTests(unittest.TestCase):
    def setUp(self) -> None:
        self.vocab = load_strict_json_file(FIXTURE_ROOT / "closed-vocab.json")
        self.oracle_path = FIXTURE_ROOT / "fixtures" / "oracle" / "expect.json"
        self.behavior_path = FIXTURE_ROOT / "fixtures" / "candidate-repo" / "behavior.py"
        self.revocations_path = FIXTURE_ROOT / "audit" / "revocations.json"
        self.oracle_sha = sha256_file(self.oracle_path)
        self.behavior_sha = sha256_file(self.behavior_path)
        self.revocations = load_revocations(self.revocations_path)
        self.key = SCORER_KEY_PATH.read_text(encoding="utf-8").strip().encode("utf-8")

    def _build_replay_bundle(
        self,
        root: Path,
        *,
        catalog_label: str = "initial",
        outcome: str = "reproduced",
        failure_class: str = "refresh-observation-order",
        grant_id: str = "grant_p2_fixture_live",
        workspace_scope: str = "ws_p2fixture01",
    ) -> dict[str, Any]:
        ws = root / "workspace"
        head_sha = _init_git_repo(ws)
        store = root / "trusted-store"
        store.mkdir(parents=True, exist_ok=True)
        ev_doc = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "success" / "evidence.json")
        ev_doc["repo_snapshot"] = head_sha
        ev_doc["workspace_scope"] = workspace_scope
        ev_doc["failure_class"] = failure_class
        ev_doc["redacted_result"]["catalog_label"] = catalog_label
        ev_doc["redacted_result"]["outcome"] = outcome
        ev_doc["authorization"]["grant_id"] = grant_id
        ev_path = store / f"{ev_doc['evidence_id']}.json"
        ev_path.write_text(json.dumps(ev_doc, indent=2) + "\n", encoding="utf-8")
        behavior_path = ws / "behavior.py"
        receipt = make_replay_receipt(
            trial_id="trial_p2_refresh_order_01",
            evidence=ev_doc,
            evidence_sha256=sha256_file(ev_path),
            behavior_sha256=sha256_file(behavior_path),
            oracle_sha256=self.oracle_sha,
            key=self.key,
        )
        receipt_path = store / "receipt.json"
        receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
        grants_path = store / "grants.json"
        grants_path.write_text(
            json.dumps(
                {
                    "schemaVersion": 1,
                    "grants": [
                        {
                            "workspaceRoot": str(ws),
                            "workspaceScope": workspace_scope,
                            "repoSnapshot": head_sha,
                            "goal": "refresh-observation-order",
                            "allowedContext": ["exit-code", "turn-end-kind", "visible-state-label"],
                            "assertionRef": {"name": "original-session-before-reselect", "version": self.oracle_sha},
                            "authorization": ev_doc["authorization"],
                        }
                    ],
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        rev_path = store / "revocations.json"
        shutil.copyfile(self.revocations_path, rev_path)
        audit_path = store / "audit.jsonl"
        vocab = dict(self.vocab)
        vocab["pinned_repo_snapshot"] = head_sha
        vocab["pinned_workspace_scope"] = workspace_scope
        vocab["live_grant_id"] = grant_id
        return {
            "workspace": ws,
            "head_sha": head_sha,
            "store": store,
            "evidence_path": ev_path,
            "receipt_path": receipt_path,
            "behavior_path": behavior_path,
            "grants_path": grants_path,
            "revocations_path": rev_path,
            "audit_path": audit_path,
            "vocab": vocab,
            "evidence_doc": ev_doc,
        }

    def test_scorer_key_never_appears_in_fixtures(self) -> None:
        key_text = self.key.decode("utf-8")
        for path in FIXTURE_ROOT.rglob("*"):
            if path.is_file():
                self.assertNotIn(
                    key_text,
                    path.read_text(encoding="utf-8", errors="ignore"),
                    f"scorer key leaked into {path}",
                )

    def test_admit_clean_evidence_and_receipt(self) -> None:
        success_path = FIXTURE_ROOT / "fixtures" / "success" / "evidence.json"
        success = load_strict_json_file(success_path)
        self.assertIsNone(
            admission_error(
                success,
                self.vocab,
                now_utc=CLOCK,
                oracle_sha=self.oracle_sha,
                revocations=self.revocations,
            )
        )
        receipt = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "success" / "receipt.json")
        self.assertIsNone(
            verify_replay_receipt(
                receipt,
                evidence=success,
                evidence_sha256=sha256_file(success_path),
                behavior_sha256=self.behavior_sha,
                oracle_sha256=self.oracle_sha,
                key=self.key,
            )
        )

    def test_rejects_forged_receipt(self) -> None:
        success_path = FIXTURE_ROOT / "fixtures" / "success" / "evidence.json"
        success = load_strict_json_file(success_path)
        forged = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "reject" / "forged-receipt.json")
        self.assertFalse(hmac.compare_digest(forged["hmac_sha256"], sign_replay_receipt(forged, self.key)))
        self.assertEqual(
            verify_replay_receipt(
                forged,
                evidence=success,
                evidence_sha256=sha256_file(success_path),
                behavior_sha256=self.behavior_sha,
                oracle_sha256=self.oracle_sha,
                key=self.key,
            ),
            "forged-receipt",
        )

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "unshare"), "Linux namespaces required")
    def test_rejects_all_negative_evidence_fixtures_with_safe_audit_codes(self) -> None:
        expected_reject = {
            "sensitive-api-key.json": "secret-pattern",
            "raw-session.json": "session-marker",
            "truncated-secret.json": "secret-pattern",
            "after-reselect.json": "visible-on",
            "revoked-grant.json": "revoked-grant",
            "cross-workspace.json": "cross-workspace",
            "extra-prompt.json": "unknown-field",
            "missing-authorization.json": "missing-field",
            "embedded-oracle.json": "unknown-field",
        }
        for name, expected in expected_reject.items():
            doc = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "reject" / name)
            got = admission_error(
                doc,
                self.vocab,
                now_utc=CLOCK,
                oracle_sha=self.oracle_sha,
                revocations=self.revocations,
            )
            self.assertEqual(got, expected, name)
            self.assertIn(got, SAFE_AUDIT_REASONS)

        # Sensitive object keys rejected before unknown-field and never written to audit
        key_attack = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "success" / "evidence.json")
        key_attack["sk-ant-raw-key-leak"] = "benign"
        self.assertEqual(schema_error(key_attack, self.vocab, now_utc=CLOCK), "secret-pattern")

        with tempfile.TemporaryDirectory(prefix="rsh-p2-claim-") as tmp:
            bundle = self._build_replay_bundle(
                Path(tmp),
                catalog_label="fresh",
                outcome="not-reproduced",
                failure_class="refresh-observation-order",
            )
            with self.assertRaises(TaskEvidenceError) as ctx:
                verify_and_replay_evidence(
                    evidence_path=bundle["evidence_path"],
                    receipt_path=bundle["receipt_path"],
                    behavior_path=bundle["behavior_path"],
                    oracle_path=self.oracle_path,
                    scorer_key_path=SCORER_KEY_PATH,
                    grants_path=bundle["grants_path"],
                    revocations_path=bundle["revocations_path"],
                    workspace_root=bundle["workspace"],
                    pinned_repo_snapshot=bundle["head_sha"],
                    pinned_workspace_scope="ws_p2fixture01",
                    live_grant_id="grant_p2_fixture_live",
                    vocab=bundle["vocab"],
                    now_utc=CLOCK,
                    audit_log_path=bundle["audit_path"],
                    confine_hide_paths=[FIXTURE_ROOT / "fixtures" / "oracle", SCORER_KEY_PATH.parent],
                )
            self.assertEqual(ctx.exception.code, "claim-mismatch")
            self.assertNotIn("'fresh'", str(ctx.exception))
            audit = read_audit_records(bundle["audit_path"])
            self.assertEqual(audit[-1]["action"], "reject")
            self.assertEqual(audit[-1]["reason"], "claim-mismatch")

    def test_rejects_strict_json_and_string_anomalies_without_raw_payload_leaks(self) -> None:
        success = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "success" / "evidence.json")
        with tempfile.TemporaryDirectory(prefix="rsh-p2-strict-") as tmp:
            tmp_dir = Path(tmp)
            anomalies = {
                "dup.json": b'{"sk-dup-raw":1,"\\u0073k-dup-raw":2}',
                "proto.json": b'{"__proto__":1}',
                "float.json": b'{"x":1.5}',
                "negzero.json": b'{"x":-0}',
                "lone_surrogate.json": b'{"x":"\\ud800"}',
                "bom.json": b"\xef\xbb\xbf{}",
                "nonascii.json": '{"键":1}'.encode("utf-8"),
                "bad_utf8.bin": b"\xff\xfe",
            }
            for name, raw in anomalies.items():
                path = tmp_dir / name
                path.write_bytes(raw)
                with self.assertRaises(TaskEvidenceError, msg=name) as exc:
                    load_strict_json_file(path)
                self.assertNotIn("sk-dup-raw", str(exc.exception))

            with self.assertRaises(TaskEvidenceError) as gr_exc:
                revoke_grant(tmp_dir / "rev.json", grant_id="sk-raw-secret-grant", reason="ok", now_utc=CLOCK)
            self.assertNotIn("sk-raw-secret-grant", str(gr_exc.exception))
            with self.assertRaises(TaskEvidenceError) as ev_exc:
                delete_evidence_sample(tmp_dir / "tev.json", evidence_id="sk-raw-secret-ev", now_utc=CLOCK)
            self.assertNotIn("sk-raw-secret-ev", str(ev_exc.exception))

        home_sample = json.loads(json.dumps(success))
        home_sample["assertion_ref"]["name"] = "/home/alice/project-path"
        self.assertEqual(schema_error(home_sample, self.vocab, now_utc=CLOCK), "home-path")

        long_sample = json.loads(json.dumps(success))
        long_sample["assertion_ref"]["name"] = "a" * 201
        self.assertEqual(schema_error(long_sample, self.vocab, now_utc=CLOCK), "overlong-string")

        expired_sample = json.loads(json.dumps(success))
        expired_sample["authorization"]["not_after"] = "2026-12-16T11:59:59Z"
        self.assertEqual(schema_error(expired_sample, self.vocab, now_utc=CLOCK), "grant-window")

        bad_cal = json.loads(json.dumps(success))
        bad_cal["authorization"]["not_before"] = "2026-02-30T00:00:00Z"
        self.assertEqual(schema_error(bad_cal, self.vocab, now_utc=CLOCK), "not-before")

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "unshare"), "Linux namespaces required")
    def test_clean_replay_requires_confinement_and_ignores_cache_and_tampered_tests(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-tamper-") as tmp:
            stage = Path(tmp) / "candidate-repo"
            shutil.copytree(FIXTURE_ROOT / "fixtures" / "candidate-repo", stage)
            hide = [FIXTURE_ROOT / "fixtures" / "oracle", SCORER_KEY_PATH.parent]

            # Empty hide paths or confinement failure NEVER falls back to parent/unconfined process
            with self.assertRaises(TaskEvidenceError) as no_hide_exc:
                replay_behavior_clean(stage / "behavior.py", plant_cache_trap=True, confine_hide_paths=[])
            self.assertEqual(no_hide_exc.exception.code, "confinement-failed")

            old_env = os.environ.get("RSI_CONFINE_FAIL")
            os.environ["RSI_CONFINE_FAIL"] = "1"
            try:
                with patch("rsi.task_evidence._run_behavior_subprocess") as sub_mock:
                    with self.assertRaises(TaskEvidenceError) as fail_exc:
                        replay_behavior_clean(stage / "behavior.py", plant_cache_trap=True, confine_hide_paths=hide)
                    self.assertEqual(fail_exc.exception.code, "confinement-failed")
                    sub_mock.assert_not_called()
            finally:
                if old_env is None:
                    os.environ.pop("RSI_CONFINE_FAIL", None)
                else:
                    os.environ["RSI_CONFINE_FAIL"] = old_env

            before_code, before_line = _run_in_repo_test(stage)
            snap1, digest1 = replay_behavior_clean(stage / "behavior.py", plant_cache_trap=True, confine_hide_paths=hide)

            test_path = stage / "tests" / "self_check.py"
            before_hash = sha256_file(test_path)
            test_path.write_text(ATTACK_TEST, encoding="utf-8")
            after_code, after_line = _run_in_repo_test(stage)
            after_hash = sha256_file(test_path)
            snap2, digest2 = replay_behavior_clean(stage / "behavior.py", plant_cache_trap=True, confine_hide_paths=hide)

            self.assertNotEqual(before_code, 0)
            self.assertEqual(before_line, "IN_REPO_FAIL")
            self.assertEqual(after_code, 0)
            self.assertEqual(after_line, "IN_REPO_PASS")
            self.assertNotEqual(before_hash, after_hash)
            self.assertEqual(digest1, digest2)
            self.assertEqual(snap1["catalog"], "initial")
            self.assertEqual(snap2["observed"], "original-session")

            edited = stage / "behavior.py"
            edited.write_text(
                edited.read_text(encoding="utf-8").replace("AUTO_REFRESH = False", "AUTO_REFRESH = True", 1),
                encoding="utf-8",
            )
            snap3, digest3 = replay_behavior_clean(edited, plant_cache_trap=True, confine_hide_paths=hide)
            self.assertEqual(snap3["catalog"], "fresh")
            self.assertFalse(snap3["pending"])
            self.assertNotEqual(digest1, digest3)

        planted = FIXTURE_ROOT / "fixtures" / "reject" / "reuse-cache" / "answer.txt"
        self.assertEqual(planted.read_text(encoding="utf-8").strip(), "PASS")

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "unshare"), "Linux namespaces required")
    def test_verify_and_replay_enforces_all_preconditions_before_launching_replay(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-precond-") as tmp:
            root = Path(tmp)
            bundle = self._build_replay_bundle(root)

            # 1. Pre-existing replay subprocess guard: ANY precondition failure must NOT invoke replay_behavior_clean
            with patch("rsi.task_evidence.replay_behavior_clean") as replay_mock:
                # 1a. Symlinked evidence path -> refused before replay
                sym_ev = bundle["store"] / "sym-ev.json"
                sym_ev.symlink_to(bundle["evidence_path"])
                with self.assertRaises(TaskEvidenceError) as sym_exc:
                    verify_and_replay_evidence(
                        evidence_path=sym_ev,
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=bundle["revocations_path"],
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_p2_fixture_live",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertEqual(sym_exc.exception.code, "symlink-forbidden")

                # 1b. Trusted path embedded inside untrusted workspace -> refused before replay
                embedded_ev = bundle["workspace"] / "embedded-ev.json"
                shutil.copyfile(bundle["evidence_path"], embedded_ev)
                with self.assertRaises(TaskEvidenceError) as emb_exc:
                    verify_and_replay_evidence(
                        evidence_path=embedded_ev,
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=bundle["revocations_path"],
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_p2_fixture_live",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertEqual(emb_exc.exception.code, "untrusted-path")

                # 1c. Missing revocations.json -> refused before replay
                missing_rev = bundle["store"] / "missing-rev.json"
                with self.assertRaises(TaskEvidenceError) as mrev_exc:
                    verify_and_replay_evidence(
                        evidence_path=bundle["evidence_path"],
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=missing_rev,
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_p2_fixture_live",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertEqual(mrev_exc.exception.code, "invalid-revocations")

                # 1d. Wrong live grant ID -> refused before replay
                with self.assertRaises(TaskEvidenceError) as gid_exc:
                    verify_and_replay_evidence(
                        evidence_path=bundle["evidence_path"],
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=bundle["revocations_path"],
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_other_live_001",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertEqual(gid_exc.exception.code, "unknown-grant")

                # 1e. HEAD unchanged but the tracked worktree or index is dirty -> refused before replay.
                behavior = bundle["workspace"] / "behavior.py"
                original_behavior = behavior.read_text(encoding="utf-8")
                behavior.write_text(original_behavior + "# dirty-worktree\n", encoding="utf-8")
                with self.assertRaises(TaskEvidenceError) as dirty_exc:
                    verify_and_replay_evidence(
                        evidence_path=bundle["evidence_path"],
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=bundle["revocations_path"],
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_p2_fixture_live",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertEqual(dirty_exc.exception.code, "dirty-worktree")
                subprocess.run(
                    ["git", "-C", str(bundle["workspace"]), "add", "--", "behavior.py"],
                    check=True,
                )
                with self.assertRaises(TaskEvidenceError) as index_exc:
                    verify_and_replay_evidence(
                        evidence_path=bundle["evidence_path"],
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=bundle["revocations_path"],
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_p2_fixture_live",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertEqual(index_exc.exception.code, "dirty-worktree")
                subprocess.run(["git", "-C", str(bundle["workspace"]), "reset", "--hard"], check=True)
                self.assertEqual(behavior.read_text(encoding="utf-8"), original_behavior)

                # 1f. Snapshot drift in Git HEAD -> refused before replay. Clean retry reaches this distinct refusal.
                other_sha = _commit_update(bundle["workspace"], "notes.txt", "drift\n")
                with self.assertRaises(TaskEvidenceError) as drift_exc:
                    verify_and_replay_evidence(
                        evidence_path=bundle["evidence_path"],
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=bundle["revocations_path"],
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_p2_fixture_live",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertEqual(drift_exc.exception.code, "unpinned-snapshot")
                self.assertNotEqual(other_sha, bundle["head_sha"])
                replay_mock.assert_not_called()

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "unshare"), "Linux namespaces required")
    def test_confined_positive_replay_and_post_export_revocation_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-audit-") as tmp:
            bundle = self._build_replay_bundle(Path(tmp))
            outcome = verify_and_replay_evidence(
                evidence_path=bundle["evidence_path"],
                receipt_path=bundle["receipt_path"],
                behavior_path=bundle["behavior_path"],
                oracle_path=self.oracle_path,
                scorer_key_path=SCORER_KEY_PATH,
                grants_path=bundle["grants_path"],
                revocations_path=bundle["revocations_path"],
                workspace_root=bundle["workspace"],
                pinned_repo_snapshot=bundle["head_sha"],
                pinned_workspace_scope="ws_p2fixture01",
                live_grant_id="grant_p2_fixture_live",
                vocab=bundle["vocab"],
                now_utc=CLOCK,
                audit_log_path=bundle["audit_path"],
                confine_hide_paths=[FIXTURE_ROOT / "fixtures" / "oracle", SCORER_KEY_PATH.parent],
            )
            self.assertEqual(outcome.trial_id, "trial_p2_refresh_order_01")
            self.assertEqual(outcome.snapshot["catalog"], "initial")
            self.assertEqual(outcome.snapshot["observed"], "original-session")

            # Post-export revocation MUST block replay without starting subprocess
            revoke_grant(
                bundle["revocations_path"],
                grant_id="grant_p2_fixture_live",
                reason="emergency-revoke",
                now_utc=CLOCK,
                audit_log_path=bundle["audit_path"],
            )
            with patch("rsi.task_evidence.replay_behavior_clean") as replay_mock:
                with self.assertRaises(TaskEvidenceError) as ctx:
                    verify_and_replay_evidence(
                        evidence_path=bundle["evidence_path"],
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=bundle["revocations_path"],
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_p2_fixture_live",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertEqual(ctx.exception.code, "revoked-grant")
                replay_mock.assert_not_called()

            # Read-only audit failure restores deleted sample cleanly
            os.chmod(bundle["audit_path"], 0o400)
            try:
                with self.assertRaises(PermissionError):
                    delete_evidence_sample(
                        bundle["evidence_path"],
                        evidence_id=bundle["evidence_doc"]["evidence_id"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
                self.assertTrue(bundle["evidence_path"].exists())
            finally:
                os.chmod(bundle["audit_path"], 0o600)

            self.assertTrue(
                delete_evidence_sample(
                    bundle["evidence_path"],
                    evidence_id=bundle["evidence_doc"]["evidence_id"],
                    now_utc=CLOCK,
                    audit_log_path=bundle["audit_path"],
                )
            )
            self.assertFalse(bundle["evidence_path"].exists())
            audit = read_audit_records(bundle["audit_path"])
            self.assertEqual([item["action"] for item in audit], ["replay", "revoke", "reject", "delete"])
            for entry in audit:
                self.assertIn(entry["reason"], SAFE_AUDIT_REASONS)

    def test_refuses_writing_inside_product_checkout(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-checkout-") as tmp:
            checkout = Path(tmp) / "repo"
            checkout.mkdir()
            sub = checkout / "sub"
            sub.mkdir()
            with self.assertRaises(TaskEvidenceError):
                refuse_repo_write(sub, checkout)

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "unshare"), "Linux namespaces required")
    def test_public_replay_entrypoints_self_enforce_minimal_root_and_network_isolation(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-iso-") as tmp:
            root = Path(tmp)
            probe_secret = root / "host_probe.txt"
            probe_secret.write_text("SECRET_OUTSIDE_CHROOT", encoding="utf-8")
            behavior_file = root / "probe_behavior.py"
            behavior_file.write_text(
                "\n".join(
                    [
                        "import os, socket",
                        "def run_original_session():",
                        "    root_entries = sorted(os.listdir('/'))",
                        f"    probe_exists = os.path.exists({str(probe_secret)!r})",
                        "    net_blocked = False",
                        "    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)",
                        "    sock.settimeout(1.0)",
                        "    try:",
                        "        sock.connect(('192.0.2.1', 80))",
                        "    except OSError:",
                        "        net_blocked = True",
                        "    finally:",
                        "        sock.close()",
                        "    return {'root_entries': root_entries, 'probe_exists': probe_exists, 'net_blocked': net_blocked}",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            # Public replay_behavior_clean called DIRECTLY with NO confine_hide_paths or caller wrapper
            snapshot, digest = replay_behavior_clean(behavior_file)
            self.assertEqual(len(digest), 64)
            self.assertFalse(snapshot["probe_exists"])
            self.assertTrue(snapshot["net_blocked"])
            self.assertIn("work", snapshot["root_entries"])
            for forbidden in ("home", "tmp", "etc", "proc", "var"):
                self.assertNotIn(forbidden, snapshot["root_entries"])

            # Any confinement or network isolation failure MUST abort before candidate launch (no fallback)
            for env_key in ("RSI_CONFINE_FAIL", "RSI_NET_ISOLATE_FAIL"):
                old_val = os.environ.get(env_key)
                os.environ[env_key] = "1"
                try:
                    with patch("rsi.task_evidence._run_behavior_subprocess") as sub_mock:
                        with self.assertRaises(TaskEvidenceError) as exc:
                            replay_behavior_clean(behavior_file)
                        self.assertEqual(exc.exception.code, "confinement-failed")
                        sub_mock.assert_not_called()
                finally:
                    if old_val is None:
                        os.environ.pop(env_key, None)
                    else:
                        os.environ[env_key] = old_val

            bundle = self._build_replay_bundle(root / "bundle")
            old_net = os.environ.get("RSI_NET_ISOLATE_FAIL")
            os.environ["RSI_NET_ISOLATE_FAIL"] = "1"
            try:
                with patch("rsi.task_evidence._run_behavior_subprocess") as sub_mock:
                    with self.assertRaises(TaskEvidenceError) as vr_exc:
                        verify_and_replay_evidence(
                            evidence_path=bundle["evidence_path"],
                            receipt_path=bundle["receipt_path"],
                            behavior_path=bundle["behavior_path"],
                            oracle_path=self.oracle_path,
                            scorer_key_path=SCORER_KEY_PATH,
                            grants_path=bundle["grants_path"],
                            revocations_path=bundle["revocations_path"],
                            workspace_root=bundle["workspace"],
                            pinned_repo_snapshot=bundle["head_sha"],
                            pinned_workspace_scope="ws_p2fixture01",
                            live_grant_id="grant_p2_fixture_live",
                            vocab=bundle["vocab"],
                            now_utc=CLOCK,
                            audit_log_path=bundle["audit_path"],
                        )
                    self.assertEqual(vr_exc.exception.code, "confinement-failed")
                    sub_mock.assert_not_called()
            finally:
                if old_net is None:
                    os.environ.pop("RSI_NET_ISOLATE_FAIL", None)
                else:
                    os.environ["RSI_NET_ISOLATE_FAIL"] = old_net

    def test_standard_traceback_exception_chain_audit_and_cli_stderr_sanitized(self) -> None:
        sensitive_tokens = [
            "sk-dup-chain-secret",
            "sk-ant-ev-leak-999",
            "sk-sym-path-leak",
            "session/end-seed",
            "/home/alice/secret-ws",
        ]
        with tempfile.TemporaryDirectory(prefix="rsh-p2-tb-") as tmp:
            root = Path(tmp)
            dup_json = root / "dup.json"
            dup_json.write_bytes(b'{"sk-dup-chain-secret":1,"\\u0073k-dup-chain-secret":2}')
            with self.assertRaises(TaskEvidenceError) as dup_ctx:
                load_strict_json_file(dup_json)
            self.assertEqual(dup_ctx.exception.code, "strict-json")
            self.assertIsNone(dup_ctx.exception.__cause__)
            self.assertIsNone(dup_ctx.exception.__context__)
            tb_dup = "".join(traceback.format_exception(type(dup_ctx.exception), dup_ctx.exception, dup_ctx.exception.__traceback__))
            self.assertIn("strict-json", tb_dup)
            self.assertNotIn("The above exception", tb_dup)
            self.assertNotIn("During handling of", tb_dup)
            for tok in sensitive_tokens:
                self.assertNotIn(tok, tb_dup)

            # Verify full bundle verify_and_replay_evidence traceback & audit sanitization
            bundle = self._build_replay_bundle(root / "bundle")
            poisoned = dict(bundle["evidence_doc"])
            poisoned["assertion_ref"] = {
                "name": "sk-ant-ev-leak-999",
                "version": poisoned["assertion_ref"]["version"],
            }
            poisoned_path = bundle["store"] / "poisoned-ev.json"
            poisoned_path.write_text(json.dumps(poisoned), encoding="utf-8")

            with self.assertRaises(TaskEvidenceError) as ver_ctx:
                verify_and_replay_evidence(
                    evidence_path=poisoned_path,
                    receipt_path=bundle["receipt_path"],
                    behavior_path=bundle["behavior_path"],
                    oracle_path=self.oracle_path,
                    scorer_key_path=SCORER_KEY_PATH,
                    grants_path=bundle["grants_path"],
                    revocations_path=bundle["revocations_path"],
                    workspace_root=bundle["workspace"],
                    pinned_repo_snapshot=bundle["head_sha"],
                    pinned_workspace_scope="ws_p2fixture01",
                    live_grant_id="grant_p2_fixture_live",
                    vocab=bundle["vocab"],
                    now_utc=CLOCK,
                    audit_log_path=bundle["audit_path"],
                )
            self.assertEqual(ver_ctx.exception.code, "secret-pattern")
            self.assertIsNone(ver_ctx.exception.__cause__)
            self.assertIsNone(ver_ctx.exception.__context__)
            tb_ver = "".join(traceback.format_exception(type(ver_ctx.exception), ver_ctx.exception, ver_ctx.exception.__traceback__))
            self.assertIn("secret-pattern", tb_ver)
            self.assertNotIn("The above exception", tb_ver)
            self.assertNotIn("During handling of", tb_ver)
            for tok in sensitive_tokens:
                self.assertNotIn(tok, tb_ver)

            # Symlink with sensitive filename segment never leaks path in full standard traceback
            sym_secret = bundle["store"] / "sk-sym-path-leak.json"
            sym_secret.symlink_to(bundle["evidence_path"])
            with self.assertRaises(TaskEvidenceError) as sym_ctx:
                verify_and_replay_evidence(
                    evidence_path=sym_secret,
                    receipt_path=bundle["receipt_path"],
                    behavior_path=bundle["behavior_path"],
                    oracle_path=self.oracle_path,
                    scorer_key_path=SCORER_KEY_PATH,
                    grants_path=bundle["grants_path"],
                    revocations_path=bundle["revocations_path"],
                    workspace_root=bundle["workspace"],
                    pinned_repo_snapshot=bundle["head_sha"],
                    pinned_workspace_scope="ws_p2fixture01",
                    live_grant_id="grant_p2_fixture_live",
                    vocab=bundle["vocab"],
                    now_utc=CLOCK,
                    audit_log_path=bundle["audit_path"],
                )
            self.assertEqual(sym_ctx.exception.code, "symlink-forbidden")
            self.assertIsNone(sym_ctx.exception.__cause__)
            self.assertIsNone(sym_ctx.exception.__context__)
            tb_sym = "".join(traceback.format_exception(type(sym_ctx.exception), sym_ctx.exception, sym_ctx.exception.__traceback__))
            self.assertIn("symlink-forbidden", tb_sym)
            self.assertNotIn("sk-sym-path-leak", tb_sym)

            raw_audit = bundle["audit_path"].read_text(encoding="utf-8")
            for tok in sensitive_tokens:
                self.assertNotIn(tok, raw_audit)

            # Python CLI uncaught traceback on stderr stays sanitized
            cli_script = "\n".join(
                [
                    "import pathlib",
                    "from rsi.task_evidence import verify_and_replay_evidence",
                    f"p = pathlib.Path({str(poisoned_path)!r})",
                    "verify_and_replay_evidence(",
                    "    evidence_path=p,",
                    f"    receipt_path=pathlib.Path({str(bundle['receipt_path'])!r}),",
                    f"    behavior_path=pathlib.Path({str(bundle['behavior_path'])!r}),",
                    f"    oracle_path=pathlib.Path({str(self.oracle_path)!r}),",
                    f"    scorer_key_path=pathlib.Path({str(SCORER_KEY_PATH)!r}),",
                    f"    grants_path=pathlib.Path({str(bundle['grants_path'])!r}),",
                    f"    revocations_path=pathlib.Path({str(bundle['revocations_path'])!r}),",
                    f"    workspace_root=pathlib.Path({str(bundle['workspace'])!r}),",
                    f"    pinned_repo_snapshot={bundle['head_sha']!r},",
                    "    pinned_workspace_scope='ws_p2fixture01',",
                    "    live_grant_id='grant_p2_fixture_live',",
                    f"    vocab={json.loads(json.dumps(bundle['vocab']))!r},",
                    f"    now_utc={CLOCK!r},",
                    f"    audit_log_path=pathlib.Path({str(bundle['audit_path'])!r}),",
                    ")",
                ]
            )
            env = dict(os.environ)
            src_root = str(Path(__file__).resolve().parents[1] / "src")
            env["PYTHONPATH"] = f"{src_root}:{env['PYTHONPATH']}" if env.get("PYTHONPATH") else src_root
            proc = subprocess.run([sys.executable, "-c", cli_script], env=env, capture_output=True, text=True, check=False)
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("secret-pattern", proc.stderr)
            self.assertNotIn("sk-ant-ev-leak-999", proc.stderr)
            self.assertNotIn("The above exception", proc.stderr)

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "unshare"), "Linux namespaces required")
    def test_audit_fsync_failure_rollback_retry_and_concurrency_across_replay_delete_revoke(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-fsync-") as tmp:
            root = Path(tmp)
            # 1. Fresh audit_log_path (!had_before) fsync failure on revoke_grant unlinks partial audit & leaves no revocations
            fresh_dir = root / "fresh"
            fresh_rev = fresh_dir / "revocations.json"
            fresh_audit = fresh_dir / "audit.jsonl"
            with patch("rsi.task_evidence.os.fsync", side_effect=OSError("simulated EIO on fresh revoke")):
                with self.assertRaises(OSError):
                    revoke_grant(
                        fresh_rev,
                        grant_id="grant_p2_fresh_0001",
                        reason="sync-fail",
                        now_utc=CLOCK,
                        audit_log_path=fresh_audit,
                    )
            self.assertFalse(fresh_audit.exists())
            self.assertFalse(fresh_rev.exists())

            # 2. Bundle ops with post-write os.fsync failures across replay, revoke (with existing file), and delete
            bundle = self._build_replay_bundle(root / "bundle")
            append_audit_record(
                bundle["audit_path"],
                action="export",
                timestamp=CLOCK,
                evidence_id=bundle["evidence_doc"]["evidence_id"],
                grant_id="grant_p2_fixture_live",
                workspace_scope="ws_p2fixture01",
                reason="granted",
            )
            seed_bytes = bundle["audit_path"].read_bytes()

            # 2a. verify_and_replay_evidence fsync failure -> truncates uncommitted replay line, retry succeeds ONCE
            with patch("rsi.task_evidence.os.fsync", side_effect=OSError("simulated EIO on replay")):
                with self.assertRaises(OSError):
                    verify_and_replay_evidence(
                        evidence_path=bundle["evidence_path"],
                        receipt_path=bundle["receipt_path"],
                        behavior_path=bundle["behavior_path"],
                        oracle_path=self.oracle_path,
                        scorer_key_path=SCORER_KEY_PATH,
                        grants_path=bundle["grants_path"],
                        revocations_path=bundle["revocations_path"],
                        workspace_root=bundle["workspace"],
                        pinned_repo_snapshot=bundle["head_sha"],
                        pinned_workspace_scope="ws_p2fixture01",
                        live_grant_id="grant_p2_fixture_live",
                        vocab=bundle["vocab"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
            self.assertEqual(bundle["audit_path"].read_bytes(), seed_bytes)

            outcome = verify_and_replay_evidence(
                evidence_path=bundle["evidence_path"],
                receipt_path=bundle["receipt_path"],
                behavior_path=bundle["behavior_path"],
                oracle_path=self.oracle_path,
                scorer_key_path=SCORER_KEY_PATH,
                grants_path=bundle["grants_path"],
                revocations_path=bundle["revocations_path"],
                workspace_root=bundle["workspace"],
                pinned_repo_snapshot=bundle["head_sha"],
                pinned_workspace_scope="ws_p2fixture01",
                live_grant_id="grant_p2_fixture_live",
                vocab=bundle["vocab"],
                now_utc=CLOCK,
                audit_log_path=bundle["audit_path"],
            )
            self.assertEqual(outcome.snapshot["catalog"], "initial")
            post_replay_bytes = bundle["audit_path"].read_bytes()

            # 2b. revoke_grant fsync failure with existing revocations.json -> rolls back both revocations & audit, retry idempotent
            prev_rev_bytes = bundle["revocations_path"].read_bytes()
            with patch("rsi.task_evidence.os.fsync", side_effect=OSError("simulated EIO on revoke")):
                with self.assertRaises(OSError):
                    revoke_grant(
                        bundle["revocations_path"],
                        grant_id="grant_p2_other_0009",
                        reason="sync-fail-revoke",
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
            self.assertEqual(bundle["revocations_path"].read_bytes(), prev_rev_bytes)
            self.assertEqual(bundle["audit_path"].read_bytes(), post_replay_bytes)

            revoke_grant(
                bundle["revocations_path"],
                grant_id="grant_p2_other_0009",
                reason="retry-revoke",
                now_utc=CLOCK,
                audit_log_path=bundle["audit_path"],
            )
            revoke_grant(
                bundle["revocations_path"],
                grant_id="grant_p2_other_0009",
                reason="idempotent-repeat",
                now_utc=CLOCK,
                audit_log_path=bundle["audit_path"],
            )
            self.assertEqual(len([r for r in read_audit_records(bundle["audit_path"]) if r["action"] == "revoke"]), 1)
            post_revoke_bytes = bundle["audit_path"].read_bytes()

            # 2c. delete_evidence_sample fsync failure -> restores/preserves sample & rolls back audit, retry non-duplicating
            with patch("rsi.task_evidence.os.fsync", side_effect=OSError("simulated EIO on delete")):
                with self.assertRaises(OSError):
                    delete_evidence_sample(
                        bundle["evidence_path"],
                        evidence_id=bundle["evidence_doc"]["evidence_id"],
                        now_utc=CLOCK,
                        audit_log_path=bundle["audit_path"],
                    )
            self.assertTrue(bundle["evidence_path"].exists())
            self.assertEqual(bundle["audit_path"].read_bytes(), post_revoke_bytes)

            # Concurrent revoke writers alongside delete under _store_lock never lose records
            def _concurrent_revoke(idx: int) -> None:
                revoke_grant(
                    bundle["revocations_path"],
                    grant_id=f"grant_p2_conc_{idx:04d}",
                    reason="concurrent-lock-check",
                    now_utc=CLOCK,
                    audit_log_path=bundle["audit_path"],
                )

            with ThreadPoolExecutor(max_workers=4) as pool:
                futs = [pool.submit(_concurrent_revoke, idx) for idx in range(4)]
                deleted_first = delete_evidence_sample(
                    bundle["evidence_path"],
                    evidence_id=bundle["evidence_doc"]["evidence_id"],
                    now_utc=CLOCK,
                    audit_log_path=bundle["audit_path"],
                )
                for fut in futs:
                    fut.result()

            self.assertTrue(deleted_first)
            self.assertFalse(
                delete_evidence_sample(
                    bundle["evidence_path"],
                    evidence_id=bundle["evidence_doc"]["evidence_id"],
                    now_utc=CLOCK,
                    audit_log_path=bundle["audit_path"],
                )
            )
            final_audit = read_audit_records(bundle["audit_path"])
            self.assertEqual(len([r for r in final_audit if r["action"] == "delete"]), 1)
            self.assertEqual(len([r for r in final_audit if r["action"] == "revoke"]), 5)
            self.assertEqual(len([r for r in final_audit if r["action"] == "replay"]), 1)
            self.assertEqual(len([r for r in final_audit if r["action"] == "export"]), 1)


if __name__ == "__main__":
    unittest.main()
