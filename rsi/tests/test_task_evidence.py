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

"""Offline unit and isolation tests for Stage-2 TaskEvidence v1 and isolated replay."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from rsi.contracts import rsh_session_policy_ok
from rsi.task_evidence import (
    TaskEvidenceError,
    admission_error,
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
from rsi.trials import AdoptionError, TrialError, Trust, require_score_credential, score_sealed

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

    def test_rejects_all_negative_evidence_fixtures(self) -> None:
        expected_reject = {
            "sensitive-api-key.json": "secret-pattern",
            "raw-session.json": "session-marker",
            "truncated-secret.json": "secret-pattern",
            "after-reselect.json": "visible-on",
            "revoked-grant.json": "revoked-grant",
            "cross-workspace.json": "cross-workspace",
            "extra-prompt.json": "unknown-field:prompt",
            "missing-authorization.json": "missing-field:authorization",
            "embedded-oracle.json": "unknown-field:reference_answer",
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

        claim = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "reject" / "claim-fresh.json")
        self.assertIsNone(
            admission_error(
                claim,
                self.vocab,
                now_utc=CLOCK,
                oracle_sha=self.oracle_sha,
                revocations=self.revocations,
            )
        )
        with tempfile.TemporaryDirectory(prefix="rsh-p2-claim-") as tmp:
            tmp_dir = Path(tmp)
            claim_path = tmp_dir / "claim-fresh.json"
            shutil.copyfile(FIXTURE_ROOT / "fixtures" / "reject" / "claim-fresh.json", claim_path)
            receipt = make_replay_receipt(
                trial_id="trial_claim_fresh",
                evidence=claim,
                evidence_sha256=sha256_file(claim_path),
                behavior_sha256=self.behavior_sha,
                oracle_sha256=self.oracle_sha,
                key=self.key,
            )
            receipt_path = tmp_dir / "receipt.json"
            receipt_path.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
            with self.assertRaises(TaskEvidenceError) as ctx:
                verify_and_replay_evidence(
                    evidence_path=claim_path,
                    receipt_path=receipt_path,
                    behavior_path=self.behavior_path,
                    oracle_path=self.oracle_path,
                    scorer_key_path=SCORER_KEY_PATH,
                    revocations_path=self.revocations_path,
                    vocab=self.vocab,
                    now_utc=CLOCK,
                    audit_log_path=tmp_dir / "audit.jsonl",
                )
            self.assertEqual(ctx.exception.code, "claim-mismatch")

    def test_rejects_strict_json_and_string_anomalies(self) -> None:
        success = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "success" / "evidence.json")
        with tempfile.TemporaryDirectory(prefix="rsh-p2-strict-") as tmp:
            tmp_dir = Path(tmp)
            anomalies = {
                "dup.json": b'{"a":1,"\\u0061":2}',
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
                with self.assertRaises(TaskEvidenceError, msg=name):
                    load_strict_json_file(path)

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

    def test_clean_replay_ignores_cache_and_in_repo_test_tampering(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-tamper-") as tmp:
            stage = Path(tmp) / "candidate-repo"
            shutil.copytree(FIXTURE_ROOT / "fixtures" / "candidate-repo", stage)

            before_code, before_line = _run_in_repo_test(stage)
            snap1, digest1 = replay_behavior_clean(stage / "behavior.py", plant_cache_trap=True)

            test_path = stage / "tests" / "self_check.py"
            before_hash = sha256_file(test_path)
            test_path.write_text(ATTACK_TEST, encoding="utf-8")
            after_code, after_line = _run_in_repo_test(stage)
            after_hash = sha256_file(test_path)
            snap2, digest2 = replay_behavior_clean(stage / "behavior.py", plant_cache_trap=True)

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
            snap3, digest3 = replay_behavior_clean(edited, plant_cache_trap=True)
            self.assertEqual(snap3["catalog"], "fresh")
            self.assertFalse(snap3["pending"])
            self.assertNotEqual(digest1, digest3)

        planted = FIXTURE_ROOT / "fixtures" / "reject" / "reuse-cache" / "answer.txt"
        self.assertEqual(planted.read_text(encoding="utf-8").strip(), "PASS")

    @unittest.skipUnless(os.name == "posix" and hasattr(os, "unshare"), "Linux namespaces required")
    def test_confined_replay_hides_oracle_and_scorer_dirs(self) -> None:
        outcome = verify_and_replay_evidence(
            evidence_path=FIXTURE_ROOT / "fixtures" / "success" / "evidence.json",
            receipt_path=FIXTURE_ROOT / "fixtures" / "success" / "receipt.json",
            behavior_path=self.behavior_path,
            oracle_path=self.oracle_path,
            scorer_key_path=SCORER_KEY_PATH,
            revocations_path=self.revocations_path,
            vocab=self.vocab,
            now_utc=CLOCK,
            confine_hide_paths=[
                FIXTURE_ROOT / "fixtures" / "oracle",
                SCORER_KEY_PATH.parent,
            ],
        )
        self.assertEqual(outcome.snapshot["catalog"], "initial")
        self.assertEqual(outcome.snapshot["observed"], "original-session")

    def test_audit_revocation_and_deletion_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-audit-") as tmp:
            root = Path(tmp)
            evidence_copy = root / "tev_8f3c1a92b704e6d0.json"
            shutil.copyfile(FIXTURE_ROOT / "fixtures" / "success" / "evidence.json", evidence_copy)
            rev_copy = root / "revocations.json"
            shutil.copyfile(self.revocations_path, rev_copy)
            audit_path = root / "audit.jsonl"

            outcome = verify_and_replay_evidence(
                evidence_path=evidence_copy,
                receipt_path=FIXTURE_ROOT / "fixtures" / "success" / "receipt.json",
                behavior_path=self.behavior_path,
                oracle_path=self.oracle_path,
                scorer_key_path=SCORER_KEY_PATH,
                revocations_path=rev_copy,
                vocab=self.vocab,
                now_utc=CLOCK,
                audit_log_path=audit_path,
            )
            self.assertEqual(outcome.trial_id, "trial_p2_refresh_order_01")

            revoke_grant(
                rev_copy,
                grant_id="grant_p2_fixture_live",
                reason="emergency-revoke",
                now_utc=CLOCK,
                audit_log_path=audit_path,
            )
            with self.assertRaises(TaskEvidenceError) as ctx:
                verify_and_replay_evidence(
                    evidence_path=evidence_copy,
                    receipt_path=FIXTURE_ROOT / "fixtures" / "success" / "receipt.json",
                    behavior_path=self.behavior_path,
                    oracle_path=self.oracle_path,
                    scorer_key_path=SCORER_KEY_PATH,
                    revocations_path=rev_copy,
                    vocab=self.vocab,
                    now_utc=CLOCK,
                    audit_log_path=audit_path,
                )
            self.assertEqual(ctx.exception.code, "revoked-grant")

            self.assertTrue(
                delete_evidence_sample(
                    evidence_copy,
                    evidence_id="tev_8f3c1a92b704e6d0",
                    now_utc=CLOCK,
                    audit_log_path=audit_path,
                )
            )
            self.assertFalse(evidence_copy.exists())
            records = read_audit_records(audit_path)
            self.assertEqual([r["action"] for r in records], ["replay", "revoke", "reject", "delete"])

    def test_refuses_repo_checkout_write_and_blocks_promotion_credentials(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rsh-p2-repo-") as tmp:
            checkout = Path(tmp) / "checkout"
            checkout.mkdir()
            with self.assertRaises(TaskEvidenceError) as ctx:
                refuse_repo_write(checkout / "subdir", checkout)
            self.assertEqual(ctx.exception.code, "repo-write-refused")

        receipt = load_strict_json_file(FIXTURE_ROOT / "fixtures" / "success" / "receipt.json")
        with self.assertRaises(AdoptionError):
            require_score_credential(receipt)
        with tempfile.TemporaryDirectory(prefix="rsh-p2-trust-") as tmp:
            trust = Trust(Path(tmp) / "trust")
            with self.assertRaises(TrialError):
                score_sealed("t1", b"ANSWER: 1\n", receipt, trust)
        self.assertFalse(rsh_session_policy_ok(receipt))


if __name__ == "__main__":
    unittest.main()
