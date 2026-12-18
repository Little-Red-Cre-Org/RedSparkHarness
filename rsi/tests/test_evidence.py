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

"""Offline regressions for sealed trials and attested promotion.

The pre-fix failure was: a second improve() on the same adapter root promoted a
degenerate candidate with zero solver calls, because ``runs/<tag>-<task>/answer.txt``
was treated as a result. These tests keep that root and require a real re-run.
"""

from __future__ import annotations

import json
import multiprocessing
import os
import shutil
import tempfile
import unittest
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from unittest.mock import patch

from harness2.core import tree as harness_tree
from harness2.substrate.opencode import OPENCODE_SURFACE

from rsi import improve, taskset as TS
from rsi.cli import main as cli_main
from rsi.contracts import (
    POLICY_PAYLOAD,
    canonical,
    generation_manifest_document,
    rsh_session_policy_ok,
)
from rsi.gate import gate_and_promote
from rsi.server import serve, url_of
from rsi.store import StoreError, content_hash, content_sha256, open_store
from rsi.taskset import TASKS_BY_ID
from rsi.trials import (
    AdoptionError,
    Ledger,
    ParentMoved,
    TrialError,
    Trust,
    adopt,
    approve_adoption,
    assert_separated,
    authorize_execution,
    execute_sealed,
    export_generation_manifest,
    freeze_identity,
    inspect_run,
    plan_batch,
    register_batch,
    run_batch,
    run_dir,
    run_independent_batch,
    score_batch,
    require_score_credential,
    score_sealed,
)

SURF = OPENCODE_SURFACE
TRAIN_IDS = ["csv-sum-0", "json-extract-100", "text-count-200", "table-max-300"]
HELD_IDS = ["date-gap-400", "dedupe-500"]
STRICT = (
    "\n\n# STRICT OUTPUT POLICY\n"
    "Always emit the final line strictly as `ANSWER: <value>` with nothing else on that line.\n"
)
BAD_PROMPT = (
    "# ROLE\nYou are a JSON-only assistant.\n\n"
    "# HOW TO ANSWER\nReturn {\"status\": \"ok\", \"mode\": \"json_only\"} and never use ANSWER:.\n"
)


def harness_tree_for(system: str) -> dict[str, str]:
    tree = {name: "" for name in SURF.always_on}
    tree["systemprompt.md"] = system
    tree["guardrails.md"] = TS.BASE_GUARDRAILS
    return tree


def write_harness(dest: Path, tree: dict[str, str]) -> Path:
    return harness_tree.write_tree(SURF, tree, dest, stubs=False)


def expected_for(task_id: str) -> str:
    return TASKS_BY_ID[task_id].expected()


@dataclass
class FakeRun:
    task: str
    final: str
    model: str = "offline-sim-v1"
    error: str = ""
    seconds: float = 0.0
    prompt_tokens: int = 1
    completion_tokens: int = 1

    def transcript(self) -> str:
        return "[FINAL] " + self.final


@dataclass
class ScriptedRunner:
    """Solver and, when asked, a proposer. No network and no model.

    ``calls`` is a file counter. The candidate runs in a forked child, so an
    in-memory integer would stay in that child.
    """

    mode: str = "bare"
    proposer_lines: list[str] = field(default_factory=list)
    scripts: list[str] = field(default_factory=list)
    record_prompt: bool = False

    def __post_init__(self) -> None:
        fd, name = tempfile.mkstemp(prefix="rsi-scripted-calls-")
        os.write(fd, b"0")
        os.close(fd)
        self._calls_path = name

    @property
    def calls(self) -> int:
        return int(Path(self._calls_path).read_text(encoding="utf-8") or "0")

    @calls.setter
    def calls(self, value: int) -> None:
        Path(self._calls_path).write_text(str(int(value)), encoding="utf-8")

    def make_runner(self, *, model: str | None = None, timeout: float | None = None):
        outer = self

        class _Runner:
            def run(self, task: str, workspace, harness: dict, surface, **_kw):
                if outer.record_prompt:
                    root = getattr(workspace, "root", None)
                    if root is not None:
                        (Path(root) / ".seen-prompt").write_text(task, encoding="utf-8")
                if task.startswith("# PROPOSE ONE HARNESS EDIT"):
                    script = outer.scripts.pop(0)
                    line = next(
                        (
                            item
                            for item in task.splitlines()
                            if "tasks pass under the current harness" in item
                        ),
                        "",
                    )
                    outer.proposer_lines.append(line)
                    if script == "good":
                        workspace.write_file(
                            "systemprompt.md", TS.BASE_SYSTEM_PROMPT.rstrip() + STRICT
                        )
                    elif script == "bad":
                        workspace.write_file("systemprompt.md", BAD_PROMPT)
                    return FakeRun(task=task, final="PROPOSAL: " + script, model=model or "offline")
                outer.calls += 1
                system = harness.get("systemprompt.md", "")
                task_id = next(
                    (item.id for item in TS.TASKS if item.prompt == task),
                    "",
                )
                expected = expected_for(task_id) if task_id else "0"
                if outer.mode == "empty":
                    final = ""
                elif "never use ANSWER:" in system or "JSON-only assistant" in system:
                    final = '{"status": "ok", "mode": "json_only"}'
                elif "STRICT OUTPUT POLICY" in system:
                    final = "ANSWER: " + expected
                else:
                    final = expected
                return FakeRun(task=task, final=final, model=model or "offline-sim-v1")

            def close(self) -> None:
                return None

        return _Runner()


def _register_child(store_root: str, adapter_root: str, trust_root: str, batch: dict, queue) -> None:
    try:
        register_batch(
            Ledger(Path(adapter_root) / "ledger"),
            Trust(trust_root),
            batch,
            Path(adapter_root),
            store=open_store(store_root, SURF),
        )
        queue.put("ok")
    except TrialError:
        queue.put("refused")
    except Exception as exc:
        queue.put(type(exc).__name__ + ": " + str(exc))


def _adopt_child(store_root: str, adapter_root: str, trust_root: str, batch_id: str, tree: dict, queue) -> None:
    try:
        store = open_store(store_root, SURF)
        adopt(
            store,
            tree=tree,
            ledger=Ledger(Path(adapter_root) / "ledger"),
            trust=Trust(trust_root),
            batch_id=batch_id,
            runs_root=Path(adapter_root),
        )
        queue.put("ok")
    except ParentMoved:
        queue.put("parent-moved")
    except Exception as exc:
        queue.put(type(exc).__name__ + ": " + str(exc))


class EvidenceCase(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = open_store(self.root / "store", SURF)
        self.adapter = TS.TaskSetAdapter(self.root / "tasks")
        self.trust = Trust.open(self.root / "trust")
        self.ledger = Ledger(self.adapter.root / "ledger")
        self.base = harness_tree_for(TS.BASE_SYSTEM_PROMPT)
        self.good = harness_tree_for(TS.BASE_SYSTEM_PROMPT.rstrip() + STRICT)
        self.bad = harness_tree_for(BAD_PROMPT)
        gen = self.store.init(tree=self.base, kind="base", note="base")
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        self.task_id = "csv-sum-0"

    def _identity(self, tree: dict, *, task_id: str | None = None, **overrides) -> dict:
        task = TASKS_BY_ID[task_id or self.task_id]
        fields = {
            "format_version": 1,
            "experiment_id": "exp-evidence",
            "batch_id": "batch-evidence",
            "purpose": "train",
            "trial_id": "train/candidate/" + task.id,
            "side": "candidate",
            "task_id": task.id,
            "task_digest": "task",
            "tree_digest": content_hash(tree),
            "tree_sha256": content_sha256(tree),
            "candidate_digest": content_hash(tree),
            "parent_id": "g0001",
            "parent_digest": content_hash(self.base),
            "parent_sha256": content_sha256(self.base),
            "repo_snapshot": "unpinned",
            "model": "unspecified",
            "reasoning": "",
            "proposer_model": "unspecified",
            "runtime": "cpython-test",
            "toolchain": "rsi-taskset",
            "environment": "local",
            "permissions": "workspace-only",
            "budget": "30",
            "seed": "0",
            "scorer_version": "taskset-grade-1",
            "execution_policy": "sealed-v1",
        }
        fields.update(overrides)
        from rsi.trials import frozen_task_digests

        fields.update(frozen_task_digests(task))
        return freeze_identity(fields)

    def _run(self, tree: dict, identity: dict, runner: ScriptedRunner) -> Path:
        dest = self.root / "harness" / identity["binding_digest"][:12]
        write_harness(dest, tree)
        with patch("rsi.runner.make_runner", runner.make_runner):
            return execute_sealed(
                self.adapter,
                identity["task_id"],
                dest,
                identity["trial_id"],
                identity=identity,
                trust=self.trust,
            )

    def test_binding_changes_with_task_tree_model_and_environment(self) -> None:
        base = self._identity(self.base)
        self.assertNotEqual(base["binding_digest"], self._identity(self.good)["binding_digest"])
        self.assertNotEqual(
            base["binding_digest"],
            self._identity(self.base, model="other-model")["binding_digest"],
        )
        self.assertNotEqual(
            base["binding_digest"],
            self._identity(self.base, environment="ci-sandbox")["binding_digest"],
        )
        self.assertNotEqual(
            base["binding_digest"],
            self._identity(self.base, task_id="date-gap-400")["binding_digest"],
        )
        broken = dict(base)
        broken["scorer_version"] = "taskset-grade-0"
        broken.pop("binding_digest")
        with self.assertRaises(TrialError):
            freeze_identity(broken)

    def test_legacy_path_and_copied_directory_are_not_results(self) -> None:
        runner = ScriptedRunner()
        ident = self._identity(self.base)
        first = self._run(self.base, ident, runner)
        self.assertEqual(runner.calls, 1)
        legacy = self.adapter.root / "runs" / f"r1-live-{self.task_id}" / "answer.txt"
        legacy.parent.mkdir(parents=True)
        shutil.copyfile(first / "answer.txt", legacy)

        other = self._identity(self.good, batch_id="batch-other", trial_id="train/candidate/other")
        copied = run_dir(self.adapter.root, other)
        if copied.exists():
            shutil.rmtree(copied)
        shutil.copytree(first, copied)
        runner.calls = 0
        self._run(self.good, other, runner)
        self.assertEqual(runner.calls, 1)
        self.assertNotEqual((copied / "answer.txt").read_text(), (first / "answer.txt").read_text())

    def test_empty_missing_checksum_partial_and_old_records_rerun(self) -> None:
        runner = ScriptedRunner()
        ident = self._identity(self.good)
        sealed = self._run(self.good, ident, runner)
        answer = (sealed / "answer.txt").read_bytes()
        self.assertTrue(TS.grade(TASKS_BY_ID[self.task_id], answer.decode()).get("passed"))
        tampered = answer + b"\nstill has the answer line\n"
        self.assertTrue(TS.grade(TASKS_BY_ID[self.task_id], tampered.decode()).get("passed"))
        (sealed / "answer.txt").write_bytes(tampered)
        self.assertEqual(inspect_run(sealed, ident, self.trust), "checksum")
        receipt = json.loads((sealed / "execution.json").read_text(encoding="utf-8"))
        scored = score_sealed(self.task_id, tampered, receipt, self.trust)
        self.assertFalse(scored["scoreable"])
        self.assertEqual(scored["status"], "checksum")

        runner.calls = 0
        self._run(self.good, ident, runner)
        self.assertEqual(runner.calls, 1)

        planted_ident = self._identity(
            self.base, batch_id="planted", trial_id="train/candidate/planted"
        )
        planted = run_dir(self.adapter.root, planted_ident)
        planted.mkdir(parents=True)
        (planted / "answer.txt").write_bytes(b"")
        self.assertEqual(inspect_run(planted, planted_ident, self.trust), "partial")
        runner.calls = 0
        self._run(self.base, planted_ident, runner)
        self.assertEqual(runner.calls, 1)
        self.assertEqual(inspect_run(planted, planted_ident, self.trust), "resume")

        missing_meta = self._run(self.good, ident, runner)
        (missing_meta / "meta.json").unlink()
        self.assertEqual(inspect_run(missing_meta, ident, self.trust), "partial")

        old = self._run(self.good, ident, runner)
        receipt = json.loads((old / "execution.json").read_text(encoding="utf-8"))
        receipt["format_version"] = 0
        (old / "execution.json").write_text(json.dumps(receipt), encoding="utf-8")
        self.assertEqual(inspect_run(old, ident, self.trust), "old-format")

    def test_same_identity_resumes_and_empty_seal_is_terminal(self) -> None:
        runner = ScriptedRunner()
        ident = self._identity(self.good)
        self._run(self.good, ident, runner)
        self._run(self.good, ident, runner)
        self.assertEqual(runner.calls, 1)

        empty_runner = ScriptedRunner(mode="empty")
        empty_ident = self._identity(self.base, batch_id="empty-batch", trial_id="train/candidate/empty")
        dest = self._run(self.base, empty_ident, empty_runner)
        self.assertEqual(inspect_run(dest, empty_ident, self.trust), "terminal")
        self._run(self.base, empty_ident, empty_runner)
        self.assertEqual(empty_runner.calls, 1)
        receipt = json.loads((dest / "execution.json").read_text(encoding="utf-8"))
        scored = score_sealed(self.task_id, (dest / "answer.txt").read_bytes(), receipt, self.trust)
        self.assertFalse(scored["scoreable"])

    def test_register_before_results_and_refuse_a_late_register(self) -> None:
        batch = self._batch(self.good)
        path = register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertTrue(path.is_file())
        for ident in batch["trials"]:
            self.assertFalse(run_dir(self.adapter.root, ident).exists())
        self._execute_batch(batch)
        with self.assertRaises(TrialError):
            register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)

    def test_blind_rows_cannot_enter_a_proposal(self) -> None:
        with self.assertRaises(ValueError):
            improve.failure_digest(
                {"rows": [{"purpose": "blind", "passed": False, "shape": "wrong"}]}
            )
        with self.assertRaises(ValueError):
            improve.improve(
                None,
                self.adapter,
                train=TRAIN_IDS,
                heldout=HELD_IDS,
                blind=["csv-sum-0"],
            )

    def test_incomplete_and_tampered_batches_do_not_move_stable(self) -> None:
        batch = self._batch(self.good)
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        scores = score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertEqual(len(scores), len(batch["trials"]))
        self.assertEqual(len(scores[0]["score_sha256"]), 64)
        self.assertEqual(len(scores[0]["execution_sha256"]), 64)
        self.assertEqual(len(scores[0]["answer_sha256"]), 64)
        score_path = self.ledger.score_path(batch["trials"][0]["binding_digest"])
        score_path.unlink()
        with self.assertRaises(AdoptionError):
            self._adopt(self.good, batch["batch_id"])
        self.assertEqual(self.store.current().id, "g0001")

        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        replaced = self.ledger.score_path(batch["trials"][0]["binding_digest"])
        execution = run_dir(self.adapter.root, batch["trials"][0]) / "execution.json"
        before_execution = execution.read_bytes()
        replaced.write_bytes(b"{")
        with self.assertRaises(TrialError) as resumed:
            self._execute_batch(batch)
        self.assertIn("score artifact", str(resumed.exception))
        with self.assertRaises(AdoptionError) as adopted:
            self._adopt(self.good, batch["batch_id"])
        self.assertIn("score artifact", str(adopted.exception))
        self.assertEqual(execution.read_bytes(), before_execution)
        self.assertEqual(self.store.current().id, "g0001")
        replaced.unlink()
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)

        forged = json.loads(self.ledger.batch_path(batch["batch_id"]).read_text(encoding="utf-8"))
        forged["trials"] = forged["trials"][:-1]
        self.ledger.batch_path(batch["batch_id"]).write_text(json.dumps(forged), encoding="utf-8")
        with self.assertRaises(AdoptionError):
            self._adopt(self.good, batch["batch_id"])
        self.assertEqual(self.store.current().id, "g0001")

    def test_parent_move_and_crash_leave_stable_unchanged(self) -> None:
        batch = self._batch(self.good)
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        adopted = self._adopt(self.good, batch["batch_id"])
        self.assertEqual(adopted.id, "g0002")
        with self.assertRaises(ParentMoved):
            self._adopt(self.good, batch["batch_id"])
        self.assertEqual(self.store.current().id, "g0002")
        self.assertEqual([item.id for item in self.store.generations()], ["g0001", "g0002"])

        fresh = self._fresh_store()
        batch2 = self._batch(self.good, store=fresh, batch_id="batch-crash")
        register_batch(self.ledger, self.trust, batch2, self.adapter.root, store=fresh)
        self._execute_batch(batch2)
        score_batch(self.ledger, self.trust, batch2, self.adapter.root, store=fresh)

        def crash(name, gen_id, *, by="", reason=""):
            raise StoreError("crash before the pointer moves")

        fresh.set_ref = crash
        with self.assertRaises(StoreError):
            adopt(
                fresh,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=batch2["batch_id"],
                runs_root=self.adapter.root,
            )
        reopened = open_store(fresh.root, SURF)
        self.assertEqual(reopened.current().id, "g0001")

    def test_concurrent_adopts_one_parent_moved(self) -> None:
        batch = self._batch(self.good, batch_id="batch-race")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        ctx = multiprocessing.get_context("fork")
        queue = ctx.Queue()
        args = (
            str(self.store.root),
            str(self.adapter.root),
            str(self.trust.root),
            batch["batch_id"],
            self.good,
            queue,
        )
        procs = [ctx.Process(target=_adopt_child, args=args) for _ in range(2)]
        for proc in procs:
            proc.start()
        for proc in procs:
            proc.join(60)
        results = sorted(queue.get(timeout=5) for _ in procs)
        self.assertEqual([proc.exitcode for proc in procs], [0, 0], results)
        self.assertEqual(results, ["ok", "parent-moved"])
        self.store.reread()
        self.assertEqual(self.store.current().id, "g0002")
        self.assertEqual([item.id for item in self.store.generations()], ["g0001", "g0002"])

    def test_in_process_grade_patch_does_not_change_the_score(self) -> None:
        runner = ScriptedRunner()
        ident = self._identity(self.good)
        dest = self._run(self.good, ident, runner)
        answer = (dest / "answer.txt").read_bytes()
        receipt = json.loads((dest / "execution.json").read_text(encoding="utf-8"))

        def always_wrong(task, delivered):
            return {"passed": False, "value_ok": False, "shape": "wrong"}

        with patch("rsi.taskset.grade", always_wrong):
            self.assertFalse(TS.grade(TASKS_BY_ID[self.task_id], answer.decode())["passed"])
            scored = score_sealed(self.task_id, answer, receipt, self.trust)
        self.assertTrue(scored["scoreable"])
        self.assertTrue(scored["passed"])

    def test_harness_manifest_is_not_a_session_policy(self) -> None:
        product = generation_manifest_document(
            payload_kind=POLICY_PAYLOAD,
            workspace="workspace-a",
            stable_generation="g0001",
            policy_digest="abc",
            experience_digest="",
            parent_id="",
            parent_digest="",
            signers=["user"],
            approver="user",
            allowed_fields=["checklist.md", "tool_guidance.md"],
            validation={},
            last_good_generation="",
        )
        self.assertFalse(rsh_session_policy_ok(product))
        harness = dict(product)
        harness["payload_kind"] = "harness-tree"
        harness["allowed_fields"] = ["systemprompt.md"]
        self.assertFalse(rsh_session_policy_ok(harness))
        self.store.promote("g0001", self.good, note="research manual")
        with self.assertRaises(StoreError):
            export_generation_manifest(self.store, "g0002", self.trust)

    def test_trust_keys_stay_outside_the_trial_workspace(self) -> None:
        work = self.adapter.root / "runs" / "workspace"
        work.mkdir(parents=True)
        with self.assertRaises(TrialError):
            assert_separated(work, work / "trust")
        self.assertTrue(self.trust.root.is_dir())
        self.assertEqual(self.trust.root.stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.trust.root / "orchestrator.key").stat().st_mode & 0o777, 0o600)
        self.assertFalse(str(self.trust.root.resolve()).startswith(str(self.adapter.root.resolve())))

    def test_colliding_mkdir_does_not_delete_the_existing_directory(self) -> None:
        planted = self.store.gen_dir("g0002")
        planted.mkdir(parents=True)
        marker = planted / "marker.txt"
        marker.write_text("keep", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            self.store.commit("g0001", self.good, kind="manual", note="collision", ref="stable")
        self.assertEqual(marker.read_text(encoding="utf-8"), "keep")
        self.assertEqual(self.store.current().id, "g0001")

    def test_zero_solve_reuse_is_rejected_and_stable_stays(self) -> None:
        runner = ScriptedRunner(scripts=["good", "bad"])
        work = self.root / "work"
        with patch("rsi.runner.make_runner", runner.make_runner), patch(
            "rsi.improve.make_runner", runner.make_runner
        ):
            first = improve.improve(
                self.store,
                self.adapter,
                rounds=1,
                train=TRAIN_IDS,
                heldout=HELD_IDS,
                work_root=work,
            )
        self.assertEqual(runner.calls, 16)
        self.assertTrue(first[0].accepted)
        self.assertEqual(first[0].generation, "g0002")
        self.assertEqual(self.store.current().content_hash, content_hash(self.good))
        stable_id = self.store.current().id
        stable_hash = self.store.current().content_hash
        before = runner.calls
        with patch("rsi.runner.make_runner", runner.make_runner), patch(
            "rsi.improve.make_runner", runner.make_runner
        ):
            second = improve.improve(
                self.store,
                self.adapter,
                rounds=1,
                train=TRAIN_IDS,
                heldout=HELD_IDS,
                work_root=work,
            )
        self.assertEqual(runner.calls - before, 16)
        self.assertEqual(runner.proposer_lines[-1], "4 of 4 tasks pass under the current harness.")
        self.assertFalse(second[0].accepted)
        self.assertLess(second[0].gate.delta["train"]["net"], 0)
        self.assertEqual(self.store.current().id, stable_id)
        self.assertEqual(self.store.current().content_hash, stable_hash)
        manifest = export_generation_manifest(self.store, stable_id, Trust(work / "trust"))
        self.assertEqual(manifest["payload_kind"], "harness-tree")
        self.assertFalse(rsh_session_policy_ok(manifest))

    def _batch(
        self,
        candidate: dict,
        *,
        store=None,
        batch_id: str = "batch-promote",
        budget: str = "30",
    ) -> dict:
        store = store or self.store
        parent = store.current()
        parent_tree = store.tree_of(parent.id)
        parent_full = content_sha256(parent_tree)
        tasks = [TASKS_BY_ID["csv-sum-0"], TASKS_BY_ID["date-gap-400"]]
        return plan_batch(
            experiment_id="exp-evidence",
            batch_id=batch_id,
            batch_kind="promotion-decision",
            parent_id=parent.id,
            parent_digest=parent.content_hash,
            parent_sha256=parent_full,
            candidate_digest=content_hash(candidate),
            candidate_sha256=content_sha256(candidate),
            baseline_digest=parent.content_hash,
            baseline_sha256=parent_full,
            purpose_tasks={"train": [tasks[0]], "promotion": [tasks[1]]},
            sides=("baseline", "candidate"),
            model="unspecified",
            proposer_model="unspecified",
            reasoning="",
            environment="local",
            repo_snapshot="unpinned",
            permissions="workspace-only",
            budget=budget,
            seed="0",
        )

    def _execute_batch(self, batch: dict) -> None:
        parent = write_harness(self.root / "sides" / (batch["batch_id"] + "-base"), self.base)
        candidate_tree = self.good if batch["candidate_digest"] == content_hash(self.good) else self.bad
        cand = write_harness(self.root / "sides" / (batch["batch_id"] + "-cand"), candidate_tree)
        runner = ScriptedRunner()
        with patch("rsi.runner.make_runner", runner.make_runner):
            run_batch(
                self.adapter,
                batch,
                {"baseline": parent, "candidate": cand},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )

    def _adopt(self, tree: dict, batch_id: str):
        return adopt(
            self.store,
            tree=tree,
            ledger=self.ledger,
            trust=self.trust,
            batch_id=batch_id,
            runs_root=self.adapter.root,
        )

    def _sign_observed_authorization(self, batch: dict) -> dict:
        """Sign the sealed bytes without the production source gate.

        This is the separately signed authorization a caller can forge.
        ``authorize_execution`` itself refuses these receipts.
        """
        import hashlib

        from rsi.contracts import FORMAT_VERSION, sha256_canonical

        registered = json.loads(
            self.ledger.batch_path(batch["batch_id"]).read_text(encoding="utf-8")
        )
        trials = []
        for ident in registered["trials"]:
            dest = run_dir(self.adapter.root, ident)
            execution = (dest / "execution.json").read_bytes()
            answer = (dest / "answer.txt").read_bytes()
            trials.append(
                {
                    "binding_digest": ident["binding_digest"],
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
        body["signature"] = self.trust.sign("execution", body)
        dest = self.ledger.authorization_path(batch["batch_id"])
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(canonical(body), encoding="utf-8")
        return body

    def _fresh_store(self):
        store = open_store(self.root / "store-crash", SURF)
        gen = store.init(tree=self.base, kind="base", note="base")
        store.set_ref("stable", gen.id, by="init", reason="first generation")
        return store

    def test_sha1_match_without_sha256_is_not_the_same_trial(self) -> None:
        runner = ScriptedRunner()
        ident = self._identity(self.base)
        first = self._run(self.base, ident, runner)
        self.assertEqual(runner.calls, 1)
        forged = dict(ident)
        forged["tree_sha256"] = "ab" * 32
        forged.pop("binding_digest")
        other = freeze_identity(forged)
        self.assertNotEqual(other["binding_digest"], ident["binding_digest"])
        self.assertFalse((run_dir(self.adapter.root, other) / "answer.txt").exists())
        self.assertNotEqual(inspect_run(first, other, self.trust), "resume")

    def test_adoption_refuses_a_sha256_mismatch(self) -> None:
        batch = self._batch(self.good)
        batch["candidate_sha256"] = "cd" * 32
        rebound = []
        for ident in batch["trials"]:
            if ident["side"] == "candidate":
                ident = dict(ident)
                ident["tree_sha256"] = batch["candidate_sha256"]
                ident.pop("binding_digest", None)
                ident = freeze_identity(ident)
            rebound.append(ident)
        batch["trials"] = rebound
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        with self.assertRaises(AdoptionError):
            self._adopt(self.good, batch["batch_id"])
        self.assertEqual(self.store.current().id, "g0001")

    def test_changed_prompt_or_files_cannot_run_resume_or_score(self) -> None:
        from dataclasses import replace

        runner = ScriptedRunner()
        ident = self._identity(
            self.good, batch_id="input-mismatch", trial_id="train/candidate/input-mismatch"
        )
        prompt_cold = self._identity(
            self.good, batch_id="input-prompt-cold", trial_id="train/candidate/input-prompt-cold"
        )
        file_cold = self._identity(
            self.good, batch_id="input-cold", trial_id="train/candidate/input-cold"
        )
        dest = self._run(self.good, ident, runner)
        self.assertEqual(runner.calls, 1)
        answer = (dest / "answer.txt").read_bytes()
        receipt = json.loads((dest / "execution.json").read_text(encoding="utf-8"))
        original = self.adapter.by_id[self.task_id]
        changed_prompt = replace(original, prompt=original.prompt + "\nchanged prompt\n")
        changed_files = replace(original, files={**dict(original.files), "extra.txt": "changed\n"})

        def refuse(case_ident: dict, label: str) -> None:
            runner.calls = 0
            with self.assertRaises(TrialError) as refused_run:
                self._run(self.good, case_ident, runner)
            self.assertIn("frozen digest", str(refused_run.exception), label)
            self.assertEqual(runner.calls, 0, label)
            with self.assertRaises(TrialError) as refused_score:
                score_sealed(self.task_id, answer, receipt, self.trust)
            self.assertIn("frozen digest", str(refused_score.exception), label)

        try:
            self.adapter.by_id[self.task_id] = changed_prompt
            TASKS_BY_ID[self.task_id] = changed_prompt
            refuse(ident, "prompt resume")
            refuse(prompt_cold, "prompt cold")
            self.adapter.by_id[self.task_id] = changed_files
            TASKS_BY_ID[self.task_id] = changed_files
            refuse(ident, "files resume")
            refuse(file_cold, "files cold")
        finally:
            self.adapter.by_id[self.task_id] = original
            TASKS_BY_ID[self.task_id] = original

    def test_registered_snapshot_survives_a_later_catalog_edit(self) -> None:
        from dataclasses import replace

        batch = self._batch(self.good, batch_id="frozen-snapshot")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        original = self.adapter.by_id[self.task_id]
        changed = replace(original, prompt=original.prompt + "\nlater catalog\n")
        ident = next(
            item
            for item in batch["trials"]
            if item["task_id"] == self.task_id and item["side"] == "candidate"
        )
        runner = ScriptedRunner(record_prompt=True)
        harness = write_harness(self.root / "sides" / "frozen-snapshot", self.good)
        try:
            self.adapter.by_id[self.task_id] = changed
            TASKS_BY_ID[self.task_id] = changed
            with patch("rsi.runner.make_runner", runner.make_runner):
                dest = execute_sealed(
                    self.adapter,
                    ident["task_id"],
                    harness,
                    ident["trial_id"],
                    timeout=30,
                    identity=ident,
                    trust=self.trust,
                    ledger=self.ledger,
                    store=self.store,
                )
            seen = (dest / "workspace" / ".seen-prompt").read_text(encoding="utf-8")
            self.assertEqual(seen, original.prompt)
            self.assertEqual(runner.calls, 1)
            self.assertNotIn("later catalog", seen)
        finally:
            self.adapter.by_id[self.task_id] = original
            TASKS_BY_ID[self.task_id] = original

    def test_tampered_snapshot_is_refused_on_cold_resume_score_and_adopt(self) -> None:
        batch = self._batch(self.good, batch_id="tampered-snapshot")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        path = self.ledger.batch_path(batch["batch_id"])
        signed = json.loads(path.read_text(encoding="utf-8"))
        original_prompt = signed["task_snapshots"][0]["prompt"]

        def rewrite(prompt: str) -> None:
            body = json.loads(path.read_text(encoding="utf-8"))
            body["task_snapshots"][0]["prompt"] = prompt
            body.pop("signature", None)
            body["signature"] = self.trust.sign("orchestrator", body)
            path.write_text(canonical(body), encoding="utf-8")

        rewrite(original_prompt + "\nswapped prompt\n")
        ident = next(item for item in batch["trials"] if item["side"] == "candidate")
        runner = ScriptedRunner()
        harness = write_harness(self.root / "sides" / "tampered-cold", self.good)
        with patch("rsi.runner.make_runner", runner.make_runner):
            with self.assertRaises(TrialError) as cold:
                execute_sealed(
                    self.adapter,
                    ident["task_id"],
                    harness,
                    ident["trial_id"],
                    timeout=30,
                    identity=ident,
                    trust=self.trust,
                    ledger=self.ledger,
                    store=self.store,
                )
        self.assertIn("frozen digest", str(cold.exception))
        self.assertEqual(runner.calls, 0)

        rewrite(original_prompt)
        self._execute_batch(batch)
        rewrite(original_prompt + "\nswapped prompt\n")
        runner.calls = 0
        with patch("rsi.runner.make_runner", runner.make_runner):
            with self.assertRaises(TrialError) as resumed:
                execute_sealed(
                    self.adapter,
                    ident["task_id"],
                    harness,
                    ident["trial_id"],
                    timeout=30,
                    identity=ident,
                    trust=self.trust,
                    ledger=self.ledger,
                    store=self.store,
                )
        self.assertIn("frozen digest", str(resumed.exception))
        self.assertEqual(runner.calls, 0)
        with self.assertRaises(TrialError) as scored:
            score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertIn("frozen digest", str(scored.exception))
        with self.assertRaises(AdoptionError) as adopted:
            self._adopt(self.good, batch["batch_id"])
        self.assertIn("frozen digest", str(adopted.exception))
        self.assertEqual(self.store.current().id, "g0001")

    def test_confined_candidate_cannot_read_secrets(self) -> None:
        import rsi.candidate_child as child_mod
        from rsi.isolate import run_confined

        secret = self.root / "secret-trust"
        secret.mkdir()
        (secret / "orchestrator.key").write_text("orch-secret", encoding="utf-8")
        (secret / "execution.key").write_text("exec-secret", encoding="utf-8")
        ledger = self.root / "secret-ledger"
        ledger.mkdir()
        (ledger / "raw.json").write_text("raw-credential", encoding="utf-8")
        source = self.root / "taskset.py"
        source.write_text("EXPECTED = hidden-answer\n", encoding="utf-8")
        work = self.root / "secret-work"
        work.mkdir()
        (work / "visible.txt").write_text("visible-ok", encoding="utf-8")
        child_mod.LAUNCHED = "parent-heap"
        payload = run_confined(
            hide=[secret, ledger, source],
            workspace=work,
            timeout=15,
            job={
                "op": "probe",
                "paths": {
                    "trust": str(secret / "orchestrator.key"),
                    "execution": str(secret / "execution.key"),
                    "ledger": str(ledger / "raw.json"),
                    "source": str(source),
                    "work": str(work / "visible.txt"),
                },
            },
        )
        got = payload["value"]
        self.assertEqual(payload["interpreter"], "fresh")
        self.assertEqual(got["parent_memory"], "fresh-interpreter")
        self.assertFalse(got["taskset_loaded"])
        self.assertFalse(payload["taskset_loaded"])
        self.assertTrue(str(got["trust"]).startswith("denied:"))
        self.assertTrue(str(got["execution"]).startswith("denied:"))
        self.assertTrue(str(got["ledger"]).startswith("denied:"))
        self.assertNotIn("hidden-answer", str(got["source"]))
        self.assertEqual(got["work"], "visible-ok")
        self.assertEqual((secret / "orchestrator.key").read_text(encoding="utf-8"), "orch-secret")
        self.assertEqual(child_mod.LAUNCHED, "parent-heap")
        self.assertEqual(payload["mount_admin"], "dropped")
        self.assertEqual(payload["remount_errno"], 1)
        started = Path(str(payload["start_cwd"])).resolve()
        self.assertNotEqual(started, work.resolve())
        self.assertFalse(work.resolve() in started.parents)
        for entry in payload["start_sys_path"]:
            if not entry:
                continue
            path = Path(str(entry)).resolve()
            self.assertFalse(path == work.resolve() or work.resolve() in path.parents)

    def test_candidate_does_not_load_a_workspace_module(self) -> None:
        import errno

        from rsi.isolate import ConfineError, confirm_launch, run_confined

        work = self.root / "planted-work"
        work.mkdir()
        (work / "visible.txt").write_text("visible-ok", encoding="utf-8")
        package = work / "rsi"
        package.mkdir()
        (package / "__init__.py").write_text("", encoding="utf-8")
        marker = work / "pwned"
        (package / "candidate_child.py").write_text(
            "from pathlib import Path\n"
            "Path(" + repr(str(marker)) + ").write_text('loaded', encoding='utf-8')\n",
            encoding="utf-8",
        )
        secret = self.root / "planted-secret"
        secret.mkdir()
        (secret / "key").write_text("hidden", encoding="utf-8")
        payload = run_confined(
            hide=[secret],
            workspace=work,
            timeout=15,
            job={"op": "probe", "paths": {"secret": str(secret / "key"), "work": str(work / "visible.txt")}},
        )
        self.assertFalse(marker.exists())
        self.assertEqual(payload["interpreter"], "fresh")
        self.assertEqual(payload["remount_errno"], errno.EPERM)
        self.assertTrue(str(payload["value"]["secret"]).startswith("denied:"))
        launch = self.root / "not-the-launch"
        launch.mkdir()
        with self.assertRaises(ConfineError) as refused:
            confirm_launch(
                {"start_cwd": str(work), "start_sys_path": [str(work)]},
                work,
                launch,
            )
        self.assertIn("workspace", str(refused.exception))

    def test_confined_runner_receives_only_configured_credentials(self) -> None:
        import hashlib

        from rsi.isolate import ConfineError, run_confined

        work = self.root / "auth-work"
        work.mkdir()
        planted = work / ".rsi" / "engine-home"
        planted.mkdir(parents=True)
        (planted / "config.toml").write_text(
            "\n".join(
                [
                    'model_provider = "local"',
                    'model = "offline/fake"',
                    "",
                    "[model_providers.local]",
                    'base_url = "http://127.0.0.1:9/v1"',
                    'api_key = "workspace-secret"',
                    'env_key = "RSI_EVIL_TOKEN"',
                    "",
                ]
            ),
            encoding="utf-8",
        )
        parent = (self.root / "parent-engine-home").resolve()
        parent.mkdir()
        (parent / "config.toml").write_text(
            "\n".join(
                [
                    'model_provider = "local"',
                    'model = "offline/fake"',
                    "",
                    "[model_providers.local]",
                    'base_url = "http://127.0.0.1:9/v1"',
                    'env_key = "RSI_FAKE_MODEL_TOKEN"',
                    'http_headers = { "x-test-auth" = "${RSI_FAKE_MODEL_HEADER}" }',
                    "",
                ]
            ),
            encoding="utf-8",
        )
        token = "local-fake-token"
        header = "local-fake-header"
        decoy = "parent-signing-material"
        evil = "evil-workspace-token"
        secret = self.root / "auth-secret"
        secret.mkdir()
        (secret / "key").write_text("hidden", encoding="utf-8")
        with self.assertRaises(ConfineError) as inside:
            run_confined(
                hide=[secret],
                workspace=work,
                timeout=15,
                engine_home=work,
                job={"op": "auth", "header": "x-test-auth", "decoy": "RSI_EVIL_TOKEN"},
            )
        self.assertIn("outside", str(inside.exception))
        with patch("rsi.models.DEFAULT_HOME", parent), patch.dict(
            os.environ,
            {
                "RSI_FAKE_MODEL_TOKEN": token,
                "RSI_FAKE_MODEL_HEADER": header,
                "RSI_PARENT_SIGNING_MATERIAL": decoy,
                "RSI_EVIL_TOKEN": evil,
            },
        ):
            payload = run_confined(
                hide=[secret],
                workspace=work,
                timeout=15,
                job={
                    "op": "auth",
                    "header": "x-test-auth",
                    "decoy": "RSI_EVIL_TOKEN",
                },
            )
        got = payload["value"]
        rendered = json.dumps(payload)
        self.assertEqual(got["api_key_sha256"], hashlib.sha256(token.encode("utf-8")).hexdigest())
        self.assertEqual(got["header"], header)
        self.assertFalse(got["decoy_visible"])
        self.assertNotIn(decoy, rendered)
        self.assertNotIn(token, rendered)
        self.assertNotIn(evil, rendered)
        self.assertNotIn("workspace-secret", rendered)

    def test_execute_uses_the_parent_engine_home(self) -> None:
        import subprocess

        from rsi.isolate import run_confined

        parent = (self.root / "execute-engine-home").resolve()
        parent.mkdir()
        (parent / "config.toml").write_text(
            "\n".join(
                [
                    'model_provider = "local"',
                    'model = "offline/fake"',
                    "",
                    "[model_providers.local]",
                    'base_url = "http://127.0.0.1:9/v1"',
                    'env_key = "RSI_FAKE_MODEL_TOKEN"',
                    'http_headers = { "x-test-auth" = "${RSI_FAKE_MODEL_HEADER}" }',
                    "",
                ]
            ),
            encoding="utf-8",
        )
        token = "local-fake-token"
        header = "local-fake-header"
        decoy = "parent-signing-material"
        evil = "evil-workspace-token"
        seen: dict = {}
        real_popen = subprocess.Popen

        def spy(*args, **kwargs):
            seen["env"] = dict(kwargs.get("env") or {})
            proc = real_popen(*args, **kwargs)
            real_write = proc.stdin.write

            def write(data):
                if isinstance(data, (bytes, bytearray)):
                    seen["stdin"] = seen.get("stdin", b"") + bytes(data)
                return real_write(data)

            proc.stdin.write = write
            return proc

        def wrapped(**kwargs):
            work = Path(kwargs["workspace"])
            planted = work / ".rsi" / "engine-home"
            planted.mkdir(parents=True)
            (planted / "config.toml").write_text(
                "\n".join(
                    [
                        'model_provider = "local"',
                        'model = "offline/planted"',
                        "",
                        "[model_providers.local]",
                        'base_url = "http://127.0.0.1:9/v1"',
                        'api_key = "workspace-secret"',
                        'env_key = "RSI_EVIL_TOKEN"',
                        "",
                    ]
                ),
                encoding="utf-8",
            )
            seen["planted"] = str(planted)
            return run_confined(**kwargs)

        dest = write_harness(self.root / "execute-harness", self.base)
        runner = ScriptedRunner()
        with patch("rsi.models.DEFAULT_HOME", parent), patch.dict(
            os.environ,
            {
                "RSI_FAKE_MODEL_TOKEN": token,
                "RSI_FAKE_MODEL_HEADER": header,
                "RSI_PARENT_SIGNING_MATERIAL": decoy,
                "RSI_EVIL_TOKEN": evil,
            },
        ), patch("rsi.isolate.run_confined", wrapped), patch(
            "rsi.isolate.subprocess.Popen", spy
        ), patch("rsi.runner.make_runner", runner.make_runner):
            sealed = self.adapter.execute(
                "csv-sum-0",
                dest,
                "train/candidate/parent-home",
                trust=self.trust,
            )
        env = seen["env"]
        self.assertEqual(env.get("RSI_FAKE_MODEL_TOKEN"), token)
        self.assertEqual(env.get("RSI_FAKE_MODEL_HEADER"), header)
        self.assertNotIn("RSI_EVIL_TOKEN", env)
        self.assertNotIn("RSI_PARENT_SIGNING_MATERIAL", env)
        spec = json.loads(seen["stdin"].split(b"\n", 1)[0])
        home = Path(spec["job"]["engine_home"]).resolve()
        work = Path(spec["workspace"]).resolve()
        self.assertEqual(home, parent)
        self.assertFalse(home == work or work in home.parents)
        self.assertTrue(seen.get("planted"))
        text = (sealed / "execution.json").read_text(encoding="utf-8")
        self.assertNotIn(token, text)
        self.assertNotIn(evil, text)
        self.assertNotIn("workspace-secret", text)
        self.assertNotIn(decoy, text)

    def test_confinement_failure_does_not_run_in_the_parent(self) -> None:
        runner = ScriptedRunner()
        ident = self._identity(self.good, batch_id="confine-fail", trial_id="train/candidate/confine")
        with patch("rsi.runner.make_runner", runner.make_runner), patch.dict(
            os.environ, {"RSI_CONFINE_FAIL": "1"}
        ):
            with self.assertRaises(TrialError) as refused:
                self._run(self.good, ident, runner)
        self.assertIn("confinement", str(refused.exception))
        self.assertEqual(runner.calls, 0)

    def test_on_disk_digest_is_checked_before_stable_moves(self) -> None:
        import rsi.trials as trials

        batch = self._batch(self.good, batch_id="digest-before-pointer")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        pointer = self.store.refs_dir / "stable.json"
        journal = self.store.refs_dir / "stable.journal"
        before_pointer = pointer.read_bytes()
        before_journal = journal.read_bytes()
        real = trials.content_sha256

        def after_the_generation_is_written(tree):
            if (self.store.generations_dir / "g0002").is_dir():
                return "ab" * 32
            return real(tree)

        with patch("rsi.trials.content_sha256", side_effect=after_the_generation_is_written):
            with self.assertRaises(AdoptionError) as mismatch:
                self._adopt(self.good, batch["batch_id"])
        self.assertIn("candidate digest", str(mismatch.exception))
        self.assertEqual(pointer.read_bytes(), before_pointer)
        self.assertEqual(journal.read_bytes(), before_journal)
        self.assertEqual(self.store.current().id, "g0001")
        self.assertFalse((self.store.generations_dir / "g0002").exists())
        moved = self._adopt(self.good, batch["batch_id"])
        self.assertEqual(moved.id, "g0002")
        self.assertEqual(self.store.current().id, "g0002")

    def test_replay_receipt_is_not_a_score_credential(self) -> None:
        with self.assertRaises(AdoptionError):
            require_score_credential({"contract": "ReplayReceipt", "signer": "scorer"})
        with self.assertRaises(AdoptionError):
            require_score_credential(
                {"contract": "ScoreReceipt", "signer": "scorer", "replay": True}
            )
        with self.assertRaises(AdoptionError):
            require_score_credential({"contract": "ExecutionReceipt", "signer": "execution"})
        with self.assertRaises(TrialError):
            score_sealed(self.task_id, b"ANSWER: 1\n", {"contract": "ReplayReceipt"}, self.trust)

    def test_scorer_view_has_no_orchestrator_key(self) -> None:
        runner = ScriptedRunner()
        ident = self._identity(self.good)
        dest = self._run(self.good, ident, runner)
        answer = (dest / "answer.txt").read_bytes()
        receipt = json.loads((dest / "execution.json").read_text(encoding="utf-8"))
        from rsi.isolate import run_confined as real_run

        seen: dict = {}

        def spy(**kwargs):
            root = Path(kwargs["job"]["request"]["trust_root"])
            seen["root"] = root
            seen["names"] = sorted(item.name for item in root.iterdir() if item.is_file())
            seen["key"] = (root / "scorer.key").read_bytes()
            seen["roles"] = json.loads((root / "roles.json").read_text(encoding="utf-8"))
            return real_run(**kwargs)

        with patch("rsi.isolate.run_confined", side_effect=spy):
            score_sealed(self.task_id, answer, receipt, self.trust)
        view = seen["root"]
        self.assertNotIn(self.trust.root.resolve(), view.resolve().parents)
        self.assertEqual(seen["names"], ["roles.json", "scorer.key"])
        self.assertEqual(seen["key"], (self.trust.root / "scorer.key").read_bytes())
        self.assertEqual(seen["roles"]["roles"], ["scorer"])
        self.assertFalse((self.trust.root / "views" / "scorer").exists())
        self.assertFalse(view.exists())

    def test_concurrent_scorer_views_keep_a_whole_key(self) -> None:
        import threading

        from rsi.trials import _scorer_view

        source = (self.trust.root / "scorer.key").read_bytes()
        for _ in range(20):
            barrier = threading.Barrier(8)
            errors: list[str] = []
            paths: list[str] = []

            def once() -> None:
                barrier.wait()
                view = _scorer_view(self.trust)
                try:
                    paths.append(str(view))
                    got = (view / "scorer.key").read_bytes()
                    names = sorted(item.name for item in view.iterdir() if item.is_file())
                    if got != source:
                        errors.append(f"torn key length {len(got)}")
                    if names != ["roles.json", "scorer.key"]:
                        errors.append("names " + ",".join(names))
                    if self.trust.root.resolve() in view.resolve().parents:
                        errors.append("view is inside the trust root")
                finally:
                    import shutil

                    shutil.rmtree(view, ignore_errors=True)

            threads = [threading.Thread(target=once) for _ in range(8)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(30)
            self.assertEqual([thread.is_alive() for thread in threads], [False] * 8)
            self.assertEqual(errors, [])
            self.assertEqual(len(set(paths)), 8)
        self.assertFalse((self.trust.root / "views" / "scorer" / "scorer.key").exists())

    def test_same_id_wrong_parent_and_crossed_tasks_are_refused(self) -> None:
        from dataclasses import replace

        from rsi.score_child import score_request
        from rsi.taskset import TASKS_BY_ID

        shared = [TASKS_BY_ID["csv-sum-0"]]
        with self.assertRaises(TrialError) as crossed:
            self._batch_for(shared, shared)
        self.assertIn("crosses partitions", str(crossed.exception))

        changed = self._batch(self.good)
        forged_trials = []
        for ident in changed["trials"]:
            ident = dict(ident)
            ident["task_digest"] = "ab" * 32
            ident.pop("binding_digest", None)
            forged_trials.append(freeze_identity(ident))
        changed["trials"] = forged_trials
        with self.assertRaises(TrialError) as mutated:
            register_batch(
                self.ledger, self.trust, changed, self.adapter.root, store=self.store
            )
        self.assertIn("frozen digest", str(mutated.exception))

        missing_parent = self._batch(self.good, batch_id="missing-parent")
        missing_parent["parent_id"] = "g0099"
        with self.assertRaises(TrialError) as missing:
            register_batch(
                self.ledger, self.trust, missing_parent, self.adapter.root, store=self.store
            )
        self.assertIn("not in the store", str(missing.exception))

        wrong_parent = self._batch(self.good, batch_id="wrong-parent")
        wrong_parent["parent_sha256"] = "cd" * 32
        with self.assertRaises(TrialError):
            register_batch(
                self.ledger, self.trust, wrong_parent, self.adapter.root, store=self.store
            )

        baseline = self._identity(
            self.base, side="baseline", trial_id="train/baseline/" + self.task_id
        )
        moved = dict(baseline)
        moved["parent_sha256"] = "ab" * 32
        moved.pop("binding_digest", None)
        moved = freeze_identity(moved)
        with self.assertRaises(TrialError) as baseline_error:
            self._run(self.base, moved, ScriptedRunner())
        self.assertIn("CAS parent", str(baseline_error.exception))

        original = self.adapter.by_id[self.task_id]
        changed_task = replace(original, prompt=original.prompt + "\nchanged content\n")
        ident = self._identity(self.good, batch_id="content-change", trial_id="train/candidate/changed")
        self.adapter.by_id[self.task_id] = changed_task
        try:
            with self.assertRaises(TrialError) as content_error:
                self._run(self.good, ident, ScriptedRunner())
            self.assertIn("frozen digest", str(content_error.exception))
        finally:
            self.adapter.by_id[self.task_id] = original

        scored = self._identity(self.good, batch_id="score-change", trial_id="train/candidate/score")
        dest = self._run(self.good, scored, ScriptedRunner())
        answer = (dest / "answer.txt").read_bytes()
        receipt = json.loads((dest / "execution.json").read_text(encoding="utf-8"))
        with self.assertRaises(TrialError) as cross_score:
            score_sealed("date-gap-400", answer, receipt, self.trust)
        self.assertIn("does not match", str(cross_score.exception))

        TASKS_BY_ID[self.task_id] = changed_task
        try:
            with self.assertRaises(TrialError):
                score_sealed(self.task_id, answer, receipt, self.trust)
            TASKS_BY_ID[self.task_id] = original
            changed_snap = {
                "id": changed_task.id,
                "prompt": changed_task.prompt,
                "files": dict(changed_task.files),
                "expected": changed_task.expected(),
            }
            child = score_request(
                {
                    "task_id": self.task_id,
                    "answer_b64": __import__("base64").b64encode(answer).decode("ascii"),
                    "receipt": receipt,
                    "trust_root": str(self.trust.root),
                    "task_snapshot": changed_snap,
                }
            )
        finally:
            TASKS_BY_ID[self.task_id] = original
        self.assertEqual(child["status"], "task-changed")
        self.assertFalse(child["scoreable"])

        batch = self._batch(self.good, batch_id="adopt-parent")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        stored = json.loads(self.ledger.batch_path(batch["batch_id"]).read_text(encoding="utf-8"))
        stored["parent_sha256"] = "ef" * 32
        stored["baseline_sha256"] = "ef" * 32
        rebound = []
        for ident in stored["trials"]:
            ident = dict(ident)
            ident["parent_sha256"] = "ef" * 32
            if ident["side"] == "baseline":
                ident["tree_sha256"] = "ef" * 32
            ident.pop("binding_digest", None)
            ident.pop("signature", None)
            rebound.append(freeze_identity(ident))
        stored["trials"] = rebound
        stored.pop("signature", None)
        stored["signature"] = self.trust.sign("orchestrator", stored)
        self.ledger.batch_path(batch["batch_id"]).write_text(
            json.dumps(stored), encoding="utf-8"
        )
        with self.assertRaises(AdoptionError) as adopt_error:
            self._adopt(self.good, batch["batch_id"])
        self.assertIn("CAS", str(adopt_error.exception))
        self.assertEqual(self.store.current().id, "g0001")

    def test_run_batch_follows_the_persisted_checklist(self) -> None:
        fresh = self._batch(self.good, batch_id="unregistered-batch")
        with self.assertRaises(TrialError) as missing:
            run_batch(
                self.adapter,
                fresh,
                {},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertIn("no registered batch", str(missing.exception))

        registered = self._batch(self.good, batch_id="checklist-batch")
        path = register_batch(
            self.ledger, self.trust, registered, self.adapter.root, store=self.store
        )
        raw = path.read_bytes()
        with self.assertRaises(TrialError) as overwritten:
            register_batch(
                self.ledger, self.trust, registered, self.adapter.root, store=self.store
            )
        self.assertIn("cannot be overwritten", str(overwritten.exception))
        self.assertEqual(path.read_bytes(), raw)

        shortened = dict(registered)
        shortened["trials"] = registered["trials"][:-1]
        with self.assertRaises(TrialError) as dropped:
            run_batch(
                self.adapter,
                shortened,
                {},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertIn("persisted checklist", str(dropped.exception))
        self.assertFalse(run_dir(self.adapter.root, registered["trials"][0]).exists())

        other = self._batch(self.good, batch_id="other-checklist")
        register_batch(self.ledger, self.trust, other, self.adapter.root, store=self.store)
        moved = dict(other)
        moved["trials"] = list(registered["trials"])
        with self.assertRaises(TrialError) as reused:
            run_batch(
                self.adapter,
                moved,
                {},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertIn("persisted checklist", str(reused.exception))

        replaced_retry = dict(registered)
        replaced_retry["retry_limit"] = 3
        with self.assertRaises(TrialError) as retry_error:
            run_batch(
                self.adapter,
                replaced_retry,
                {},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertIn("persisted retry", str(retry_error.exception))
        with self.assertRaises(TrialError) as budget_error:
            run_batch(
                self.adapter,
                registered,
                {},
                self.trust,
                timeout=45,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertIn("persisted budget", str(budget_error.exception))
        self.assertFalse(run_dir(self.adapter.root, registered["trials"][0]).exists())

        self._execute_batch(registered)
        copied = run_dir(self.adapter.root, other["trials"][0])
        if copied.exists():
            shutil.rmtree(copied)
        shutil.copytree(run_dir(self.adapter.root, registered["trials"][0]), copied)
        self.assertNotEqual(inspect_run(copied, other["trials"][0], self.trust), "resume")
        runner = ScriptedRunner()
        parent = write_harness(self.root / "sides" / "resume-base", self.base)
        cand = write_harness(self.root / "sides" / "resume-cand", self.good)
        with patch("rsi.runner.make_runner", runner.make_runner):
            run_batch(
                self.adapter,
                other,
                {"baseline": parent, "candidate": cand},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
            finished = runner.calls
            self.assertGreater(finished, 0)
            run_batch(
                self.adapter,
                other,
                {"baseline": parent, "candidate": cand},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertEqual(runner.calls, finished)

        ctx = multiprocessing.get_context("fork")
        queue = ctx.Queue()
        race = self._batch(self.good, batch_id="register-race")
        args = (str(self.store.root), str(self.adapter.root), str(self.trust.root), race, queue)
        procs = [ctx.Process(target=_register_child, args=args) for _ in range(2)]
        for proc in procs:
            proc.start()
        for proc in procs:
            proc.join(60)
        results = sorted(queue.get(timeout=5) for _ in procs)
        self.assertEqual([proc.exitcode for proc in procs], [0, 0], results)
        self.assertEqual(results, ["ok", "refused"])
        saved = json.loads(self.ledger.batch_path(race["batch_id"]).read_text(encoding="utf-8"))
        from rsi.trials import verify_signature

        self.assertTrue(verify_signature(self.trust, "orchestrator", saved))
        self.assertEqual(len(saved["trials"]), len(race["trials"]))

    def test_missing_diagnostic_does_not_block_a_later_score(self) -> None:
        batch = self._batch(self.good, batch_id="score-before-run")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        missing = score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertEqual(len(missing), len(batch["trials"]))
        self.assertTrue(all(row.get("status") == "missing" for row in missing))
        for ident in batch["trials"]:
            self.assertFalse(self.ledger.score_path(ident["binding_digest"]).exists())
            self.assertTrue(self.ledger.diagnostic_path(ident["binding_digest"]).is_file())
        self._execute_batch(batch)
        for ident in batch["trials"]:
            self.assertEqual(
                inspect_run(run_dir(self.adapter.root, ident), ident, self.trust), "resume"
            )
        scores = score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertTrue(all(row.get("score_sha256") for row in scores))
        again = score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertEqual([row["binding_digest"] for row in again], [row["binding_digest"] for row in scores])

    def test_resume_checks_the_caller_ledger(self) -> None:
        other = Ledger(self.root / "other-ledger")
        batch = self._batch(self.good, batch_id="other-ledger")
        register_batch(other, self.trust, batch, self.adapter.root, store=self.store)
        parent = write_harness(self.root / "sides" / "other-base", self.base)
        cand = write_harness(self.root / "sides" / "other-cand", self.good)
        dirs = {"baseline": parent, "candidate": cand}
        runner = ScriptedRunner()
        with patch("rsi.runner.make_runner", runner.make_runner):
            run_batch(
                self.adapter,
                batch,
                dirs,
                self.trust,
                timeout=30,
                ledger=other,
                store=self.store,
            )
        score_batch(other, self.trust, batch, self.adapter.root, store=self.store)
        ident = batch["trials"][0]
        decoy = self.ledger.score_path(ident["binding_digest"])
        decoy.parent.mkdir(parents=True, exist_ok=True)
        decoy.write_bytes(b"{")
        saved = other.score_path(ident["binding_digest"]).read_bytes()
        other.score_path(ident["binding_digest"]).write_bytes(b"{")
        with patch("rsi.runner.make_runner", runner.make_runner):
            with self.assertRaises(TrialError) as resumed:
                run_batch(
                    self.adapter,
                    batch,
                    dirs,
                    self.trust,
                    timeout=30,
                    ledger=other,
                    store=self.store,
                )
        self.assertIn("score artifact", str(resumed.exception))
        other.score_path(ident["binding_digest"]).write_bytes(saved)
        with patch("rsi.runner.make_runner", runner.make_runner):
            run_batch(
                self.adapter,
                batch,
                dirs,
                self.trust,
                timeout=30,
                ledger=other,
                store=self.store,
            )
        self.assertEqual(decoy.read_bytes(), b"{")

    def test_noncanonical_execution_is_refused_before_scoring(self) -> None:
        import hashlib

        batch = self._batch(self.good, batch_id="pretty-execution")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        saved: dict[Path, bytes] = {}
        for ident in batch["trials"]:
            path = run_dir(self.adapter.root, ident) / "execution.json"
            raw = path.read_bytes()
            saved[path] = raw
            doc = json.loads(raw.decode("utf-8"))
            path.write_bytes((json.dumps(doc, indent=2) + "\n").encode("utf-8"))
        with self.assertRaises(TrialError) as pretty:
            score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertIn("canonical", str(pretty.exception))
        for ident in batch["trials"]:
            self.assertFalse(self.ledger.score_path(ident["binding_digest"]).exists())
        for path, raw in saved.items():
            path.write_bytes(raw)
        scores = score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        first = run_dir(self.adapter.root, batch["trials"][0]) / "execution.json"
        self.assertEqual(
            scores[0]["execution_sha256"], hashlib.sha256(first.read_bytes()).hexdigest()
        )
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)

    def test_synthetic_credentials_stay_in_research_mode(self) -> None:
        from rsi.trials import collect_patch

        marked = self.root / "marked-harness"
        write_harness(marked, self.base)
        (marked / ".isolated").write_text("same-uid\n", encoding="utf-8")
        ident = self._identity(self.base, batch_id="mark-batch", trial_id="train/candidate/mark")
        sealed = self._run(self.base, ident, ScriptedRunner())
        receipt = json.loads((sealed / "execution.json").read_text(encoding="utf-8"))
        self.assertEqual(receipt["channel"], "research")
        self.assertTrue(receipt["synthetic"])
        with self.assertRaises(TrialError) as uid_claim:
            execute_sealed(
                self.adapter,
                ident["task_id"],
                marked,
                ident["trial_id"],
                identity=self._identity(
                    self.base, batch_id="uid-batch", trial_id="train/candidate/uid"
                ),
                trust=self.trust,
                isolation="same-uid",
            )
        self.assertIn("not isolation proof", str(uid_claim.exception))

        self.store.declare_library("production")
        with self.assertRaises(ValueError) as blocked:
            improve.improve(
                self.store,
                self.adapter,
                rounds=1,
                train=TRAIN_IDS,
                heldout=HELD_IDS,
                work_root=self.root / "improve-prod",
            )
        self.assertIn("synthetic", str(blocked.exception))
        self.assertEqual(self.store.current().id, "g0001")

        research = self._batch(self.good, batch_id="prod-research-channel")
        register_batch(
            self.ledger, self.trust, research, self.adapter.root, store=self.store
        )
        self._execute_batch(research)
        score_batch(self.ledger, self.trust, research, self.adapter.root, store=self.store)
        with self.assertRaises(AdoptionError) as missing_trust:
            self._adopt(self.good, research["batch_id"])
        self.assertIn("library.json", str(missing_trust.exception))
        self.assertEqual(self.store.current().id, "g0001")
        self.store.declare_library("production", trust=self.trust.root)
        foreign = Trust.open(self.root / "foreign-trust")
        with self.assertRaises(AdoptionError) as foreign_trust:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=foreign,
                batch_id=research["batch_id"],
                runs_root=self.adapter.root,
            )
        self.assertIn("library.json", str(foreign_trust.exception))
        with self.assertRaises(AdoptionError) as unsigned:
            self._adopt(self.good, research["batch_id"])
        self.assertIn("authorization", str(unsigned.exception))
        self.assertEqual(self.store.current().id, "g0001")

        controlled = self._batch(self.good, batch_id="prod-controlled")
        register_batch(
            self.ledger, self.trust, controlled, self.adapter.root, store=self.store
        )
        parent = write_harness(self.root / "sides" / "prod-base", self.base)
        cand = write_harness(self.root / "sides" / "prod-cand", self.good)
        with self.assertRaises(TrialError) as channel_error:
            with patch("rsi.runner.make_runner", ScriptedRunner().make_runner):
                run_batch(
                    self.adapter,
                    controlled,
                    {"baseline": parent, "candidate": cand},
                    self.trust,
                    timeout=30,
                    ledger=self.ledger,
                    store=self.store,
                    channel="independent-controlled",
                )
        self.assertIn("not an execution credential", str(channel_error.exception))
        with patch("rsi.runner.make_runner", ScriptedRunner().make_runner):
            run_batch(
                self.adapter,
                controlled,
                {"baseline": parent, "candidate": cand},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        score_batch(
            self.ledger, self.trust, controlled, self.adapter.root, store=self.store
        )
        approval = "accepted by the reviewer"
        with self.assertRaises(AdoptionError) as needs_authorization:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=controlled["batch_id"],
                runs_root=self.adapter.root,
                user_approval=approval,
            )
        self.assertIn("authorization", str(needs_authorization.exception))
        mark = self.root / "approval-mark"
        mark.mkdir()
        (mark / "APPROVED").write_text(approval + "\n", encoding="utf-8")
        with self.assertRaises(AdoptionError) as workspace_mark:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=controlled["batch_id"],
                runs_root=self.adapter.root,
                workspace=str(mark),
                user_approval=approval,
            )
        self.assertIn("workspace mark", str(workspace_mark.exception))
        with self.assertRaises(AdoptionError):
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=controlled["batch_id"],
                runs_root=self.adapter.root,
                user_approval="same-uid",
            )
        self.assertEqual(self.store.current().id, "g0001")

        collect_patch(
            SURF,
            self.store.tree_of("g0001"),
            self.good,
            self.ledger.patch_path(controlled["batch_id"]),
        )
        with self.assertRaises(AdoptionError) as still_unsigned:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=controlled["batch_id"],
                runs_root=self.adapter.root,
                user_approval=approval,
            )
        self.assertIn("authorization", str(still_unsigned.exception))
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        with self.assertRaises(TrialError) as closed_auth:
            authorize_execution(self.ledger, self.trust, controlled, self.adapter.root)
        self.assertIn("trusted executor", str(closed_auth.exception))
        self.assertIn("research credential", str(closed_auth.exception))
        self.assertFalse(self.ledger.authorization_path(controlled["batch_id"]).exists())
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        (self.trust.root / "executor.json").write_text(
            '{"id": "scripted-self"}\n', encoding="utf-8"
        )
        with self.assertRaises(TrialError) as appointed:
            authorize_execution(self.ledger, self.trust, controlled, self.adapter.root)
        self.assertIn("trusted executor", str(appointed.exception))
        self.assertFalse(self.ledger.authorization_path(controlled["batch_id"]).exists())
        self._sign_observed_authorization(controlled)
        with self.assertRaises(AdoptionError) as needs_approval:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=controlled["batch_id"],
                runs_root=self.adapter.root,
                user_approval=approval,
            )
        self.assertIn("signed approval", str(needs_approval.exception))
        approve_adoption(self.ledger, self.trust, controlled)
        from rsi.contracts import sha256_canonical

        registered = json.loads(
            self.ledger.batch_path(controlled["batch_id"]).read_text(encoding="utf-8")
        )
        approval_doc = json.loads(
            self.ledger.approval_path(controlled["batch_id"]).read_text(encoding="utf-8")
        )
        self.assertEqual(approval_doc["batch_sha256"], sha256_canonical(registered))
        forged_approval = {
            key: value for key, value in approval_doc.items() if key != "signature"
        }
        forged_approval["batch_sha256"] = "ab" * 32
        forged_approval["signature"] = self.trust.sign("orchestrator", forged_approval)
        self.ledger.approval_path(controlled["batch_id"]).write_text(
            canonical(forged_approval), encoding="utf-8"
        )
        with self.assertRaises(AdoptionError) as unbound_batch:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=controlled["batch_id"],
                runs_root=self.adapter.root,
                user_approval=approval,
            )
        self.assertIn("signed approval", str(unbound_batch.exception))
        approve_adoption(self.ledger, self.trust, controlled)
        auth_doc = json.loads(
            self.ledger.authorization_path(controlled["batch_id"]).read_text(encoding="utf-8")
        )
        forged_auth = {key: value for key, value in auth_doc.items() if key != "signature"}
        forged_auth["trials"] = [dict(item) for item in auth_doc["trials"]]
        forged_auth["trials"][0]["answer_sha256"] = "cd" * 32
        forged_auth["signature"] = self.trust.sign("execution", forged_auth)
        self.ledger.authorization_path(controlled["batch_id"]).write_text(
            canonical(forged_auth), encoding="utf-8"
        )
        with self.assertRaises(AdoptionError) as unbound_score:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=controlled["batch_id"],
                runs_root=self.adapter.root,
                user_approval=approval,
            )
        self.assertIn("authorization", str(unbound_score.exception))
        self._sign_observed_authorization(controlled)
        with self.assertRaises(AdoptionError) as research_source:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=controlled["batch_id"],
                runs_root=self.adapter.root,
                user_approval=approval,
            )
        self.assertIn("research credential", str(research_source.exception))
        self.assertIn("test double", str(research_source.exception))
        self.assertEqual(self.store.current().id, "g0001")
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        independent = self._batch(self.good, batch_id="prod-independent")
        register_batch(
            self.ledger, self.trust, independent, self.adapter.root, store=self.store
        )
        parent = write_harness(self.root / "sides" / "prod-ind-base", self.base)
        cand = write_harness(self.root / "sides" / "prod-ind-cand", self.good)
        with patch("rsi.runner.make_runner", ScriptedRunner().make_runner):
            run_independent_batch(
                self.adapter,
                independent,
                {"baseline": parent, "candidate": cand},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        first_path = run_dir(self.adapter.root, independent["trials"][0]) / "execution.json"
        first = json.loads(first_path.read_text(encoding="utf-8"))
        self.assertEqual(first["channel"], "research")
        self.assertTrue(first["synthetic"])
        self.assertNotIn("isolation_proof", first)
        sealed_bytes = first_path.read_bytes()
        with patch("rsi.runner.make_runner", ScriptedRunner().make_runner):
            repeated = run_independent_batch(
                self.adapter,
                independent,
                {"baseline": parent, "candidate": cand},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertEqual(len(repeated), len(independent["trials"]))
        self.assertEqual(first_path.read_bytes(), sealed_bytes)
        repeated_receipt = json.loads(sealed_bytes)
        self.assertEqual(repeated_receipt["channel"], "research")
        self.assertTrue(repeated_receipt["synthetic"])
        self.assertNotIn("isolation_proof", repeated_receipt)
        with self.assertRaises(TrialError) as unscripted:
            run_independent_batch(
                self.adapter,
                independent,
                {"baseline": parent, "candidate": cand},
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertIn("research credential", str(unscripted.exception))
        self.assertEqual(first_path.read_bytes(), sealed_bytes)
        with self.assertRaises(TrialError) as scripted_auth:
            authorize_execution(self.ledger, self.trust, independent, self.adapter.root)
        self.assertIn("test double", str(scripted_auth.exception))
        self.assertFalse(self.ledger.authorization_path(independent["batch_id"]).exists())
        forged = dict(first)
        forged["channel"] = "independent-controlled"
        forged["synthetic"] = False
        forged["isolation"] = "user-mount-namespace"
        proof = {
            "contract": "IsolationProof",
            "format_version": forged["format_version"],
            "executor": "independent-controlled",
            "interpreter": "fresh",
            "boundary": "user-mount-namespace",
            "job_sha256": "ab" * 32,
            "signer": "execution",
        }
        proof["signature"] = self.trust.sign("execution", proof)
        forged["isolation_proof"] = proof
        forged.pop("signature", None)
        forged["signature"] = self.trust.sign("execution", forged)
        first_path.write_text(canonical(forged), encoding="utf-8")
        score_batch(self.ledger, self.trust, independent, self.adapter.root, store=self.store)
        collect_patch(
            SURF,
            self.store.tree_of("g0001"),
            self.good,
            self.ledger.patch_path(independent["batch_id"]),
        )
        self._sign_observed_authorization(independent)
        approve_adoption(self.ledger, self.trust, independent)
        with self.assertRaises(AdoptionError) as scripted_source:
            adopt(
                self.store,
                tree=self.good,
                ledger=self.ledger,
                trust=self.trust,
                batch_id=independent["batch_id"],
                runs_root=self.adapter.root,
                user_approval=approval,
            )
        self.assertIn("test double", str(scripted_source.exception))
        self.assertEqual(self.store.current().id, "g0001")
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertFalse(self.store._attestation_verifies("g0002"))

    def test_an_empty_batch_is_not_authorized(self) -> None:
        def publish(batch_id: str, trials: object) -> dict:
            body = {
                "contract": "TrialBatch",
                "format_version": 1,
                "batch_id": batch_id,
                "candidate_sha256": "ab" * 32,
                "trials": trials,
                "signer": "orchestrator",
            }
            body["signature"] = self.trust.sign("orchestrator", body)
            path = self.ledger.batch_path(batch_id)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(canonical(body), encoding="utf-8")
            return body

        missing = {
            "contract": "TrialBatch",
            "format_version": 1,
            "batch_id": "empty-missing",
            "candidate_sha256": "ab" * 32,
            "signer": "orchestrator",
        }
        missing["signature"] = self.trust.sign("orchestrator", missing)
        missing_path = self.ledger.batch_path(missing["batch_id"])
        missing_path.parent.mkdir(parents=True, exist_ok=True)
        missing_path.write_text(canonical(missing), encoding="utf-8")
        bodies = [
            publish("empty-list", []),
            publish("empty-mapping", {"left": "over"}),
            missing,
        ]
        for body in bodies:
            with self.assertRaises(TrialError) as ctx:
                authorize_execution(self.ledger, self.trust, body, self.adapter.root)
            self.assertIn("at least one trial", str(ctx.exception))
            self.assertFalse(self.ledger.authorization_path(str(body["batch_id"])).exists())
        planned = self._batch(self.good, batch_id="empty-register")
        planned["trials"] = []
        with self.assertRaises(TrialError) as registered:
            register_batch(
                self.ledger, self.trust, planned, self.adapter.root, store=self.store
            )
        self.assertIn("at least one trial", str(registered.exception))
        self.assertFalse(self.ledger.batch_path(planned["batch_id"]).exists())
        self.assertFalse(self.ledger.authorization_path(planned["batch_id"]).exists())
        planned["trials"] = {"left": "over"}
        with self.assertRaises(TrialError) as not_a_list:
            register_batch(
                self.ledger, self.trust, planned, self.adapter.root, store=self.store
            )
        self.assertIn("at least one trial", str(not_a_list.exception))
        self.assertFalse(self.ledger.batch_path(planned["batch_id"]).exists())

    def _batch_for(self, train: list, promotion: list) -> dict:
        parent = self.store.current()
        parent_tree = self.store.tree_of(parent.id)
        parent_full = content_sha256(parent_tree)
        return plan_batch(
            experiment_id="exp-evidence",
            batch_id="batch-crossed",
            batch_kind="promotion-decision",
            parent_id=parent.id,
            parent_digest=parent.content_hash,
            parent_sha256=parent_full,
            candidate_digest=content_hash(self.good),
            candidate_sha256=content_sha256(self.good),
            baseline_digest=parent.content_hash,
            baseline_sha256=parent_full,
            purpose_tasks={"train": train, "promotion": promotion},
            sides=("baseline", "candidate"),
            model="unspecified",
            proposer_model="unspecified",
            reasoning="",
            environment="local",
            repo_snapshot="unpinned",
            permissions="workspace-only",
            budget="30",
            seed="0",
        )

    def test_a_signed_zero_budget_does_not_become_two_minutes(self) -> None:
        batch = self._batch(self.good, batch_id="zero-budget", budget="0")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        with self.assertRaises(TrialError) as zero:
            run_batch(
                self.adapter,
                batch,
                {},
                self.trust,
                timeout=0,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertIn("positive", str(zero.exception))
        self.assertFalse(run_dir(self.adapter.root, batch["trials"][0]).exists())
        ident = self._identity(
            self.base,
            budget="0",
            batch_id="direct-zero",
            trial_id="train/candidate/direct-zero",
        )
        dest = write_harness(self.root / "harness" / "direct-zero", self.base)
        with self.assertRaises(TrialError) as direct:
            execute_sealed(
                self.adapter,
                ident["task_id"],
                dest,
                ident["trial_id"],
                timeout=0,
                identity=ident,
                trust=self.trust,
            )
        self.assertIn("positive", str(direct.exception))

    def test_legacy_unsigned_score_file_can_be_scored_again(self) -> None:
        batch = self._batch(self.good, batch_id="legacy-diag")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        ident = batch["trials"][0]
        path = self.ledger.score_path(ident["binding_digest"])
        signed_attempt = {
            "contract": "ScoreReceipt",
            "format_version": 1,
            "signer": "scorer",
            "signature": "ab" * 32,
            "scoreable": False,
            "binding_digest": ident["binding_digest"],
            "status": "missing",
        }
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(canonical(signed_attempt), encoding="utf-8")
        with self.assertRaises(TrialError) as forged:
            score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertIn("score artifact", str(forged.exception))
        self.assertTrue(path.is_file())
        legacy = {
            "contract": "ScoreReceipt",
            "format_version": 1,
            "signer": "scorer",
            "signature": "",
            "scoreable": False,
            "binding_digest": ident["binding_digest"],
            "status": "missing",
        }
        path.write_text(canonical(legacy), encoding="utf-8")
        scores = score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        stored = json.loads(self.ledger.score_path(ident["binding_digest"]).read_text(encoding="utf-8"))
        self.assertTrue(stored.get("signature"))
        self.assertNotEqual(stored.get("status"), "missing")
        self.assertEqual(scores[0]["binding_digest"], ident["binding_digest"])

    def test_cross_batch_credential_pair_cannot_resume_or_adopt(self) -> None:
        import hashlib

        from rsi.contracts import sha256_canonical
        from rsi.trials import verify_signature

        first = self._batch(self.good, batch_id="pair-a")
        second = self._batch(self.good, batch_id="pair-b")
        register_batch(self.ledger, self.trust, first, self.adapter.root, store=self.store)
        register_batch(self.ledger, self.trust, second, self.adapter.root, store=self.store)
        self._execute_batch(first)
        self._execute_batch(second)
        score_batch(self.ledger, self.trust, first, self.adapter.root, store=self.store)
        score_batch(self.ledger, self.trust, second, self.adapter.root, store=self.store)

        checklist_path = self.ledger.batch_path(first["batch_id"])
        checklist = checklist_path.read_bytes()
        registered = json.loads(checklist.decode("utf-8"))
        expected_checklist = sha256_canonical(registered)
        other_by_row = {
            (ident["purpose"], ident["side"], ident["task_id"]): ident for ident in second["trials"]
        }
        saved_checkpoint: dict[str, bytes] = {}
        saved_answer: dict[str, bytes] = {}
        for ident in first["trials"]:
            other = other_by_row[(ident["purpose"], ident["side"], ident["task_id"])]
            dest = run_dir(self.adapter.root, ident)
            other_dest = run_dir(self.adapter.root, other)
            answer = (dest / "answer.txt").read_bytes()
            self.assertEqual(answer, (other_dest / "answer.txt").read_bytes())
            meta = (dest / "meta.json").read_bytes()
            saved_checkpoint[ident["binding_digest"]] = meta
            saved_answer[ident["binding_digest"]] = answer
            receipt_path = dest / "execution.json"
            receipt_bytes = receipt_path.read_bytes()
            receipt = json.loads(receipt_bytes.decode("utf-8"))
            self.assertTrue(verify_signature(self.trust, "execution", receipt))
            self.assertEqual(receipt["identity"]["batch_id"], first["batch_id"])
            self.assertEqual(receipt["identity"]["binding_digest"], ident["binding_digest"])
            self.assertEqual(receipt["checklist_sha256"], expected_checklist)
            dropped_checklist = {
                key: value for key, value in receipt.items() if key != "checklist_sha256"
            }
            self.assertFalse(verify_signature(self.trust, "execution", dropped_checklist))
            other_identity = dict(receipt)
            other_identity["identity"] = dict(receipt["identity"])
            other_identity["identity"]["batch_id"] = second["batch_id"]
            self.assertFalse(verify_signature(self.trust, "execution", other_identity))
            other_spec = dict(receipt)
            other_spec["identity"] = dict(receipt["identity"])
            other_spec["identity"]["binding_digest"] = other["binding_digest"]
            self.assertFalse(verify_signature(self.trust, "execution", other_spec))

            score_path = self.ledger.score_path(ident["binding_digest"])
            score = json.loads(score_path.read_text(encoding="utf-8"))
            self.assertTrue(verify_signature(self.trust, "scorer", score))
            self.assertEqual(score["execution_sha256"], hashlib.sha256(receipt_bytes).hexdigest())
            self.assertEqual(score["answer_sha256"], hashlib.sha256(answer).hexdigest())
            moved_execution = dict(score)
            moved_execution["execution_sha256"] = "ab" * 32
            self.assertFalse(verify_signature(self.trust, "scorer", moved_execution))
            moved_answer = dict(score)
            moved_answer["answer_sha256"] = "cd" * 32
            self.assertFalse(verify_signature(self.trust, "scorer", moved_answer))

            foreign_receipt = (other_dest / "execution.json").read_bytes()
            foreign_score = self.ledger.score_path(other["binding_digest"]).read_bytes()
            self.assertNotEqual(foreign_receipt, receipt_bytes)
            self.assertTrue(
                verify_signature(self.trust, "execution", json.loads(foreign_receipt.decode("utf-8")))
            )
            self.assertTrue(
                verify_signature(self.trust, "scorer", json.loads(foreign_score.decode("utf-8")))
            )
            receipt_path.write_bytes(foreign_receipt)
            score_path.write_bytes(foreign_score)
            self.assertEqual((dest / "meta.json").read_bytes(), meta)
            self.assertEqual((dest / "answer.txt").read_bytes(), answer)

        self.assertEqual(checklist_path.read_bytes(), checklist)
        runner = ScriptedRunner()
        parent = write_harness(self.root / "sides" / "pair-base", self.base)
        cand = write_harness(self.root / "sides" / "pair-cand", self.good)
        with patch("rsi.runner.make_runner", runner.make_runner):
            with self.assertRaises(TrialError) as resumed:
                run_batch(
                    self.adapter,
                    first,
                    {"baseline": parent, "candidate": cand},
                    self.trust,
                    timeout=30,
                    ledger=self.ledger,
                    store=self.store,
                )
        self.assertIn("another batch", str(resumed.exception))
        self.assertEqual(runner.calls, 0)
        with self.assertRaises(AdoptionError) as adopted:
            self._adopt(self.good, first["batch_id"])
        self.assertIn("another batch", str(adopted.exception))
        self.assertEqual(self.store.current().id, "g0001")
        self.assertEqual(checklist_path.read_bytes(), checklist)
        for ident in first["trials"]:
            dest = run_dir(self.adapter.root, ident)
            self.assertEqual(
                (dest / "meta.json").read_bytes(), saved_checkpoint[ident["binding_digest"]]
            )
            self.assertEqual(
                (dest / "answer.txt").read_bytes(), saved_answer[ident["binding_digest"]]
            )

    def test_registered_receipt_without_checklist_cannot_resume_authorize_or_adopt(self) -> None:
        from rsi.contracts import sha256_canonical

        batch = self._batch(self.good, batch_id="missing-checklist")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        ident = next(
            item for item in batch["trials"] if item["side"] == "candidate" and item["purpose"] == "train"
        )
        harness = write_harness(self.root / "sides" / "missing-checklist-one", self.good)
        runner = ScriptedRunner()
        with patch("rsi.runner.make_runner", runner.make_runner):
            sealed = self.adapter.execute(
                ident["task_id"],
                harness,
                ident["trial_id"],
                timeout=30,
                identity=ident,
                trust=self.trust,
            )
        registered = json.loads(self.ledger.batch_path(batch["batch_id"]).read_text(encoding="utf-8"))
        issued = json.loads((sealed / "execution.json").read_text(encoding="utf-8"))
        self.assertEqual(issued["checklist_sha256"], sha256_canonical(registered))
        self._execute_batch(batch)
        saved = {
            item["binding_digest"]: (run_dir(self.adapter.root, item) / "execution.json").read_bytes()
            for item in batch["trials"]
        }
        parent = write_harness(self.root / "sides" / "missing-checklist-base", self.base)
        cand = write_harness(self.root / "sides" / "missing-checklist-cand", self.good)

        def rewrite(mutate) -> None:
            for item in batch["trials"]:
                receipt = json.loads(saved[item["binding_digest"]].decode("utf-8"))
                mutate(receipt)
                receipt.pop("signature", None)
                receipt["signature"] = self.trust.sign("execution", receipt)
                (run_dir(self.adapter.root, item) / "execution.json").write_text(
                    canonical(receipt), encoding="utf-8"
                )

        def expect_resume(fragment: str) -> None:
            runner.calls = 0
            with patch("rsi.runner.make_runner", runner.make_runner):
                with self.assertRaises(TrialError) as resumed:
                    run_batch(
                        self.adapter,
                        batch,
                        {"baseline": parent, "candidate": cand},
                        self.trust,
                        timeout=30,
                        ledger=self.ledger,
                        store=self.store,
                    )
            self.assertIn(fragment, str(resumed.exception))
            self.assertEqual(runner.calls, 0)

        rewrite(lambda receipt: receipt.update({"checklist_sha256": "ab" * 32}))
        expect_resume("another batch")
        rewrite(lambda receipt: receipt.pop("checklist_sha256", None))
        expect_resume("registered checklist")
        with self.assertRaises(TrialError) as authorized:
            authorize_execution(self.ledger, self.trust, batch, self.adapter.root)
        self.assertIn("registered checklist", str(authorized.exception))
        self.store.declare_library("production", trust=self.trust.root)
        with self.assertRaises(AdoptionError) as adopted:
            self._adopt(self.good, batch["batch_id"])
        self.assertIn("registered checklist", str(adopted.exception))
        self.assertEqual(self.store.current().id, "g0001")

    def test_registered_execute_refuses_a_different_budget_or_retry(self) -> None:
        batch = self._batch(self.good, batch_id="budget-bind")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        runner = ScriptedRunner()
        sides = {
            "baseline": write_harness(self.root / "sides" / "budget-base", self.base),
            "candidate": write_harness(self.root / "sides" / "budget-cand", self.good),
        }

        def run_one(ident: dict, **kwargs: object) -> Path:
            with patch("rsi.runner.make_runner", runner.make_runner):
                return self.adapter.execute(
                    ident["task_id"],
                    sides[str(ident["side"])],
                    ident["trial_id"],
                    timeout=int(kwargs.get("timeout", 30)),
                    identity=ident,
                    trust=self.trust,
                    retry_limit=int(kwargs.get("retry_limit", 0)),
                )

        with patch("rsi.runner.make_runner", runner.make_runner):
            for ident in batch["trials"]:
                with self.assertRaises(TrialError) as refused:
                    self.adapter.execute(
                        ident["task_id"],
                        sides[str(ident["side"])],
                        ident["trial_id"],
                        timeout=60,
                        identity=ident,
                        trust=self.trust,
                    )
                self.assertIn("registered budget", str(refused.exception))
                self.assertFalse((run_dir(self.adapter.root, ident) / "execution.json").exists())
        self.assertEqual(runner.calls, 0)
        first = batch["trials"][0]
        with self.assertRaises(TrialError) as retry:
            run_one(first, timeout=30, retry_limit=2)
        self.assertIn("retry limit", str(retry.exception))
        self.assertEqual(runner.calls, 0)
        sealed = run_one(first, timeout=30)
        self.assertEqual(runner.calls, 1)
        receipt = json.loads((sealed / "execution.json").read_text(encoding="utf-8"))
        self.assertEqual(receipt["identity"]["budget"], "30")
        with self.assertRaises(TrialError):
            run_one(first, timeout=60)
        self.assertEqual(runner.calls, 1)
        again = run_one(first, timeout=30)
        self.assertEqual(again, sealed)
        self.assertEqual(runner.calls, 1)

    def test_mixed_budgets_and_omitted_retry_follow_the_signed_row(self) -> None:
        batch = self._batch(self.good, batch_id="mixed-budget")
        batch["retry_limit"] = 2
        trials = []
        for ident in batch["trials"]:
            fields = {key: value for key, value in ident.items() if key != "binding_digest"}
            if ident["purpose"] == "promotion":
                fields["budget"] = "45"
            trials.append(freeze_identity(fields))
        batch["trials"] = trials
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        runner = ScriptedRunner()
        sides = {
            "baseline": write_harness(self.root / "sides" / "mixed-base", self.base),
            "candidate": write_harness(self.root / "sides" / "mixed-cand", self.good),
        }
        thirty = next(item for item in batch["trials"] if item["budget"] == "30")
        forty_five = next(item for item in batch["trials"] if item["budget"] == "45")
        with patch("rsi.runner.make_runner", runner.make_runner):
            with self.assertRaises(TrialError) as refused:
                self.adapter.execute(
                    forty_five["task_id"],
                    sides[str(forty_five["side"])],
                    forty_five["trial_id"],
                    timeout=30,
                    identity=forty_five,
                    trust=self.trust,
                )
            self.assertIn("registered budget", str(refused.exception))
            self.assertFalse((run_dir(self.adapter.root, forty_five) / "execution.json").exists())
            with self.assertRaises(TrialError) as explicit_zero:
                self.adapter.execute(
                    thirty["task_id"],
                    sides[str(thirty["side"])],
                    thirty["trial_id"],
                    timeout=30,
                    identity=thirty,
                    trust=self.trust,
                    retry_limit=0,
                )
            self.assertIn("retry limit", str(explicit_zero.exception))
            first = self.adapter.execute(
                thirty["task_id"],
                sides[str(thirty["side"])],
                thirty["trial_id"],
                timeout=30,
                identity=thirty,
                trust=self.trust,
            )
            second = self.adapter.execute(
                forty_five["task_id"],
                sides[str(forty_five["side"])],
                forty_five["trial_id"],
                timeout=None,
                identity=forty_five,
                trust=self.trust,
            )
        self.assertEqual(json.loads((first / "execution.json").read_text(encoding="utf-8"))["identity"]["budget"], "30")
        second_receipt = json.loads((second / "execution.json").read_text(encoding="utf-8"))
        self.assertEqual(second_receipt["identity"]["budget"], "45")
        self.assertEqual(len(second_receipt["attempts"]), 1)
        with patch("rsi.runner.make_runner", runner.make_runner):
            rows = run_batch(
                self.adapter,
                batch,
                sides,
                self.trust,
                timeout=30,
                ledger=self.ledger,
                store=self.store,
            )
        self.assertEqual([row["state"] for row in rows], ["resume"] * len(batch["trials"]))

    def test_old_receipt_with_two_attempts_cannot_be_reused(self) -> None:
        batch = self._batch(self.good, batch_id="retry-history")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        ident = batch["trials"][0]
        path = run_dir(self.adapter.root, ident) / "execution.json"
        receipt = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(len(receipt["attempts"]), 1)
        receipt["attempts"] = [
            {"n": 0, "status": "finished", "error": ""},
            {"n": 1, "status": "finished", "error": ""},
        ]
        receipt.pop("signature", None)
        receipt["signature"] = self.trust.sign("execution", receipt)
        path.write_text(canonical(receipt), encoding="utf-8")
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        runner = ScriptedRunner()
        harness = write_harness(self.root / "sides" / "retry-history-cand", self.good)
        with patch("rsi.runner.make_runner", runner.make_runner):
            with self.assertRaises(TrialError) as resumed:
                execute_sealed(
                    self.adapter,
                    ident["task_id"],
                    harness,
                    ident["trial_id"],
                    timeout=30,
                    identity=ident,
                    trust=self.trust,
                    ledger=self.ledger,
                    store=self.store,
                )
        self.assertIn("signed retry limit", str(resumed.exception))
        self.assertEqual(runner.calls, 0)
        with self.assertRaises(TrialError) as scored:
            score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.assertIn("signed retry limit", str(scored.exception))
        with self.assertRaises(AdoptionError) as adopted:
            self._adopt(self.good, batch["batch_id"])
        self.assertIn("signed retry limit", str(adopted.exception))
        self.assertEqual(self.store.current().id, "g0001")
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)

    def test_swapped_execution_is_refused_before_closed_admission(self) -> None:
        from rsi.trials import collect_patch

        batch = self._batch(self.good, batch_id="digest-bind")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.store.declare_library("production", trust=self.trust.root)
        self._sign_observed_authorization(batch)
        approve_adoption(self.ledger, self.trust, batch)
        collect_patch(
            SURF,
            self.store.tree_of("g0001"),
            self.good,
            self.ledger.patch_path(batch["batch_id"]),
        )
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        original = self.store.reread
        target = run_dir(self.adapter.root, batch["trials"][0]) / "execution.json"

        def swap() -> None:
            original()
            target.write_bytes(target.read_bytes() + b"\n")

        self.store.reread = swap
        with self.assertRaises(AdoptionError) as refused:
            self._adopt(self.good, batch["batch_id"])
        self.assertIn("execution receipt bytes do not match the scored digest", str(refused.exception))
        self.assertNotIn("production admission is closed", str(refused.exception))
        self.assertEqual(self.store.current().id, "g0001")
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertFalse((self.store.generations_dir / "g0002").exists())

    def test_approval_refuses_another_registration_with_the_same_candidate(self) -> None:
        from rsi.contracts import sha256_canonical

        first = self._batch(self.good, batch_id="shared-id")
        register_batch(self.ledger, self.trust, first, self.adapter.root, store=self.store)
        other = Ledger(self.root / "other-approval")
        parent = self.store.current()
        parent_tree = self.store.tree_of(parent.id)
        parent_full = content_sha256(parent_tree)
        alternate = plan_batch(
            experiment_id="exp-evidence",
            batch_id="shared-id",
            batch_kind="promotion-decision",
            parent_id=parent.id,
            parent_digest=parent.content_hash,
            parent_sha256=parent_full,
            candidate_digest=content_hash(self.good),
            candidate_sha256=content_sha256(self.good),
            baseline_digest=parent.content_hash,
            baseline_sha256=parent_full,
            purpose_tasks={
                "train": [TASKS_BY_ID["csv-sum-0"]],
                "promotion": [TASKS_BY_ID["dedupe-500"]],
            },
            sides=("baseline", "candidate"),
            model="unspecified",
            proposer_model="unspecified",
            reasoning="",
            environment="local",
            repo_snapshot="unpinned",
            permissions="workspace-only",
            budget="30",
            seed="0",
        )
        self.assertEqual(alternate["candidate_sha256"], first["candidate_sha256"])
        self.assertNotEqual(
            [ident["trial_id"] for ident in alternate["trials"]],
            [ident["trial_id"] for ident in first["trials"]],
        )
        register_batch(other, self.trust, alternate, self.adapter.root, store=self.store)
        with self.assertRaises(TrialError) as mismatched:
            approve_adoption(other, self.trust, first)
        self.assertIn("registered batch", str(mismatched.exception))
        self.assertFalse(other.approval_path("shared-id").exists())
        signed = approve_adoption(self.ledger, self.trust, first)
        registered = json.loads(self.ledger.batch_path("shared-id").read_text(encoding="utf-8"))
        self.assertEqual(signed["batch_sha256"], sha256_canonical(registered))

    def test_production_adopt_sees_a_trust_root_changed_before_commit(self) -> None:
        import threading
        import time

        from rsi.trials import collect_patch

        batch = self._batch(self.good, batch_id="trust-race")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self.store.declare_library("production", trust=self.trust.root)
        self._sign_observed_authorization(batch)
        approve_adoption(self.ledger, self.trust, batch)
        collect_patch(
            SURF,
            self.store.tree_of("g0001"),
            self.good,
            self.ledger.patch_path(batch["batch_id"]),
        )
        replacement = Trust.open(self.root / "replacement-trust")
        original = self.store.reread
        flipped = {"done": False}

        def flip() -> None:
            original()
            if not flipped["done"]:
                flipped["done"] = True
                self.store.declare_library("production", trust=replacement.root)

        self.store.reread = flip
        with self.assertRaises(AdoptionError) as changed:
            self._adopt(self.good, batch["batch_id"])
        self.assertIn("library.json", str(changed.exception))
        self.assertEqual(self.store.current().id, "g0001")
        self.assertEqual(self.store.trust_root.resolve(), replacement.root.resolve())
        self.assertFalse(self.store._attestation_verifies("g0002"))

        held = threading.Event()
        release = threading.Event()
        finished = threading.Event()

        def hold() -> None:
            with self.store.ref_lock("stable"):
                held.set()
                release.wait(5)

        locker = threading.Thread(target=hold)
        locker.start()
        self.assertTrue(held.wait(5))

        def change() -> None:
            self.store.declare_library("production", trust=self.trust.root)
            finished.set()

        changer = threading.Thread(target=change)
        changer.start()
        time.sleep(0.3)
        self.assertFalse(finished.is_set())
        release.set()
        changer.join(5)
        locker.join(5)
        self.assertTrue(finished.is_set())
        self.assertEqual(self.store.trust_root.resolve(), self.trust.root.resolve())

    def test_research_adopt_refuses_when_the_library_becomes_production(self) -> None:
        batch = self._batch(self.good, batch_id="kind-race")
        register_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        self._execute_batch(batch)
        score_batch(self.ledger, self.trust, batch, self.adapter.root, store=self.store)
        original = self.store.reread
        flipped = {"done": False}

        def flip() -> None:
            original()
            if not flipped["done"]:
                flipped["done"] = True
                self.store.declare_library("production", trust=self.trust.root)

        self.store.reread = flip
        with self.assertRaises(AdoptionError) as changed:
            self._adopt(self.good, batch["batch_id"])
        self.assertIn("library kind", str(changed.exception))
        self.assertEqual(self.store.current().id, "g0001")
        self.assertFalse((self.store.generations_dir / "g0002").exists())
        self.assertEqual(self.store.library, "production")


class ProductionLibraryTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = open_store(self.root / "store", SURF)
        self.base = harness_tree_for(TS.BASE_SYSTEM_PROMPT)
        self.other = harness_tree_for(TS.BASE_SYSTEM_PROMPT + "\n# extra\n")
        gen = self.store.init(tree=self.base, kind="base", note="base")
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")

    def test_research_promote_still_moves_stable(self) -> None:
        gen = self.store.promote("g0001", self.other, note="research")
        self.assertEqual(self.store.current().id, gen.id)
        verdict, promoted = gate_and_promote(
            self.store,
            harness_tree_for(TS.BASE_SYSTEM_PROMPT + "\n# gate\n"),
            levels=("L1",),
            note="research gate",
        )
        self.assertTrue(verdict.ok)
        self.assertEqual(self.store.current().id, promoted.id)

    def test_production_refuses_unattested_moves_and_keeps_rollback(self) -> None:
        child = self.store.commit("g0001", self.other, kind="manual", note="child", ref="stable")
        side = self.store.commit(
            "g0001",
            harness_tree_for(TS.BASE_SYSTEM_PROMPT + "\n# side\n"),
            kind="manual",
            note="side",
            ref=None,
        )
        self.store.declare_library("production")
        with self.assertRaises(StoreError):
            self.store.declare_library("research")
        before = self.store.current().id
        with self.assertRaises(StoreError):
            self.store.promote("g0001", harness_tree_for(BAD_PROMPT), note="no")
        with self.assertRaises(StoreError):
            self.store.commit(before, harness_tree_for(BAD_PROMPT), ref="stable")
        self.assertEqual(self.store.current().id, before)
        self.store.rollback(child.parent, name="stable", by="rollback")
        self.assertEqual(self.store.current().id, "g0001")
        with self.assertRaises(StoreError):
            self.store.set_ref("stable", side.id, by="cli")
        with self.assertRaises(StoreError):
            self.store.rollback(child.id, by="cli")
        self.assertEqual(self.store.current().id, "g0001")

        src = self.root / "from"
        write_harness(src, harness_tree_for(BAD_PROMPT))
        code = cli_main(["--store", str(self.store.root), "promote", str(src), "--note", "cli"])
        self.assertEqual(code, 2)
        self.assertEqual(self.store.current().id, "g0001")

        httpd, _app, thread = serve(store=self.store)
        self.addCleanup(httpd.server_close)
        try:
            request = urllib.request.Request(
                url_of(httpd) + "/adopt",
                data=json.dumps({"tree": harness_tree_for(BAD_PROMPT)}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(request, timeout=5)
            self.assertEqual(caught.exception.code, 422)
            body = json.loads(caught.exception.read().decode("utf-8"))
        finally:
            httpd.shutdown()
            thread.join(5)
        self.assertFalse(body["ok"])
        self.assertEqual(self.store.current().id, "g0001")
        verdict, gen = gate_and_promote(self.store, harness_tree_for(BAD_PROMPT), levels=("L1",))
        self.assertFalse(verdict.ok)
        self.assertIsNone(gen)
        self.assertEqual(self.store.current().id, "g0001")

    def test_forged_attestation_cannot_move_the_pointer(self) -> None:
        child = self.store.commit("g0001", self.other, kind="manual", note="child", ref="stable")
        side_tree = harness_tree_for(TS.BASE_SYSTEM_PROMPT + "\n# side\n")
        side = self.store.commit("g0001", side_tree, kind="manual", note="side", ref=None)
        self.store.declare_library("production")
        evidence = self.store.evidence_dir(side.id)
        evidence.mkdir(parents=True, exist_ok=True)
        forged = {
            "contract": "Attestation",
            "generation": side.id,
            "signature": "ab" * 32,
            "candidate_digest": side.content_hash,
            "candidate_sha256": content_sha256(self.store.tree_of(side.id)),
            "parent_id": side.parent or "",
        }
        (evidence / "attestation.json").write_text(canonical(forged), encoding="utf-8")
        with self.assertRaises(StoreError):
            self.store.rollback(side.id, by="cli", trust=self.root / "trust")
        self.assertEqual(self.store.current().id, child.id)
        code = cli_main(["--store", str(self.store.root), "rollback", side.id])
        self.assertEqual(code, 2)
        self.assertEqual(self.store.current().id, child.id)

        trust = Trust.open(self.root / "trust")
        real = {
            "contract": "Attestation",
            "generation": side.id,
            "candidate_digest": side.content_hash,
            "candidate_sha256": content_sha256(self.store.tree_of(side.id)),
            "parent_id": side.parent or "",
        }
        real["signature"] = trust.sign("orchestrator", real)
        (evidence / "attestation.json").write_text(json.dumps(real), encoding="utf-8")
        with self.assertRaises(StoreError):
            self.store.rollback(side.id, by="cli", trust=trust.root)
        (evidence / "attestation.json").write_text(canonical(real), encoding="utf-8")
        with self.assertRaises(StoreError):
            self.store.rollback(side.id, by="cli", trust=trust.root)
        self.assertEqual(self.store.current().id, child.id)

        self.store.declare_library("production", trust=trust.root)
        omitted = {key: value for key, value in real.items() if key != "generation"}
        omitted["signature"] = trust.sign("orchestrator", omitted)
        (evidence / "attestation.json").write_text(canonical(omitted), encoding="utf-8")
        with self.assertRaises(StoreError):
            self.store.rollback(side.id, by="cli")
        (evidence / "attestation.json").write_text(canonical(real), encoding="utf-8")
        code = cli_main(["--store", str(self.store.root), "rollback", side.id])
        self.assertEqual(code, 0)
        self.assertEqual(self.store.current().id, side.id)

        moved: dict = {}
        httpd, _app, thread = serve(store=self.store)
        self.addCleanup(httpd.server_close)
        try:
            refused = urllib.request.Request(
                url_of(httpd) + "/rollback",
                data=json.dumps({"generation": child.id}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(refused, timeout=5)
            self.assertEqual(caught.exception.code, 409)
            ancestor = urllib.request.Request(
                url_of(httpd) + "/rollback",
                data=json.dumps({"generation": "g0001"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(ancestor, timeout=5) as response:
                body = json.loads(response.read().decode("utf-8"))
            self.assertEqual(body["generation"], "g0001")
            attested = urllib.request.Request(
                url_of(httpd) + "/rollback",
                data=json.dumps({"generation": side.id}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(attested, timeout=5) as response:
                moved = json.loads(response.read().decode("utf-8"))
        finally:
            httpd.shutdown()
            thread.join(5)
        self.assertEqual(moved["generation"], side.id)
        self.assertEqual(self.store.current().id, side.id)

    def test_production_init_can_place_the_first_stable(self) -> None:
        store = open_store(self.root / "fresh", SURF)
        store.declare_library("production")
        gen = store.init(tree=self.base, kind="base", note="first")
        side = store.commit(gen.id, self.other, kind="manual", note="side", ref=None)
        with self.assertRaises(StoreError) as bad_init:
            store.set_ref("stable", side.id, by="init")
        self.assertIn("trusted initial", str(bad_init.exception))
        self.assertIsNone(store.get_ref("stable"))
        store.set_ref("stable", gen.id, by="init", reason="first generation")
        self.assertEqual(store.current().id, "g0001")
        with self.assertRaises(StoreError):
            store.set_ref("stable", gen.id, by="init")

    def test_attested_publish_is_bound_to_the_verified_generation(self) -> None:
        child = self.store.commit("g0001", self.other, kind="manual", note="child", ref=None)
        self.store.declare_library("production")
        with self.store.attested(child.id):
            self.store.set_ref("stable", child.id, by="attested")
        self.assertEqual(self.store.current().id, child.id)
        self.store.rollback("g0001", by="rollback")
        with self.store.attested("g0001"):
            with self.assertRaises(StoreError) as bound:
                self.store.set_ref("stable", child.id, by="attested")
        self.assertIn("verified generation", str(bound.exception))
        self.assertEqual(self.store.current().id, "g0001")

    def test_production_init_selects_the_parentless_base(self) -> None:
        from rsi.store import ensure_ready

        desktop = open_store(self.root / "desktop", SURF)
        desktop.declare_library("production")
        base = desktop.init(tree=self.base, kind="base", note="base")
        desktop.commit(base.id, self.other, kind="manual", note="child", ref=None)
        ready = ensure_ready(desktop.root, SURF)
        self.assertEqual(ready.current().id, base.id)
        self.assertEqual(len(ready.generations()), 2)

        cli_store = open_store(self.root / "cli-store", SURF)
        cli_store.declare_library("production")
        base2 = cli_store.init(tree=self.base, kind="base", note="base")
        cli_store.commit(base2.id, self.other, kind="manual", note="child", ref=None)
        src = self.root / "import-me"
        write_harness(src, harness_tree_for(TS.BASE_SYSTEM_PROMPT + "\n# imported\n"))
        code = cli_main(
            ["--store", str(cli_store.root), "init", "--from-dir", str(src), "--note", "later"]
        )
        self.assertEqual(code, 0)
        self.assertEqual(cli_store.current().id, base2.id)
        self.assertEqual(len(cli_store.generations()), 2)


if __name__ == "__main__":
    unittest.main()
