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

"""Regressions for the generation store: immutability, lineage, refs, and swap."""

import json
import multiprocessing
import os
import tempfile
import unittest
from pathlib import Path

from harness2.substrate.opencode import OPENCODE_SURFACE

from rsi.store import Store, StoreError, content_hash, content_sha256, make_writable, open_store

SURF = OPENCODE_SURFACE


def _strip_to_baseline(store: Store, gen_id: str) -> None:
    """Drop every sha256 mark so the manifest is a pre-format baseline."""
    for name in (".sha256-enrolled", ".digest-format"):
        path = store.generations_dir / name
        if path.is_file():
            path.unlink()
    manifest = store.gen_dir(gen_id) / "manifest.json"
    make_writable(manifest)
    body = json.loads(manifest.read_text(encoding="utf-8"))
    body.pop("content_sha256", None)
    body.pop("digest_format", None)
    manifest.write_text(json.dumps(body), encoding="utf-8")


def _rollback_child(root: str, queue) -> None:
    try:
        store = open_store(root, SURF)
        store.rollback("g0001")
        ref = store.get_ref("stable")
        queue.put(ref.generation if ref else "missing")
    except Exception as exc:
        queue.put(f"{type(exc).__name__}: {exc}")


def _failing_stable_while_preview_runs(root: str, ready: str, release: str, queue) -> None:
    """Publish stable until g0002 is checked, then fail that check on request."""
    import time
    from unittest.mock import patch

    try:
        store = open_store(root, SURF)
        edited = dict(base_tree(), **{"guardrails.md": "stable-fail\n"})
        real = Store._require_intact

        def pause(self, gen_id, enrolled=None, registered=None):
            if gen_id == "g0002":
                Path(ready).write_text("ready", encoding="utf-8")
                deadline = time.time() + 30
                while not Path(release).is_file():
                    if time.time() > deadline:
                        raise StoreError("preview commit did not finish")
                    time.sleep(0.05)
                raise StoreError("g0002 manifest is not read-only; refusing the pointer")
            return real(self, gen_id, enrolled, registered)

        with patch.object(Store, "_require_intact", pause):
            store.commit("g0001", edited, ref="stable")
        queue.put("published")
    except Exception as exc:
        queue.put(f"{type(exc).__name__}: {exc}")


def base_tree() -> dict[str, str]:
    return {
        "systemprompt.md": "Reconcile the ledger with python3 scripts/summarize.py.\n",
        "guardrails.md": "",
        "LongTermMEMORY.md": "",
        "tool_descriptions/tool_guidance.md": "",
        "scripts/summarize.py": "print('base')\n",
    }


class StoreTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "store"
        self.store = open_store(self.root, SURF)

    # -- creation --------------------------------------------------------------

    def test_init_is_idempotent_and_creates_g0001(self):
        g1 = self.store.init(tree=base_tree())
        self.assertEqual(g1.id, "g0001")
        self.assertIsNone(g1.parent)
        self.assertEqual(g1.kind, "base")
        again = self.store.init(tree=base_tree())
        self.assertEqual(again.id, "g0001")
        self.assertEqual(len(self.store.generations()), 1)

    def test_init_without_tree_is_refused_with_guidance(self):
        with self.assertRaises(StoreError) as ctx:
            self.store.init()
        self.assertIn("needs a tree", str(ctx.exception))

    def test_reimport_after_init_appends_a_child(self):
        self.store.init(tree=base_tree())
        edited = base_tree()
        edited["scripts/summarize.py"] = "print('edited')\n"
        g2 = self.store.commit("g0001", edited, kind="manual", note="drop the filter")
        self.assertEqual((g2.id, g2.parent, g2.kind), ("g0002", "g0001", "manual"))

    # -- immutability ----------------------------------------------------------

    def test_identical_tree_is_refused(self):
        self.store.init(tree=base_tree())
        with self.assertRaises(StoreError) as ctx:
            self.store.commit("g0001", base_tree())
        self.assertIn("identical", str(ctx.exception))
        self.assertEqual(len(self.store.generations()), 1)

    def test_generation_directory_is_not_rewritten(self):
        self.store.init(tree=base_tree())
        before = self.store.tree_of("g0001")
        edited = base_tree()
        edited["scripts/summarize.py"] = "print('other')\n"
        self.store.commit("g0001", edited)
        self.assertEqual(self.store.tree_of("g0001"), before)

    def test_readopting_content_already_in_the_store_is_refused(self):
        """The case the parent check misses: roll back, then re-adopt an existing tree.

        Without this, adopting A, adopting B, rolling back to A and re-adopting B writes a
        second generation with B's content_hash, and everything keyed by that hash (gate
        evidence, rollout reuse) becomes ambiguous.
        """
        self.store.init(tree=base_tree())
        t2 = dict(base_tree(), **{"guardrails.md": "v2\n"})
        self.store.commit("g0001", t2)  # g0002
        self.store.rollback("g0001")
        with self.assertRaises(StoreError) as ctx:
            self.store.commit("g0001", t2)
        self.assertIn("already generation g0002", str(ctx.exception))
        self.assertEqual(len(self.store.generations()), 2)

    def test_find_by_hash_locates_existing_content(self):
        self.store.init(tree=base_tree())
        t2 = dict(base_tree(), **{"guardrails.md": "v2\n"})
        g2 = self.store.commit("g0001", t2)
        self.assertEqual(self.store.find_by_hash(g2.content_hash).id, "g0002")
        self.assertIsNone(self.store.find_by_hash("0000000000000000"))

    def test_missing_parent_is_refused(self):
        self.store.init(tree=base_tree())
        edited = base_tree()
        edited["guardrails.md"] = "be careful\n"
        with self.assertRaises(StoreError) as ctx:
            self.store.commit("g9999", edited)
        self.assertIn("does not exist", str(ctx.exception))

    def test_written_bytes_are_lf_on_every_platform(self):
        """A generation must digest to what runmark records for it on the same disk."""
        tree = base_tree()
        tree["systemprompt.md"] = "line one\nline two\n"
        self.store.init(tree=tree)
        raw = (self.store.tree_dir("g0001") / "systemprompt.md").read_bytes()
        self.assertNotIn(b"\r\n", raw)
        self.assertIn(b"line one\nline two", raw)

    def test_content_hash_is_order_and_platform_independent(self):
        a = {"b.md": "x", "a.md": "y"}
        b = {"a.md": "y", "b.md": "x"}
        self.assertEqual(content_hash(a), content_hash(b))
        self.assertNotEqual(content_hash(a), content_hash({"b.md": "x", "a.md": "z"}))

    def test_hash_matches_upstream_fingerprint(self):
        """A generation digest must equal what runmark records for the same tree on disk."""
        from harness2.core import runmark

        tree = base_tree()
        self.store.init(tree=tree)
        self.assertEqual(
            self.store.get("g0001").content_hash,
            runmark.fingerprint(self.store.tree_dir("g0001")),
        )

    # -- lineage ---------------------------------------------------------------

    def test_lineage_walks_to_the_root(self):
        self.store.init(tree=base_tree())
        t2 = dict(base_tree(), **{"guardrails.md": "v2\n"})
        self.store.commit("g0001", t2)
        t3 = dict(base_tree(), **{"guardrails.md": "v3\n"})
        self.store.commit("g0002", t3)
        self.assertEqual([g.id for g in self.store.lineage("g0003")], ["g0003", "g0002", "g0001"])
        self.assertEqual([g.id for g in self.store.roots()], ["g0001"])
        self.assertEqual([g.id for g in self.store.children("g0002")], ["g0003"])

    def test_cyclic_lineage_is_detected(self):
        self.store.init(tree=base_tree())
        t2 = dict(base_tree(), **{"guardrails.md": "v2\n"})
        self.store.commit("g0001", t2)
        mpath = self.store.gen_dir("g0002") / "manifest.json"
        m = json.loads(mpath.read_text())
        m["parent"] = "g0002"
        make_writable(mpath)
        mpath.write_text(json.dumps(m))
        with self.assertRaises(StoreError) as ctx:
            self.store.lineage("g0002")
        self.assertIn("cyclic", str(ctx.exception))

    # -- refs ------------------------------------------------------------------

    def test_promote_moves_stable_and_rollback_moves_it_back(self):
        self.store.init(tree=base_tree())
        self.store.set_ref("stable", "g0001")
        t2 = dict(base_tree(), **{"guardrails.md": "v2\n"})
        g2 = self.store.promote("g0001", t2, note="try v2")
        self.assertEqual(self.store.get_ref("stable").generation, "g0002")
        self.assertEqual(self.store.current().id, "g0002")

        self.store.rollback("g0001")
        self.assertEqual(self.store.current().id, "g0001")
        # the newer generation still exists; rollback is a pointer move, not a delete
        self.assertTrue(self.store.exists("g0002"))
        self.assertEqual(self.store.get(g2.id).parent, "g0001")

    def test_ref_to_missing_generation_is_refused(self):
        self.store.init(tree=base_tree())
        with self.assertRaises(StoreError):
            self.store.set_ref("stable", "g0042")

    def test_current_without_ref_explains_how_to_make_one(self):
        self.store.init(tree=base_tree())
        with self.assertRaises(StoreError) as ctx:
            self.store.current()
        self.assertIn("set_ref", str(ctx.exception))

    def test_torn_pointer_is_restored_and_a_tampered_tree_is_refused(self) -> None:
        self.store.init(tree=base_tree())
        self.store.set_ref("stable", "g0001", by="init", reason="first generation")
        edited = dict(base_tree(), **{"guardrails.md": "v2\n"})
        self.store.commit("g0001", edited)
        torn = self.store.ref_path("stable")
        torn.write_text("{", encoding="utf-8")
        restored = self.store.get_ref("stable")
        self.assertIsNotNone(restored)
        self.assertEqual(restored.generation, "g0001")
        self.assertIn("g0001", torn.read_text(encoding="utf-8"))

        target = self.store.tree_dir("g0002") / "guardrails.md"
        make_writable(target)
        target.write_text("tampered\n", encoding="utf-8")
        with self.assertRaises(StoreError) as ctx:
            self.store.rollback("g0002")
        self.assertIn("content does not match", str(ctx.exception))
        self.assertEqual(self.store.current().id, "g0001")

    def test_pointer_refuses_a_missing_full_digest(self) -> None:
        gen = self.store.init(tree=base_tree())
        self.assertEqual(gen.content_sha256, content_sha256(base_tree()))
        manifest = self.store.gen_dir(gen.id) / "manifest.json"
        make_writable(manifest)
        body = json.loads(manifest.read_text(encoding="utf-8"))
        body.pop("content_sha256")
        manifest.write_text(json.dumps(body), encoding="utf-8")
        with self.assertRaises(StoreError) as ctx:
            self.store.set_ref("stable", gen.id, by="init")
        self.assertIn("content does not match", str(ctx.exception))
        self.assertIsNone(self.store.get_ref("stable"))
        self.assertNotEqual(self.store.generations()[0].content_sha256, content_sha256(base_tree()))

    def test_a_baseline_manifest_can_roll_back_after_upgrade(self) -> None:
        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        _strip_to_baseline(self.store, gen.id)
        journal = self.store.refs_dir / "stable.journal"
        journal.write_text(
            json.dumps({"generation": "g0001", "updated_at": 1, "by": "init", "reason": "legacy"}),
            encoding="utf-8",
        )
        torn = self.store.ref_path("stable")
        torn.write_text("{", encoding="utf-8")
        restored = self.store.recover_ref("stable")
        self.assertIsNotNone(restored)
        self.assertEqual(restored.generation, "g0001")
        self.assertEqual(self.store.get("g0001").content_sha256, content_sha256(tree))
        reopened = open_store(self.store.root, SURF)
        self.assertEqual(reopened.current().id, "g0001")
        self.assertEqual(reopened.get("g0001").content_sha256, content_sha256(tree))
        edited = dict(tree, **{"guardrails.md": "v2\n"})
        promoted = reopened.promote("g0001", edited, note="upgrade promotion")
        self.assertEqual(promoted.id, "g0002")
        self.assertEqual(self.store.current().id, "g0002")
        self.assertEqual(self.store.current().content_sha256, content_sha256(edited))
        self.store.rollback("g0001")
        self.assertEqual(self.store.current().id, "g0001")
        newer = self.store.gen_dir("g0002") / "manifest.json"
        make_writable(newer)
        tampered = json.loads(newer.read_text(encoding="utf-8"))
        tampered["content_sha256"] = "ab" * 32
        newer.write_text(json.dumps(tampered), encoding="utf-8")
        with self.assertRaises(StoreError) as ctx:
            self.store.rollback("g0002")
        self.assertIn("content does not match", str(ctx.exception))
        self.assertEqual(self.store.current().id, "g0001")

    def test_a_current_generation_is_not_backfilled_as_legacy(self) -> None:
        import stat

        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        directory = self.store.gen_dir(gen.id)
        mode = stat.S_IMODE(directory.stat().st_mode)
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        registry = self.store.generations_dir / ".digest-format"
        enrolled.unlink()
        manifest = directory / "manifest.json"
        make_writable(manifest)
        body = json.loads(manifest.read_text(encoding="utf-8"))
        self.assertEqual(body.get("digest_format"), "sha256-v1")
        body.pop("content_sha256")
        manifest.write_text(json.dumps(body), encoding="utf-8")
        kept = manifest.read_bytes()
        registry_bytes = registry.read_bytes()
        with self.assertRaises(StoreError) as ctx:
            self.store.rollback("g0001")
        self.assertIn("content does not match", str(ctx.exception))
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(manifest.read_bytes(), kept)
        self.assertEqual(registry.read_bytes(), registry_bytes)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
        self.assertTrue(any("content" in item or "modified" in item for item in self.store.verify()))
        self.assertEqual(manifest.read_bytes(), kept)

        body.pop("digest_format")
        manifest.write_text(json.dumps(body), encoding="utf-8")
        with self.assertRaises(StoreError) as stamped:
            self.store.set_ref("stable", "g0001", by="init", reason="again")
        self.assertIn("content does not match", str(stamped.exception))
        self.assertNotIn("content_sha256", manifest.read_text(encoding="utf-8"))
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(registry.read_bytes(), registry_bytes)

    def test_an_unknown_digest_source_leaves_the_pointer(self) -> None:
        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        manifest = self.store.gen_dir(gen.id) / "manifest.json"
        make_writable(manifest)
        body = json.loads(manifest.read_text(encoding="utf-8"))
        body["digest_format"] = "sha1-v0"
        manifest.write_text(json.dumps(body), encoding="utf-8")
        foreign = manifest.read_bytes()
        with self.assertRaises(StoreError) as ctx:
            self.store.rollback("g0001")
        self.assertIn("digest source is unknown", str(ctx.exception))
        self.assertEqual(manifest.read_bytes(), foreign)
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertTrue(any("unknown" in item for item in self.store.verify()))
        self.assertEqual(manifest.read_bytes(), foreign)

        registry = self.store.generations_dir / ".digest-format"
        registry.unlink()
        body.pop("digest_format")
        body["content_sha256"] = ""
        manifest.write_text(json.dumps(body), encoding="utf-8")
        empty = manifest.read_bytes()
        with self.assertRaises(StoreError) as empty_key:
            self.store.set_ref("stable", "g0001", by="init", reason="empty digest")
        self.assertIn("digest source is unknown", str(empty_key.exception))
        self.assertEqual(manifest.read_bytes(), empty)
        self.assertFalse(registry.exists())
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)

    def test_enrolled_generation_without_format_stamp_is_not_legacy(self) -> None:
        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        enrolled_bytes = enrolled.read_bytes()
        self.assertIn("g0001", enrolled_bytes.decode("utf-8"))
        registry = self.store.generations_dir / ".digest-format"
        registry.unlink()
        manifest = self.store.gen_dir(gen.id) / "manifest.json"
        make_writable(manifest)
        body = json.loads(manifest.read_text(encoding="utf-8"))
        body.pop("content_sha256")
        body.pop("digest_format")
        manifest.write_text(json.dumps(body), encoding="utf-8")
        kept = manifest.read_bytes()
        problems = self.store.verify()
        self.assertTrue(any("modified" in item or "content" in item for item in problems))
        self.assertEqual(manifest.read_bytes(), kept)
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        with self.assertRaises(StoreError) as rolled:
            self.store.rollback("g0001")
        self.assertIn("content does not match", str(rolled.exception))
        with self.assertRaises(StoreError) as moved:
            self.store.set_ref("stable", "g0001", by="init", reason="again")
        self.assertIn("content does not match", str(moved.exception))
        self.assertEqual(manifest.read_bytes(), kept)
        self.assertNotIn("content_sha256", manifest.read_text(encoding="utf-8"))
        self.assertEqual(enrolled.read_bytes(), enrolled_bytes)
        self.assertFalse(registry.exists())
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.store.ref_path("stable").write_text("{", encoding="utf-8")
        self.assertIsNone(self.store.recover_ref("stable"))
        self.assertEqual(self.store.ref_path("stable").read_text(encoding="utf-8"), "{")
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(manifest.read_bytes(), kept)
        self.assertEqual(enrolled.read_bytes(), enrolled_bytes)

    def test_unreadable_enrollment_is_not_an_empty_registry(self) -> None:
        """A failed read of .sha256-enrolled must not backfill or publish."""
        import stat
        from unittest.mock import patch

        tree = base_tree()
        self.store.init(tree=tree)
        edited = dict(tree, **{"guardrails.md": "v2\n"})
        self.store.commit("g0001", edited, kind="manual", note="second")
        self.store.set_ref("stable", "g0002", by="promote", reason="second generation")
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        enrolled_bytes = enrolled.read_bytes()
        text = enrolled_bytes.decode("utf-8")
        self.assertIn("g0001", text)
        self.assertIn("g0002", text)
        registry = self.store.generations_dir / ".digest-format"
        registry.unlink()
        directory = self.store.gen_dir("g0001")
        manifest = directory / "manifest.json"
        make_writable(manifest)
        body = json.loads(manifest.read_text(encoding="utf-8"))
        body.pop("content_sha256")
        body.pop("digest_format")
        manifest.write_text(json.dumps(body), encoding="utf-8")
        kept = manifest.read_bytes()
        other = (self.store.gen_dir("g0002") / "manifest.json").read_bytes()
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        mode = stat.S_IMODE(directory.stat().st_mode)
        real_read = Path.read_bytes

        for error_type in (PermissionError, OSError):
            def fail_enrollment(self, *args, **kwargs):
                if self.name == ".sha256-enrolled":
                    raise error_type("enrollment unreadable")
                return real_read(self, *args, **kwargs)

            with patch("rsi.store.Path.read_bytes", fail_enrollment):
                problems = self.store.verify()
                self.assertTrue(any("enrollment could not be read" in item for item in problems))
                with self.assertRaises(StoreError) as rolled:
                    self.store.rollback("g0001")
                self.assertIn("enrollment could not be read", str(rolled.exception))
                with self.assertRaises(StoreError) as moved:
                    self.store.set_ref("stable", "g0001", by="promote", reason="again")
                self.assertIn("enrollment could not be read", str(moved.exception))
                self.store.ref_path("stable").write_text("{", encoding="utf-8")
                with self.assertRaises(StoreError) as recovered:
                    self.store.recover_ref("stable")
                self.assertIn("could not be read", str(recovered.exception))
            self.assertEqual(self.store.ref_path("stable").read_text(encoding="utf-8"), "{")
            self.assertEqual(manifest.read_bytes(), kept)
            self.assertNotIn("content_sha256", manifest.read_text(encoding="utf-8"))
            self.assertEqual(enrolled.read_bytes(), enrolled_bytes)
            self.assertIn("g0002", enrolled.read_text(encoding="utf-8"))
            self.assertEqual((self.store.gen_dir("g0002") / "manifest.json").read_bytes(), other)
            self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
            self.assertFalse(registry.exists())
            self.store.ref_path("stable").write_bytes(pointer)
            self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)

    def test_unreadable_format_registry_is_not_missing(self) -> None:
        import stat
        from unittest.mock import patch

        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        registry = self.store.generations_dir / ".digest-format"
        registry_bytes = registry.read_bytes()
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        enrolled_bytes = enrolled.read_bytes()
        directory = self.store.gen_dir(gen.id)
        manifest = directory / "manifest.json"
        make_writable(manifest)
        body = json.loads(manifest.read_text(encoding="utf-8"))
        body.pop("content_sha256")
        body.pop("digest_format")
        manifest.write_text(json.dumps(body), encoding="utf-8")
        kept = manifest.read_bytes()
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        mode = stat.S_IMODE(directory.stat().st_mode)
        real_read = Path.read_bytes

        def fail_registry(self, *args, **kwargs):
            if self.name == ".digest-format":
                raise OSError("format registry unreadable")
            return real_read(self, *args, **kwargs)

        with patch("rsi.store.Path.read_bytes", fail_registry):
            problems = self.store.verify()
            self.assertTrue(any("format registry could not be read" in item for item in problems))
            with self.assertRaises(StoreError) as rolled:
                self.store.rollback("g0001")
            self.assertIn("format registry could not be read", str(rolled.exception))
            with self.assertRaises(StoreError) as moved:
                self.store.set_ref("stable", "g0001", by="init", reason="again")
            self.assertIn("format registry could not be read", str(moved.exception))
            self.store.ref_path("stable").write_text("{", encoding="utf-8")
            with self.assertRaises(StoreError) as recovered:
                self.store.recover_ref("stable")
            self.assertIn("could not be read", str(recovered.exception))
        self.assertEqual(self.store.ref_path("stable").read_text(encoding="utf-8"), "{")
        self.assertEqual(manifest.read_bytes(), kept)
        self.assertEqual(registry.read_bytes(), registry_bytes)
        self.assertEqual(enrolled.read_bytes(), enrolled_bytes)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)

    def test_unreadable_directory_mode_mark_is_not_absent(self) -> None:
        import stat
        from unittest.mock import patch

        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        directory = self.store.gen_dir(gen.id)
        _strip_to_baseline(self.store, gen.id)
        mode = stat.S_IMODE(directory.stat().st_mode)
        manifest = directory / "manifest.json"
        kept = manifest.read_bytes()
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        mark = self.store.generations_dir / f".{gen.id}.directory-mode"
        mark.write_text("0555\n", encoding="utf-8", newline="\n")
        mark_bytes = mark.read_bytes()
        real_read = Path.read_text

        def fail_mark(self, *args, **kwargs):
            if self.name == mark.name:
                raise PermissionError("directory mode unreadable")
            return real_read(self, *args, **kwargs)

        with patch("rsi.store.Path.read_text", fail_mark):
            problems = self.store.verify()
            self.assertTrue(any("directory mode was not restored" in item for item in problems))
            with self.assertRaises(StoreError) as rolled:
                self.store.rollback("g0001")
            self.assertIn("directory mode was not restored", str(rolled.exception))
            with self.assertRaises(StoreError) as moved:
                self.store.set_ref("stable", "g0001", by="init", reason="again")
            self.assertIn("directory mode was not restored", str(moved.exception))
            self.store.ref_path("stable").write_text("{", encoding="utf-8")
            self.assertIsNone(self.store.recover_ref("stable"))
        self.assertEqual(self.store.ref_path("stable").read_text(encoding="utf-8"), "{")
        self.assertEqual(manifest.read_bytes(), kept)
        self.assertNotIn("content_sha256", manifest.read_text(encoding="utf-8"))
        self.assertEqual(mark.read_bytes(), mark_bytes)
        self.assertFalse((self.store.generations_dir / ".sha256-enrolled").exists())
        self.assertFalse((self.store.generations_dir / ".digest-format").exists())
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
        self.assertEqual((self.store.refs_dir / "stable.json").read_text(encoding="utf-8"), "{")

    def test_commit_reads_both_registries_before_writing_either(self) -> None:
        import errno
        from unittest.mock import patch

        tree = base_tree()
        self.store.init(tree=tree)
        self.store.set_ref("stable", "g0001", by="init", reason="first generation")
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        registry = self.store.generations_dir / ".digest-format"
        enrolled_bytes = enrolled.read_bytes()
        registry_bytes = registry.read_bytes()
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        self.assertEqual(enrolled_bytes, b"g0001\n")
        edited = dict(tree, **{"guardrails.md": "v2\n"})
        real_read = Path.read_bytes

        for error_type in (PermissionError, OSError):
            def fail_registry(self, *args, _error=error_type, **kwargs):
                if self.name == ".digest-format":
                    if _error is OSError:
                        raise OSError(errno.EIO, "format registry unreadable")
                    raise _error("format registry unreadable")
                return real_read(self, *args, **kwargs)

            with patch("rsi.store.Path.read_bytes", fail_registry):
                with self.assertRaises(StoreError) as ctx:
                    self.store.commit("g0001", edited, ref="stable")
                self.assertIn("format registry could not be read", str(ctx.exception))
            self.assertEqual(enrolled.read_bytes(), enrolled_bytes)
            self.assertEqual(registry.read_bytes(), registry_bytes)
            self.assertEqual([item.id for item in self.store.generations()], ["g0001"])
            self.assertFalse((self.store.generations_dir / "g0002").exists())
            self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
            self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)

    def test_enrollment_read_precedes_directory_restore(self) -> None:
        import errno
        import stat
        from unittest.mock import patch

        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        directory = self.store.gen_dir(gen.id)
        directory.chmod(0o755)
        manifest = directory / "manifest.json"
        manifest.chmod(0o644)
        mark = self.store.generations_dir / f".{gen.id}.directory-mode"
        mark.write_text("0555\n", encoding="utf-8", newline="\n")
        mark_bytes = mark.read_bytes()
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        registry = self.store.generations_dir / ".digest-format"
        enrolled_bytes = enrolled.read_bytes()
        registry_bytes = registry.read_bytes()
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        real_read = Path.read_bytes

        for error_type in (PermissionError, OSError):
            def fail_enrollment(self, *args, _error=error_type, **kwargs):
                if self.name == ".sha256-enrolled":
                    if _error is OSError:
                        raise OSError(errno.EIO, "enrollment unreadable")
                    raise _error("enrollment unreadable")
                return real_read(self, *args, **kwargs)

            with patch("rsi.store.Path.read_bytes", fail_enrollment):
                with self.assertRaises(StoreError) as rolled:
                    self.store.rollback("g0001")
                self.assertIn("enrollment could not be read", str(rolled.exception))
                self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)
                self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o644)
                self.assertEqual(mark.read_bytes(), mark_bytes)
                self.store.ref_path("stable").write_text("{", encoding="utf-8")
                with self.assertRaises(StoreError) as recovered:
                    self.store.recover_ref("stable")
                self.assertIn("could not be read", str(recovered.exception))
                self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)
                self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o644)
                self.assertEqual(mark.read_bytes(), mark_bytes)
            self.assertEqual(enrolled.read_bytes(), enrolled_bytes)
            self.assertEqual(registry.read_bytes(), registry_bytes)
            self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
            self.assertEqual(self.store.ref_path("stable").read_text(encoding="utf-8"), "{")
            self.store.ref_path("stable").write_bytes(pointer)
            self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)

    def test_one_snapshot_covers_both_registries_and_both_read_errors(self) -> None:
        import errno
        import stat
        from unittest.mock import patch

        tree = base_tree()
        self.store.init(tree=tree)
        self.store.set_ref("stable", "g0001", by="init", reason="first generation")
        directory = self.store.gen_dir("g0001")
        directory.chmod(0o755)
        manifest = directory / "manifest.json"
        manifest.chmod(0o644)
        mark = self.store.generations_dir / ".g0001.directory-mode"
        mark.write_text("0555\n", encoding="utf-8", newline="\n")
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        registry = self.store.generations_dir / ".digest-format"
        edited = dict(tree, **{"guardrails.md": "v2\n"})
        real_read = Path.read_bytes

        def shot():
            return (
                enrolled.read_bytes(),
                registry.read_bytes(),
                sorted(p.name for p in self.store.generations_dir.iterdir() if p.is_dir()),
                stat.S_IMODE(directory.stat().st_mode),
                stat.S_IMODE(manifest.stat().st_mode),
                mark.read_bytes(),
                (self.store.refs_dir / "stable.json").read_bytes(),
                (self.store.refs_dir / "stable.journal").read_bytes(),
            )

        before = shot()
        self.assertEqual(before[2], ["g0001"])
        self.assertEqual(before[3], 0o755)
        self.assertEqual(before[4], 0o644)
        for name in (".sha256-enrolled", ".digest-format"):
            for error_type in (PermissionError, OSError):
                def fail(self, *args, _name=name, _error=error_type, **kwargs):
                    if self.name == _name:
                        if _error is OSError:
                            raise OSError(errno.EIO, "registry unreadable")
                        raise _error("registry unreadable")
                    return real_read(self, *args, **kwargs)

                with patch("rsi.store.Path.read_bytes", fail):
                    with self.assertRaises(StoreError) as committed:
                        self.store.commit("g0001", edited, ref="stable")
                    self.assertIn("could not be read", str(committed.exception))
                    with self.assertRaises(StoreError) as rolled:
                        self.store.rollback("g0001")
                    self.assertIn("could not be read", str(rolled.exception))
                    with self.assertRaises(StoreError) as moved:
                        self.store.set_ref("stable", "g0001", by="promote", reason="again")
                    self.assertIn("could not be read", str(moved.exception))
                    self.store.ref_path("stable").write_text("{", encoding="utf-8")
                    with self.assertRaises(StoreError) as recovered:
                        self.store.recover_ref("stable")
                    self.assertIn("could not be read", str(recovered.exception))
                self.store.ref_path("stable").write_bytes(before[6])
                self.assertEqual(shot(), before)
        committed_gen = self.store.commit("g0001", edited, ref="stable")
        self.assertEqual(committed_gen.id, "g0002")
        self.assertEqual(
            sorted(p.name for p in self.store.generations_dir.iterdir() if p.is_dir()),
            ["g0001", "g0002"],
        )
        self.assertIn("g0001\ng0002\n", enrolled.read_text(encoding="utf-8"))
        self.assertIn("g0001\ng0002\n", registry.read_text(encoding="utf-8"))
        self.assertEqual(self.store.get_ref("stable").generation, "g0002")
        restored = self.store.rollback("g0001")
        self.assertEqual(restored.generation, "g0001")
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o555)
        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o444)
        self.assertFalse(mark.exists())

    def _fresh_store(self) -> Store:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        return open_store(Path(tmp.name) / "store", SURF)

    def _assert_registry_lines_have_directories(self, store: Store) -> None:
        for name in (".sha256-enrolled", ".digest-format"):
            text = (store.generations_dir / name).read_text(encoding="utf-8")
            for line in text.splitlines():
                gen_id = line.strip()
                if gen_id:
                    self.assertTrue(store.gen_dir(gen_id).is_dir(), f"{name} names missing {gen_id}")

    def _assert_refs_reopen(self, store: Store, refs: dict[str, str]) -> None:
        """Both registries, the directories they name, and a reopened store agree."""
        enrolled = (store.generations_dir / ".sha256-enrolled").read_text(encoding="utf-8")
        registered = (store.generations_dir / ".digest-format").read_text(encoding="utf-8")
        self.assertEqual(enrolled, registered)
        for gen_id in {line.strip() for line in enrolled.splitlines() if line.strip()}:
            self.assertTrue(store.gen_dir(gen_id).is_dir())
        reopened = open_store(store.root, SURF)
        for name, gen_id in refs.items():
            self.assertEqual(store.get_ref(name).generation, gen_id)
            self.assertEqual(reopened.current(name).id, gen_id)
            restored = reopened.recover_ref(name)
            self.assertIsNotNone(restored)
            self.assertEqual(restored.generation, gen_id)
            journal = json.loads((store.refs_dir / f"{name}.journal").read_text(encoding="utf-8"))
            self.assertTrue(reopened.gen_dir(str(journal["generation"])).is_dir())
        self.assertEqual(reopened.verify(), [])

    def test_later_registry_reads_do_not_run_after_the_write(self) -> None:
        """A read fault after the registries are written is not part of commit."""
        import errno
        import stat
        from unittest.mock import patch

        real_read = Path.read_bytes
        for name in (".sha256-enrolled", ".digest-format"):
            for fail_on in (2, 3):
                for error_type in (PermissionError, OSError):
                    with self.subTest(name=name, fail_on=fail_on, error=error_type.__name__):
                        store = self._fresh_store()
                        tree = base_tree()
                        store.init(tree=tree)
                        store.set_ref("stable", "g0001", by="init", reason="first generation")
                        directory = store.gen_dir("g0001")
                        manifest = directory / "manifest.json"
                        mark = store.generations_dir / ".g0001.directory-mode"
                        before_mode = stat.S_IMODE(directory.stat().st_mode)
                        before_manifest = manifest.read_bytes()
                        before_manifest_mode = stat.S_IMODE(manifest.stat().st_mode)
                        edited = dict(tree, **{"guardrails.md": "v2\n"})
                        reads = {"n": 0}

                        def fail(
                            path,
                            *args,
                            _name=name,
                            _fail_at=fail_on,
                            _error=error_type,
                            **kwargs,
                        ):
                            if path.name == _name:
                                reads["n"] += 1
                                if reads["n"] == _fail_at:
                                    if _error is OSError:
                                        raise OSError(errno.EIO, "registry unreadable")
                                    raise _error("registry unreadable")
                            return real_read(path, *args, **kwargs)

                        with patch("rsi.store.Path.read_bytes", fail):
                            gen = store.commit("g0001", edited, ref="stable")
                        self.assertEqual(gen.id, "g0002")
                        self.assertEqual(reads["n"], 1)
                        self.assertTrue(store.gen_dir("g0002").is_dir())
                        enrolled = store.generations_dir / ".sha256-enrolled"
                        registry = store.generations_dir / ".digest-format"
                        self.assertEqual(enrolled.read_text(encoding="utf-8"), "g0001\ng0002\n")
                        self.assertEqual(registry.read_text(encoding="utf-8"), "g0001\ng0002\n")
                        self.assertEqual(store.get_ref("stable").generation, "g0002")
                        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), before_mode)
                        self.assertEqual(manifest.read_bytes(), before_manifest)
                        self.assertEqual(
                            stat.S_IMODE(manifest.stat().st_mode), before_manifest_mode
                        )
                        self.assertFalse(mark.exists())
                        restored = store.rollback("g0001")
                        self.assertEqual(restored.generation, "g0001")
                        again = dict(tree, **{"guardrails.md": "v3\n"})
                        retried = store.commit("g0001", again, ref="stable")
                        self.assertEqual(retried.id, "g0003")
                        self.assertEqual(store.get_ref("stable").generation, "g0003")

    def test_a_publish_failure_drops_only_this_generations_lines(self) -> None:
        """A failed publish re-reads the live registries and removes only its own id."""
        import stat
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        enrolled = store.generations_dir / ".sha256-enrolled"
        registry = store.generations_dir / ".digest-format"
        enrolled_bytes = enrolled.read_bytes()
        registry_bytes = registry.read_bytes()
        pointer = (store.refs_dir / "stable.json").read_bytes()
        journal = (store.refs_dir / "stable.journal").read_bytes()
        directory = store.gen_dir("g0001")
        mode = stat.S_IMODE(directory.stat().st_mode)
        edited = dict(tree, **{"guardrails.md": "v2\n"})
        reads = {"n": 0}
        real_read = Path.read_bytes

        def count(path, *args, **kwargs):
            if path.name in {".sha256-enrolled", ".digest-format"}:
                reads["n"] += 1
            return real_read(path, *args, **kwargs)

        def fail_readonly(ignored, gen_id):
            raise StoreError(f"{gen_id} manifest is not read-only; refusing the pointer")

        with patch("rsi.store.Path.read_bytes", count):
            with patch.object(Store, "_require_manifest_readonly", fail_readonly):
                with self.assertRaises(StoreError) as ctx:
                    store.commit("g0001", edited, ref="stable")
                self.assertIn("not read-only", str(ctx.exception))
                self.assertNotIn("registry rollback failed", str(ctx.exception))
        # Extend reads both files, then the rollback reads both again.
        self.assertEqual(reads["n"], 4)
        self.assertFalse((store.generations_dir / "g0002").exists())
        self.assertEqual(enrolled.read_bytes(), enrolled_bytes)
        self.assertEqual(registry.read_bytes(), registry_bytes)
        self.assertEqual((store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
        retried = store.commit("g0001", edited, ref="stable")
        self.assertEqual(retried.id, "g0002")
        self.assertEqual(store.get_ref("stable").generation, "g0002")

    def test_a_format_mark_failure_restores_the_enrollment_line(self) -> None:
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        enrolled = store.generations_dir / ".sha256-enrolled"
        registry = store.generations_dir / ".digest-format"
        enrolled_bytes = enrolled.read_bytes()
        registry_bytes = registry.read_bytes()
        edited = dict(tree, **{"guardrails.md": "v2\n"})

        def fail_mark(ignored, gen_id, current, *, fresh=False):
            del fresh
            raise StoreError("format mark failed")

        with patch.object(Store, "_mark_format", fail_mark):
            with self.assertRaises(StoreError) as ctx:
                store.commit("g0001", edited, ref="stable")
            self.assertIn("format mark failed", str(ctx.exception))
        self.assertFalse((store.generations_dir / "g0002").exists())
        self.assertEqual(enrolled.read_bytes(), enrolled_bytes)
        self.assertEqual(registry.read_bytes(), registry_bytes)
        retried = store.commit("g0001", edited, ref="stable")
        self.assertEqual(retried.id, "g0002")

    def test_a_failed_publish_keeps_another_stores_registry_lines(self) -> None:
        """Two stores: a failed stable publish must not erase a preview publish."""
        import threading
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        entered = threading.Event()
        release = threading.Event()
        real = Store._require_intact
        outcome: dict[str, BaseException | None] = {"error": None}

        def pause(paused, gen_id, enrolled=None, registered=None):
            if gen_id == "g0002":
                entered.set()
                if not release.wait(30):
                    raise StoreError("preview commit did not finish")
                raise StoreError("g0002 manifest is not read-only; refusing the pointer")
            return real(paused, gen_id, enrolled, registered)

        def publish_stable() -> None:
            try:
                with patch.object(Store, "_require_intact", pause):
                    store.commit(
                        "g0001",
                        dict(tree, **{"guardrails.md": "stable-fail\n"}),
                        ref="stable",
                    )
            except BaseException as exc:
                outcome["error"] = exc
            finally:
                entered.set()

        worker = threading.Thread(target=publish_stable, daemon=True)
        worker.start()
        self.assertTrue(entered.wait(30))
        try:
            other = open_store(store.root, SURF)
            published = other.commit(
                "g0001",
                dict(tree, **{"guardrails.md": "preview\n"}),
                ref="preview",
            )
            self.assertEqual(published.id, "g0003")
        finally:
            release.set()
        worker.join(30)
        self.assertFalse(worker.is_alive())
        self.assertIsInstance(outcome["error"], StoreError)
        self.assertIn("not read-only", str(outcome["error"]))
        self.assertEqual(store.get_ref("stable").generation, "g0001")
        self.assertEqual(store.get_ref("preview").generation, "g0003")
        self.assertFalse(store.gen_dir("g0002").exists())
        self.assertTrue(store.gen_dir("g0003").is_dir())
        for name in (".sha256-enrolled", ".digest-format"):
            text = (store.generations_dir / name).read_text(encoding="utf-8")
            self.assertEqual(text, "g0001\ng0003\n")
        self._assert_registry_lines_have_directories(store)

    def test_a_failed_publish_in_another_process_keeps_the_other_ref(self) -> None:
        import threading
        import time

        store = self._fresh_store()
        store.init(tree=base_tree())
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        ready = store.root.parent / "ready"
        release = store.root.parent / "release"
        ctx = multiprocessing.get_context("fork")
        queue = ctx.Queue()
        proc = ctx.Process(
            target=_failing_stable_while_preview_runs,
            args=(str(store.root), str(ready), str(release), queue),
        )
        proc.start()
        deadline = time.time() + 30
        while not ready.is_file() and time.time() < deadline and proc.is_alive():
            time.sleep(0.05)
        holder: dict[str, object] = {}

        def publish_preview() -> None:
            try:
                other = open_store(store.root, SURF)
                published = other.commit(
                    "g0001",
                    dict(base_tree(), **{"guardrails.md": "preview\n"}),
                    ref="preview",
                )
                holder["id"] = published.id
            except BaseException as exc:
                holder["error"] = exc

        preview = threading.Thread(target=publish_preview, daemon=True)
        timed_out = False
        try:
            self.assertTrue(ready.is_file())
            preview.start()
            preview.join(30)
            if preview.is_alive():
                self.fail("preview commit did not finish")
            self.assertNotIn("error", holder)
            self.assertEqual(holder.get("id"), "g0003")
        finally:
            release.write_text("go", encoding="utf-8")
            proc.join(30)
            if proc.is_alive():
                proc.terminate()
                proc.join(5)
                timed_out = True
        if timed_out:
            self.fail("paused publish did not finish")
        result = queue.get(timeout=5)
        self.assertIn("StoreError", result)
        self.assertIn("not read-only", result)
        self.assertEqual(proc.exitcode, 0)
        reopened = open_store(store.root, SURF)
        self.assertEqual(reopened.get_ref("stable").generation, "g0001")
        self.assertEqual(reopened.get_ref("preview").generation, "g0003")
        self.assertFalse(reopened.gen_dir("g0002").exists())
        self.assertTrue(reopened.gen_dir("g0003").is_dir())
        for name in (".sha256-enrolled", ".digest-format"):
            text = (reopened.generations_dir / name).read_text(encoding="utf-8")
            self.assertEqual(text, "g0001\ng0003\n")
        self._assert_registry_lines_have_directories(reopened)

    def test_legacy_backfill_merges_a_registry_published_while_it_waited(self) -> None:
        self._backfill_keeps_a_concurrent_registration(legacy=True)

    def test_missing_registry_line_merges_a_registry_published_while_it_waited(self) -> None:
        self._backfill_keeps_a_concurrent_registration(legacy=False)

    def _backfill_keeps_a_concurrent_registration(self, *, legacy: bool) -> None:
        """A paused baseline enrollment must union the registries it finds under the lock."""
        import threading
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        manifest = store.gen_dir("g0001") / "manifest.json"
        if legacy:
            _strip_to_baseline(store, "g0001")
            self.assertNotIn("content_sha256", manifest.read_text(encoding="utf-8"))
        else:
            body = json.loads(manifest.read_text(encoding="utf-8"))
            self.assertEqual(body.get("digest_format"), "sha256-v1")
            self.assertTrue(body.get("content_sha256"))
            for name in (".sha256-enrolled", ".digest-format"):
                (store.generations_dir / name).unlink()
        entered = threading.Event()
        release = threading.Event()
        outcome: dict[str, BaseException | None] = {"error": None}
        real_admit = Store._admit_lines

        def pause(paused, gen_id, mutate):
            if gen_id == "g0001":
                entered.set()
                if not release.wait(30):
                    raise StoreError("preview commit did not finish")
            return real_admit(paused, gen_id, mutate)

        def roll_back() -> None:
            try:
                with patch.object(Store, "_admit_lines", pause):
                    store.rollback("g0001")
            except BaseException as exc:
                outcome["error"] = exc
            finally:
                entered.set()

        worker = threading.Thread(target=roll_back, daemon=True)
        worker.start()
        self.assertTrue(entered.wait(30))
        try:
            other = open_store(store.root, SURF)
            published = other.commit(
                "g0001",
                dict(tree, **{"guardrails.md": "preview\n"}),
                ref="preview",
            )
            self.assertEqual(published.id, "g0002")
            for name in (".sha256-enrolled", ".digest-format"):
                self.assertEqual(
                    (store.generations_dir / name).read_text(encoding="utf-8"),
                    "g0002\n",
                )
        finally:
            release.set()
        worker.join(30)
        self.assertFalse(worker.is_alive())
        self.assertIsNone(outcome["error"])
        for name in (".sha256-enrolled", ".digest-format"):
            self.assertEqual(
                (store.generations_dir / name).read_text(encoding="utf-8"),
                "g0001\ng0002\n",
            )
        self._assert_refs_reopen(store, {"stable": "g0001", "preview": "g0002"})

    def test_a_registry_reread_failure_leaves_manifest_and_permissions(self) -> None:
        """The snapshot read fails before a manifest, mode, or registry write."""
        import errno
        import stat
        from unittest.mock import patch

        real_open = Path.open
        cases = (
            "legacy-rollback",
            "legacy-recover",
            "stamped-rollback",
            "stamped-set-ref",
        )
        for case in cases:
            for name in (".sha256-enrolled", ".digest-format"):
                for error_type in (PermissionError, OSError):
                    with self.subTest(case=case, name=name, error=error_type.__name__):
                        store = self._fresh_store()
                        tree = base_tree()
                        store.init(tree=tree)
                        store.set_ref("stable", "g0001", by="init", reason="first generation")
                        directory = store.gen_dir("g0001")
                        manifest = directory / "manifest.json"
                        if case.startswith("legacy"):
                            _strip_to_baseline(store, "g0001")
                        else:
                            for registry_name in (".sha256-enrolled", ".digest-format"):
                                (store.generations_dir / registry_name).unlink()
                            manifest.chmod(0o644)
                        pointer = (store.refs_dir / "stable.json").read_bytes()
                        journal = (store.refs_dir / "stable.journal").read_bytes()
                        manifest_bytes = manifest.read_bytes()
                        manifest_mode = stat.S_IMODE(manifest.stat().st_mode)
                        directory_mode = stat.S_IMODE(directory.stat().st_mode)
                        mark = store.generations_dir / ".g0001.directory-mode"
                        self.assertFalse(mark.exists())
                        reads = {"n": 0}

                        def counting_open(
                            path,
                            mode="r",
                            *args,
                            _name=name,
                            _error=error_type,
                            _reads=reads,
                            **kwargs,
                        ):
                            text_mode = mode if isinstance(mode, str) else ""
                            reading = (
                                "r" in text_mode
                                and "w" not in text_mode
                                and "+" not in text_mode
                            )
                            if path.name == _name and reading:
                                _reads["n"] += 1
                                if _reads["n"] == 2:
                                    if _error is OSError:
                                        raise OSError(errno.EIO, "registry unreadable")
                                    raise _error("registry unreadable")
                            return real_open(path, mode, *args, **kwargs)

                        def run() -> None:
                            if case == "legacy-recover":
                                store.recover_ref("stable")
                            elif case == "stamped-set-ref":
                                store.set_ref("stable", "g0001", by="promote", reason="again")
                            else:
                                store.rollback("g0001")

                        with patch("rsi.store.Path.open", counting_open):
                            with self.assertRaises(StoreError) as ctx:
                                run()
                            self.assertIn("could not be read", str(ctx.exception))
                        self.assertEqual(reads["n"], 2)
                        self.assertEqual(manifest.read_bytes(), manifest_bytes)
                        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), manifest_mode)
                        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), directory_mode)
                        self.assertFalse(mark.exists())
                        for registry_name in (".sha256-enrolled", ".digest-format"):
                            self.assertFalse((store.generations_dir / registry_name).exists())
                        self.assertEqual((store.refs_dir / "stable.json").read_bytes(), pointer)
                        self.assertEqual((store.refs_dir / "stable.journal").read_bytes(), journal)
                        if case == "legacy-recover":
                            restored = store.recover_ref("stable")
                        elif case == "stamped-set-ref":
                            restored = store.set_ref(
                                "stable", "g0001", by="promote", reason="retry"
                            )
                        else:
                            restored = store.rollback("g0001")
                        self.assertEqual(restored.generation, "g0001")
                        self.assertEqual(store.current("stable").id, "g0001")
                        for registry_name in (".sha256-enrolled", ".digest-format"):
                            self.assertIn(
                                "g0001",
                                (store.generations_dir / registry_name).read_text(
                                    encoding="utf-8"
                                ),
                            )

    def test_same_generation_cleanup_waits_until_the_publish_writes_its_journal(self) -> None:
        """Deleting g0002 waits while another ref holds that generation's publish lock."""
        import threading
        import time
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        stable_entered = threading.Event()
        stable_release = threading.Event()
        preview_paused = threading.Event()
        preview_release = threading.Event()
        outcome: dict[str, BaseException | None] = {"error": None}
        holder: dict[str, object] = {}
        real_intact = Store._require_intact
        real_publish = Store._publish_pointer

        def pause_intact(paused, gen_id, enrolled=None, registered=None):
            if gen_id == "g0002" and threading.current_thread() is worker:
                stable_entered.set()
                if not stable_release.wait(30):
                    raise StoreError("preview did not reach the journal")
                raise StoreError("g0002 manifest is not read-only; refusing the pointer")
            return real_intact(paused, gen_id, enrolled, registered)

        def pause_publish(paused, name, ref):
            if name == "preview":
                preview_paused.set()
                if not preview_release.wait(30):
                    raise StoreError("cleanup did not leave the publish window")
            return real_publish(paused, name, ref)

        def publish_stable() -> None:
            try:
                with patch.object(Store, "_require_intact", pause_intact):
                    store.commit(
                        "g0001",
                        dict(tree, **{"guardrails.md": "stable-fail\n"}),
                        ref="stable",
                    )
            except BaseException as exc:
                outcome["error"] = exc
            finally:
                stable_entered.set()

        def publish_preview() -> None:
            try:
                other = open_store(store.root, SURF)
                other.set_ref("preview", "g0002", by="promote", reason="same generation")
                holder["ok"] = other.current("preview").id
            except BaseException as exc:
                holder["error"] = exc

        worker = threading.Thread(target=publish_stable, daemon=True)
        preview = threading.Thread(target=publish_preview, daemon=True)
        worker.start()
        self.assertTrue(stable_entered.wait(30))
        try:
            with patch.object(Store, "_publish_pointer", pause_publish):
                preview.start()
                self.assertTrue(preview_paused.wait(30))
                journal = store.refs_dir / "preview.journal"
                self.assertFalse(journal.exists())
                stable_release.set()
                deadline = time.time() + 0.5
                while time.time() < deadline:
                    self.assertTrue(store.gen_dir("g0002").is_dir())
                    self.assertFalse(journal.exists())
                    time.sleep(0.05)
                preview_release.set()
                preview.join(30)
            self.assertFalse(preview.is_alive())
            self.assertNotIn("error", holder)
            self.assertEqual(holder.get("ok"), "g0002")
        finally:
            stable_release.set()
            preview_release.set()
            worker.join(30)
            if preview.is_alive():
                preview.join(5)
        self.assertFalse(worker.is_alive())
        self.assertFalse(preview.is_alive())
        self.assertIsInstance(outcome["error"], StoreError)
        self.assertIn("not read-only", str(outcome["error"]))
        self._assert_refs_reopen(store, {"stable": "g0001", "preview": "g0002"})

    def test_same_generation_cleanup_waits_across_processes(self) -> None:
        """A second process cannot remove g0002 while this process holds its publish lock."""
        import threading
        import time
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        ready = store.root.parent / "same-ready"
        release = store.root.parent / "same-release"
        ctx = multiprocessing.get_context("fork")
        queue = ctx.Queue()
        proc = ctx.Process(
            target=_failing_stable_while_preview_runs,
            args=(str(store.root), str(ready), str(release), queue),
        )
        proc.start()
        deadline = time.time() + 30
        while not ready.is_file() and time.time() < deadline and proc.is_alive():
            time.sleep(0.05)
        preview_paused = threading.Event()
        preview_release = threading.Event()
        holder: dict[str, object] = {}
        real_publish = Store._publish_pointer

        def pause_publish(paused, name, ref):
            if name == "preview":
                preview_paused.set()
                if not preview_release.wait(30):
                    raise StoreError("cleanup did not leave the publish window")
            return real_publish(paused, name, ref)

        def publish_preview() -> None:
            try:
                other = open_store(store.root, SURF)
                other.set_ref("preview", "g0002", by="promote", reason="same generation")
                holder["ok"] = other.current("preview").id
            except BaseException as exc:
                holder["error"] = exc

        preview = threading.Thread(target=publish_preview, daemon=True)
        timed_out = False
        try:
            self.assertTrue(ready.is_file())
            with patch.object(Store, "_publish_pointer", pause_publish):
                preview.start()
                self.assertTrue(preview_paused.wait(30))
                journal = store.refs_dir / "preview.journal"
                self.assertFalse(journal.exists())
                release.write_text("go", encoding="utf-8")
                window = time.time() + 0.5
                while time.time() < window:
                    self.assertTrue(store.gen_dir("g0002").is_dir())
                    self.assertFalse(journal.exists())
                    time.sleep(0.05)
                preview_release.set()
                preview.join(30)
            self.assertFalse(preview.is_alive())
            self.assertNotIn("error", holder)
            self.assertEqual(holder.get("ok"), "g0002")
        finally:
            preview_release.set()
            release.write_text("go", encoding="utf-8")
            if preview.is_alive():
                preview.join(5)
            proc.join(30)
            if proc.is_alive():
                proc.terminate()
                proc.join(5)
                timed_out = True
        if timed_out:
            self.fail("paused cleanup did not finish")
        result = queue.get(timeout=5)
        self.assertIn("StoreError", result)
        self.assertIn("not read-only", result)
        self.assertEqual(proc.exitcode, 0)
        self._assert_refs_reopen(store, {"stable": "g0001", "preview": "g0002"})

    def test_cleanup_that_finishes_first_refuses_before_the_journal(self) -> None:
        """Once g0002 is gone, a later publish fails before it writes a journal."""
        import threading
        import time
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        enrolled_bytes = (store.generations_dir / ".sha256-enrolled").read_bytes()
        registry_bytes = (store.generations_dir / ".digest-format").read_bytes()
        holding = threading.Event()
        release_cleanup = threading.Event()
        outcome: dict[str, BaseException | None] = {"error": None}
        holder: dict[str, object] = {}
        published: list[str] = []
        real_intact = Store._require_intact
        real_retract = Store._retract_generation
        real_publish = Store._publish_pointer

        def fail_check(paused, gen_id, enrolled=None, registered=None):
            if gen_id == "g0002" and threading.current_thread() is worker:
                raise StoreError("g0002 manifest is not read-only; refusing the pointer")
            return real_intact(paused, gen_id, enrolled, registered)

        def pause_retract(paused, gen_id):
            if gen_id == "g0002" and threading.current_thread() is worker:
                holding.set()
                if not release_cleanup.wait(30):
                    raise StoreError("later publish did not arrive")
            return real_retract(paused, gen_id)

        def spy_publish(paused, name, ref):
            published.append(name)
            return real_publish(paused, name, ref)

        def publish_stable() -> None:
            try:
                with patch.object(Store, "_require_intact", fail_check), patch.object(
                    Store, "_retract_generation", pause_retract
                ):
                    store.commit(
                        "g0001",
                        dict(tree, **{"guardrails.md": "stable-fail\n"}),
                        ref="stable",
                    )
            except BaseException as exc:
                outcome["error"] = exc
            finally:
                holding.set()

        def publish_preview() -> None:
            try:
                other = open_store(store.root, SURF)
                other.set_ref("preview", "g0002", by="promote", reason="after cleanup")
            except BaseException as exc:
                holder["error"] = exc
            else:
                holder["ok"] = True

        worker = threading.Thread(target=publish_stable, daemon=True)
        preview = threading.Thread(target=publish_preview, daemon=True)
        worker.start()
        self.assertTrue(holding.wait(30))
        try:
            with patch.object(Store, "_publish_pointer", spy_publish):
                preview.start()
                window = time.time() + 0.5
                while time.time() < window:
                    self.assertTrue(preview.is_alive())
                    self.assertFalse((store.refs_dir / "preview.journal").exists())
                    self.assertTrue(store.gen_dir("g0002").is_dir())
                    time.sleep(0.05)
                release_cleanup.set()
                preview.join(30)
            self.assertFalse(preview.is_alive())
            self.assertNotIn("ok", holder)
            self.assertIsInstance(holder.get("error"), StoreError)
            self.assertIn("no generation", str(holder["error"]))
            self.assertNotIn("preview", published)
        finally:
            release_cleanup.set()
            worker.join(30)
            if preview.is_alive():
                preview.join(5)
        self.assertFalse(worker.is_alive())
        self.assertFalse(preview.is_alive())
        self.assertIsInstance(outcome["error"], StoreError)
        self.assertIn("not read-only", str(outcome["error"]))
        self.assertFalse(store.gen_dir("g0002").exists())
        self.assertFalse((store.refs_dir / "preview.json").exists())
        self.assertFalse((store.refs_dir / "preview.journal").exists())
        self.assertEqual((store.generations_dir / ".sha256-enrolled").read_bytes(), enrolled_bytes)
        self.assertEqual((store.generations_dir / ".digest-format").read_bytes(), registry_bytes)
        reopened = open_store(store.root, SURF)
        self.assertEqual(reopened.current("stable").id, "g0001")

    def test_commit_opens_each_registry_once(self) -> None:
        """One read supplies both the id set and the rollback bytes."""
        import errno
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        edited = dict(tree, **{"guardrails.md": "v2\n"})
        counts = {".sha256-enrolled": 0, ".digest-format": 0}
        real_open = Path.open

        def counting_open(path, mode="r", *args, **kwargs):
            text_mode = mode if isinstance(mode, str) else ""
            reading = "r" in text_mode and "w" not in text_mode and "+" not in text_mode
            if path.name in counts and reading:
                counts[path.name] += 1
                if counts[path.name] == 2:
                    raise OSError(errno.EIO, "second registry read")
            return real_open(path, mode, *args, **kwargs)

        with patch("rsi.store.Path.open", counting_open):
            gen = store.commit("g0001", edited, ref="stable")
        self.assertEqual(gen.id, "g0002")
        self.assertEqual(counts, {".sha256-enrolled": 1, ".digest-format": 1})
        self.assertEqual(store.current("stable").id, "g0002")
        for name in (".sha256-enrolled", ".digest-format"):
            self.assertEqual(
                (store.generations_dir / name).read_text(encoding="utf-8"),
                "g0001\ng0002\n",
            )
        self._assert_refs_reopen(store, {"stable": "g0002"})

    def test_empty_registry_is_restored_as_empty_and_a_missing_one_stays_absent(self) -> None:
        import errno
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        enrolled = store.generations_dir / ".sha256-enrolled"
        registry = store.generations_dir / ".digest-format"
        enrolled.write_bytes(b"")
        registry.unlink()
        pointer = (store.refs_dir / "stable.json").read_bytes()
        journal = (store.refs_dir / "stable.journal").read_bytes()
        real_replace = os.replace

        def fail_format(src, dst, _real=real_replace):
            if Path(dst).name == ".digest-format":
                raise OSError(errno.EIO, "format replace failed")
            return _real(src, dst)

        with patch("rsi.store.os.replace", side_effect=fail_format):
            with self.assertRaises(OSError) as ctx:
                store.commit("g0001", dict(tree, **{"guardrails.md": "v2\n"}), ref="stable")
            self.assertEqual(ctx.exception.errno, errno.EIO)
        self.assertTrue(enrolled.is_file())
        self.assertEqual(enrolled.read_bytes(), b"")
        self.assertFalse(registry.exists())
        self.assertFalse(store.gen_dir("g0002").exists())
        self.assertTrue(store.gen_dir("g0001").is_dir())
        self.assertEqual((store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(store.current("stable").id, "g0001")
        reopened = open_store(store.root, SURF)
        self.assertEqual(reopened.current("stable").id, "g0001")

    def test_registry_rollback_eio_keeps_the_directory_and_both_tables(self) -> None:
        import errno
        import stat
        from unittest.mock import patch

        for target in (".sha256-enrolled", ".digest-format"):
            with self.subTest(target=target):
                store = self._fresh_store()
                tree = base_tree()
                store.init(tree=tree)
                store.set_ref("stable", "g0001", by="init", reason="first generation")
                pointer = (store.refs_dir / "stable.json").read_bytes()
                journal = (store.refs_dir / "stable.journal").read_bytes()
                directory = store.gen_dir("g0001")
                mode = stat.S_IMODE(directory.stat().st_mode)
                edited = dict(tree, **{"guardrails.md": "v2\n"})
                real_replace = os.replace
                counts = {"n": 0}

                def flaky(src, dst, _target=target, _counts=counts, _real=real_replace):
                    if Path(dst).name == _target:
                        _counts["n"] += 1
                        if _counts["n"] == 2:
                            raise OSError(errno.EIO, "registry rewrite failed")
                    return _real(src, dst)

                def fail_readonly(ignored, gen_id):
                    raise StoreError(f"{gen_id} manifest is not read-only; refusing the pointer")

                with patch("rsi.store.os.replace", side_effect=flaky), patch.object(
                    Store, "_require_manifest_readonly", fail_readonly
                ):
                    with self.assertRaises(StoreError) as ctx:
                        store.commit("g0001", edited, ref="stable")
                message = str(ctx.exception)
                self.assertIn("not read-only", message)
                self.assertIn("registry rollback failed", message)
                self.assertIn("the generation directory was kept", message)
                self.assertEqual(counts["n"], 3)
                self.assertTrue(store.gen_dir("g0002").is_dir())
                for name in (".sha256-enrolled", ".digest-format"):
                    text = (store.generations_dir / name).read_text(encoding="utf-8")
                    self.assertEqual(text, "g0001\ng0002\n")
                self.assertEqual((store.refs_dir / "stable.json").read_bytes(), pointer)
                self.assertEqual((store.refs_dir / "stable.journal").read_bytes(), journal)
                self.assertEqual(store.get_ref("stable").generation, "g0001")
                self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
                self._assert_registry_lines_have_directories(store)
                reopened = open_store(store.root, SURF)
                reopened.set_ref("preview", "g0002", by="promote", reason="kept")
                later = reopened.commit(
                    "g0001",
                    dict(tree, **{"guardrails.md": "v3\n"}),
                    ref="stable",
                )
                self.assertEqual(later.id, "g0003")
                self.assertTrue(reopened.gen_dir("g0001").is_dir())
                self.assertTrue(reopened.gen_dir("g0002").is_dir())
                self.assertEqual(reopened.get_ref("preview").generation, "g0002")
                self.assertEqual(reopened.get_ref("stable").generation, "g0003")
                for name in (".sha256-enrolled", ".digest-format"):
                    text = (reopened.generations_dir / name).read_text(encoding="utf-8")
                    self.assertEqual(text, "g0001\ng0002\ng0003\n")
                self._assert_registry_lines_have_directories(reopened)

    def test_recover_reuses_one_snapshot_when_the_current_tree_is_damaged(self) -> None:
        import errno
        import stat
        from unittest.mock import patch

        real_read = Path.read_bytes
        for name in (".sha256-enrolled", ".digest-format"):
            for error_type in (PermissionError, OSError):
                with self.subTest(name=name, error=error_type.__name__):
                    store = self._fresh_store()
                    tree = base_tree()
                    store.init(tree=tree)
                    store.set_ref("stable", "g0001", by="init", reason="first generation")
                    edited = dict(tree, **{"guardrails.md": "v2\n"})
                    store.commit("g0001", edited)
                    store.set_ref("stable", "g0002", by="promote", reason="journal")
                    journal_g2 = (store.refs_dir / "stable.journal").read_bytes()
                    store.set_ref("stable", "g0001", by="promote", reason="back")
                    (store.refs_dir / "stable.journal").write_bytes(journal_g2)
                    directory = store.gen_dir("g0001")
                    script = directory / "tree" / "scripts" / "summarize.py"
                    script.chmod(0o644)
                    script.write_text("print('tampered')\n", encoding="utf-8")
                    directory.chmod(0o755)
                    manifest = directory / "manifest.json"
                    manifest.chmod(0o644)
                    mark = store.generations_dir / ".g0001.directory-mode"
                    mark.write_text("0555\n", encoding="utf-8", newline="\n")
                    enrolled_bytes = (store.generations_dir / ".sha256-enrolled").read_bytes()
                    registry_bytes = (store.generations_dir / ".digest-format").read_bytes()
                    reads = {"n": 0}

                    def fail(
                        path,
                        *args,
                        _name=name,
                        _error=error_type,
                        _reads=reads,
                        **kwargs,
                    ):
                        if path.name == _name:
                            _reads["n"] += 1
                            if _reads["n"] == 2:
                                if _error is OSError:
                                    raise OSError(errno.EIO, "registry unreadable")
                                raise _error("registry unreadable")
                        return real_read(path, *args, **kwargs)

                    with patch("rsi.store.Path.read_bytes", fail):
                        restored = store.recover_ref("stable")
                    self.assertEqual(reads["n"], 1)
                    self.assertIsNotNone(restored)
                    self.assertEqual(restored.generation, "g0002")
                    self.assertEqual(store.get_ref("stable").generation, "g0002")
                    self.assertEqual(store.ref_path("stable").read_bytes(), journal_g2)
                    self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)
                    self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o644)
                    self.assertEqual(mark.read_bytes(), b"0555\n")
                    self.assertEqual(
                        (store.generations_dir / ".sha256-enrolled").read_bytes(), enrolled_bytes
                    )
                    self.assertEqual(
                        (store.generations_dir / ".digest-format").read_bytes(), registry_bytes
                    )

    def test_pointer_replace_failure_keeps_the_journal_and_live_refs(self) -> None:
        import errno
        from unittest.mock import patch

        store = self._fresh_store()
        tree = base_tree()
        store.init(tree=tree)
        store.set_ref("stable", "g0001", by="init", reason="first generation")
        store.set_ref("preview", "g0001", by="init", reason="preview")
        pointer = (store.refs_dir / "stable.json").read_bytes()
        preview = (store.refs_dir / "preview.json").read_bytes()
        edited = dict(tree, **{"guardrails.md": "v2\n"})
        real_replace = os.replace

        def fail_pointer(src, dst, _real=real_replace):
            if Path(dst).name == "stable.json":
                raise OSError(errno.EIO, "pointer replace failed")
            return _real(src, dst)

        with patch("rsi.store.os.replace", side_effect=fail_pointer):
            with self.assertRaises(OSError) as ctx:
                store.commit("g0001", edited, ref="stable")
            self.assertEqual(ctx.exception.errno, errno.EIO)
        self.assertTrue(store.gen_dir("g0001").is_dir())
        self.assertTrue(store.gen_dir("g0002").is_dir())
        for name in (".sha256-enrolled", ".digest-format"):
            text = (store.generations_dir / name).read_text(encoding="utf-8")
            self.assertEqual(text, "g0001\ng0002\n")
        self.assertEqual((store.refs_dir / "stable.json").read_bytes(), pointer)
        journal = (store.refs_dir / "stable.journal").read_bytes()
        self.assertIn("g0002", journal.decode("utf-8"))
        self.assertNotEqual(journal, pointer)
        self.assertEqual(store.get_ref("stable").generation, "g0001")
        self.assertEqual((store.refs_dir / "preview.json").read_bytes(), preview)
        self.assertEqual(store.get_ref("preview").generation, "g0001")
        self._assert_registry_lines_have_directories(store)
        later = store.commit("g0001", dict(tree, **{"guardrails.md": "v3\n"}), ref="stable")
        self.assertEqual(later.id, "g0003")
        self.assertEqual(store.get_ref("stable").generation, "g0003")
        self.assertEqual(store.get_ref("preview").generation, "g0001")
        self.assertTrue(store.gen_dir("g0001").is_dir())
        self.assertTrue(store.gen_dir("g0002").is_dir())
        self._assert_registry_lines_have_directories(store)

    def test_recover_ref_refuses_a_registry_read_before_changing_modes(self) -> None:
        import errno
        import stat
        from unittest.mock import patch

        real_read = Path.read_bytes
        for name in (".sha256-enrolled", ".digest-format"):
            for error_type in (PermissionError, OSError):
                with self.subTest(name=name, error=error_type.__name__):
                    store = self._fresh_store()
                    tree = base_tree()
                    store.init(tree=tree)
                    store.set_ref("stable", "g0001", by="init", reason="first generation")
                    directory = store.gen_dir("g0001")
                    manifest = directory / "manifest.json"
                    directory.chmod(0o755)
                    manifest.chmod(0o644)
                    mark = store.generations_dir / ".g0001.directory-mode"
                    mark.write_text("0555\n", encoding="utf-8", newline="\n")
                    pointer = (store.refs_dir / "stable.json").read_bytes()
                    journal = (store.refs_dir / "stable.journal").read_bytes()
                    reads = {"n": 0}

                    def fail(path, *args, _name=name, _error=error_type, **kwargs):
                        if path.name == _name:
                            reads["n"] += 1
                            if reads["n"] == 1:
                                if _error is OSError:
                                    raise OSError(errno.EIO, "registry unreadable")
                                raise _error("registry unreadable")
                        return real_read(path, *args, **kwargs)

                    with patch("rsi.store.Path.read_bytes", fail):
                        with self.assertRaises(StoreError) as recovered:
                            store.recover_ref("stable")
                        self.assertIn("could not be read", str(recovered.exception))
                    self.assertEqual(reads["n"], 1)
                    self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)
                    self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o644)
                    self.assertEqual(mark.read_bytes(), b"0555\n")
                    self.assertEqual((store.refs_dir / "stable.json").read_bytes(), pointer)
                    self.assertEqual((store.refs_dir / "stable.journal").read_bytes(), journal)
                    store.ref_path("stable").write_text("{", encoding="utf-8")
                    restored = store.recover_ref("stable")
                    self.assertIsNotNone(restored)
                    self.assertEqual(restored.generation, "g0001")
                    self.assertEqual(store.ref_path("stable").read_bytes(), journal)
                    self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o555)
                    self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o444)
                    self.assertFalse(mark.exists())

    def test_recover_ref_does_not_replace_stable_from_a_different_journal(self) -> None:
        import errno
        import stat
        from unittest.mock import patch

        real_read = Path.read_bytes
        for name in (".sha256-enrolled", ".digest-format"):
            for error_type in (PermissionError, OSError):
                with self.subTest(name=name, error=error_type.__name__):
                    store = self._fresh_store()
                    tree = base_tree()
                    store.init(tree=tree)
                    store.set_ref("stable", "g0001", by="init", reason="first generation")
                    edited = dict(tree, **{"guardrails.md": "v2\n"})
                    store.commit("g0001", edited)
                    store.set_ref("stable", "g0002", by="promote", reason="journal")
                    journal_g2 = (store.refs_dir / "stable.journal").read_bytes()
                    store.set_ref("stable", "g0001", by="promote", reason="back")
                    (store.refs_dir / "stable.journal").write_bytes(journal_g2)
                    pointer = (store.refs_dir / "stable.json").read_bytes()
                    self.assertNotEqual(pointer, journal_g2)
                    marks = {}
                    for gen_id in ("g0001", "g0002"):
                        directory = store.gen_dir(gen_id)
                        manifest = directory / "manifest.json"
                        directory.chmod(0o755)
                        manifest.chmod(0o644)
                        mark = store.generations_dir / f".{gen_id}.directory-mode"
                        mark.write_text("0555\n", encoding="utf-8", newline="\n")
                        marks[gen_id] = (directory, manifest, mark)
                    reads = {"n": 0}

                    def fail(path, *args, _name=name, _error=error_type, **kwargs):
                        if path.name == _name:
                            reads["n"] += 1
                            if reads["n"] == 1:
                                if _error is OSError:
                                    raise OSError(errno.EIO, "registry unreadable")
                                raise _error("registry unreadable")
                        return real_read(path, *args, **kwargs)

                    with patch("rsi.store.Path.read_bytes", fail):
                        with self.assertRaises(StoreError) as recovered:
                            store.recover_ref("stable")
                        self.assertIn("could not be read", str(recovered.exception))
                    self.assertEqual(reads["n"], 1)
                    self.assertEqual((store.refs_dir / "stable.json").read_bytes(), pointer)
                    self.assertEqual((store.refs_dir / "stable.journal").read_bytes(), journal_g2)
                    for gen_id, (directory, manifest, mark) in marks.items():
                        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)
                        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o644)
                        self.assertEqual(mark.read_bytes(), b"0555\n")
                    store.ref_path("stable").write_text("{", encoding="utf-8")
                    restored = store.recover_ref("stable")
                    self.assertIsNotNone(restored)
                    self.assertEqual(restored.generation, "g0002")
                    self.assertEqual(store.ref_path("stable").read_bytes(), journal_g2)
                    kept_dir, kept_manifest, kept_mark = marks["g0001"]
                    moved_dir, moved_manifest, moved_mark = marks["g0002"]
                    self.assertEqual(stat.S_IMODE(kept_dir.stat().st_mode), 0o755)
                    self.assertEqual(stat.S_IMODE(kept_manifest.stat().st_mode), 0o644)
                    self.assertEqual(kept_mark.read_bytes(), b"0555\n")
                    self.assertEqual(stat.S_IMODE(moved_dir.stat().st_mode), 0o555)
                    self.assertEqual(stat.S_IMODE(moved_manifest.stat().st_mode), 0o444)
                    self.assertFalse(moved_mark.exists())

    def test_directory_restore_failure_is_retried_after_reopen(self) -> None:
        import stat
        from unittest.mock import patch

        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        directory = self.store.gen_dir(gen.id)
        directory.chmod(0o555)
        _strip_to_baseline(self.store, gen.id)
        manifest = directory / "manifest.json"
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        mark = self.store.generations_dir / f".{gen.id}.directory-mode"
        real_chmod = os.chmod

        def fail_restore(path, mode):
            if Path(path).name == gen.id and stat.S_IMODE(mode) == 0o555:
                raise OSError("directory restore failed")
            return real_chmod(path, mode)

        with patch("rsi.store.os.chmod", side_effect=fail_restore):
            with self.assertRaises(StoreError) as first:
                self.store.rollback("g0001")
            self.assertIn("directory mode was not restored", str(first.exception))
            self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
            self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)
            self.assertEqual(mark.read_text(encoding="utf-8").strip(), "0555")
            self.assertFalse(enrolled.exists())
            reopened = open_store(self.store.root, SURF)
            with self.assertRaises(StoreError) as second:
                reopened.rollback("g0001")
            self.assertIn("directory mode was not restored", str(second.exception))
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o755)
        self.assertFalse(enrolled.exists())
        recorded: list[int] = []
        original = Store._enroll_sha256

        def spy(self, gen_id, current, *, fresh=False):
            recorded.append(stat.S_IMODE(self.gen_dir(gen_id).stat().st_mode))
            return original(self, gen_id, current, fresh=fresh)

        fresh = open_store(self.store.root, SURF)
        with patch.object(Store, "_enroll_sha256", spy):
            restored = fresh.rollback("g0001")
        self.assertEqual(restored.generation, "g0001")
        self.assertEqual(recorded, [0o555])
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o555)
        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o444)
        self.assertFalse(mark.exists())
        self.assertIn("g0001", enrolled.read_text(encoding="utf-8"))
        self.assertEqual(fresh.get("g0001").content_sha256, content_sha256(tree))

    def test_interrupted_backfill_can_be_retried(self) -> None:
        import stat
        from unittest.mock import patch

        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        directory = self.store.gen_dir(gen.id)
        mode = stat.S_IMODE(directory.stat().st_mode)
        _strip_to_baseline(self.store, gen.id)
        manifest = directory / "manifest.json"
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        registry = self.store.generations_dir / ".digest-format"
        real_replace = os.replace
        calls = {"n": 0}

        def flaky(src, dst):
            calls["n"] += 1
            if calls["n"] == 1:
                raise OSError("interrupted manifest replace")
            return real_replace(src, dst)

        with patch("rsi.store.os.replace", side_effect=flaky):
            with self.assertRaises(OSError):
                self.store.rollback("g0001")
            text = manifest.read_text(encoding="utf-8")
            self.assertNotIn("content_sha256", text)
            self.assertNotIn("digest_format", text)
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
            self.assertNotEqual(mode, 0o777)
            self.assertFalse(enrolled.exists())
            self.assertFalse(registry.exists())
            restored = self.store.rollback("g0001")
        self.assertEqual(restored.generation, "g0001")
        self.assertEqual(self.store.get("g0001").content_sha256, content_sha256(tree))
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
        self.assertNotEqual(stat.S_IMODE(directory.stat().st_mode), 0o777)
        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o444)
        self.assertIn("g0001", enrolled.read_text(encoding="utf-8"))
        self.assertIn('"digest_format": "sha256-v1"', manifest.read_text(encoding="utf-8"))
        self.assertIn("g0001", registry.read_text(encoding="utf-8"))

    def test_readonly_failure_does_not_publish_and_retry_repairs_it(self) -> None:
        import stat
        from unittest.mock import patch

        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        pointer = (self.store.refs_dir / "stable.json").read_bytes()
        journal = (self.store.refs_dir / "stable.journal").read_bytes()
        directory = self.store.gen_dir(gen.id)
        mode = stat.S_IMODE(directory.stat().st_mode)
        _strip_to_baseline(self.store, gen.id)
        manifest = directory / "manifest.json"
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        real_replace = os.replace
        real_chmod = os.chmod

        def loosen(src, dst):
            real_replace(src, dst)
            if Path(dst).name == "manifest.json":
                real_chmod(dst, 0o644)

        def refuse_manifest(path, chmod_mode):
            if Path(path).name == "manifest.json":
                raise OSError("chmod failed after replace")
            return real_chmod(path, chmod_mode)

        with patch("rsi.store.os.replace", side_effect=loosen), patch(
            "rsi.store.os.chmod", side_effect=refuse_manifest
        ):
            with self.assertRaises(StoreError) as ctx:
                self.store.rollback("g0001")
        self.assertIn("not read-only", str(ctx.exception))
        self.assertFalse(enrolled.exists())
        self.assertEqual((self.store.refs_dir / "stable.json").read_bytes(), pointer)
        self.assertEqual((self.store.refs_dir / "stable.journal").read_bytes(), journal)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o644)
        restored = self.store.rollback("g0001")
        self.assertEqual(restored.generation, "g0001")
        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o444)
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), mode)
        self.assertIn("g0001", enrolled.read_text(encoding="utf-8"))

    def test_a_readonly_directory_can_be_backfilled(self) -> None:
        import stat
        from unittest.mock import patch

        tree = base_tree()
        gen = self.store.init(tree=tree)
        self.store.set_ref("stable", gen.id, by="init", reason="first generation")
        directory = self.store.gen_dir(gen.id)
        directory.chmod(0o555)
        _strip_to_baseline(self.store, gen.id)
        manifest = directory / "manifest.json"
        enrolled = self.store.generations_dir / ".sha256-enrolled"
        real_replace = os.replace

        def fail_once(src, dst):
            raise OSError("interrupted manifest replace")

        with patch("rsi.store.os.replace", side_effect=fail_once):
            with self.assertRaises(OSError):
                self.store.rollback("g0001")
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o555)
        self.assertNotIn("content_sha256", manifest.read_text(encoding="utf-8"))
        self.assertFalse(enrolled.exists())
        restored = self.store.rollback("g0001")
        self.assertEqual(restored.generation, "g0001")
        self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o555)
        self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o444)
        self.assertEqual(self.store.get("g0001").content_sha256, content_sha256(tree))
        self.assertIn("g0001", enrolled.read_text(encoding="utf-8"))

    def test_concurrent_ensure_ready_publishes_one_base(self) -> None:
        import threading

        from rsi.store import ensure_ready

        root = self.root.parent / "ready-race"
        errors: list[str] = []

        def open_one() -> None:
            try:
                ensure_ready(root, SURF)
            except Exception as exc:
                errors.append(type(exc).__name__ + ": " + str(exc))

        threads = [threading.Thread(target=open_one) for _ in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertEqual(errors, [])
        self.assertEqual([thread.is_alive() for thread in threads], [False, False, False, False])
        opened = open_store(root, SURF)
        self.assertEqual(opened.current().id, "g0001")
        self.assertEqual([item.id for item in opened.generations()], ["g0001"])
        self.assertEqual(opened.current().content_sha256, content_sha256(opened.tree_of("g0001")))

    def test_concurrent_rollback_leaves_a_readable_pointer(self) -> None:
        self.store.init(tree=base_tree())
        self.store.set_ref("stable", "g0001", by="init")
        self.store.commit("g0001", dict(base_tree(), **{"guardrails.md": "v2\n"}), ref="stable")
        self.assertEqual(self.store.current().id, "g0002")
        ctx = multiprocessing.get_context("fork")
        queue = ctx.Queue()
        procs = [ctx.Process(target=_rollback_child, args=(str(self.store.root), queue)) for _ in range(2)]
        for proc in procs:
            proc.start()
        for proc in procs:
            proc.join(60)
        results = sorted(queue.get(timeout=5) for _ in procs)
        self.assertEqual([proc.exitcode for proc in procs], [0, 0], results)
        self.assertEqual(results, ["g0001", "g0001"])
        reopened = open_store(self.store.root, SURF)
        self.assertEqual(reopened.current().id, "g0001")
        self.assertEqual(reopened.current().content_hash, content_hash(base_tree()))

    def test_invalid_ref_name_is_refused(self):
        self.store.init(tree=base_tree())
        for bad in ("../escape", "Stable", "", "a" * 40):
            with self.subTest(bad=bad):
                with self.assertRaises(StoreError):
                    self.store.set_ref(bad, "g0001")

    def test_an_illegal_generation_id_does_not_create_a_lock_file(self) -> None:
        """A rejected id is checked before either lock, on a ref that has no lock file."""

        def files_under(root: Path) -> dict[str, bytes]:
            found: dict[str, bytes] = {}
            if not root.is_dir():
                return found
            for path in root.rglob("*"):
                if path.is_file():
                    found[path.relative_to(root).as_posix()] = path.read_bytes()
            return found

        bad_ids = (
            "not-an-id",
            "../g0001",
            "g" + "1" * 300,
            "g0001\n",
            "g0001\r\n",
        )
        for bad in bad_ids:
            for op in ("set_ref", "rollback"):
                with self.subTest(op=op, bad=bad[:24]):
                    store = self._fresh_store()
                    store.init(tree=base_tree())
                    store.set_ref("stable", "g0001", by="init", reason="first generation")
                    self.assertFalse((store.refs_dir / "preview.lock").exists())
                    before_refs = files_under(store.refs_dir)
                    before_gens = files_under(store.generations_dir)
                    with self.assertRaises(StoreError) as caught:
                        if op == "set_ref":
                            store.set_ref("preview", bad, by="promote", reason="bad id")
                        else:
                            store.rollback(bad, name="preview")
                    self.assertIn("not a generation id", str(caught.exception))
                    self.assertNotIsInstance(caught.exception.__cause__, OSError)
                    self.assertEqual(files_under(store.refs_dir), before_refs)
                    self.assertEqual(files_under(store.generations_dir), before_gens)
                    self.assertNotIn("preview.lock", files_under(store.refs_dir))

    def test_ref_write_is_atomic(self):
        self.store.init(tree=base_tree())
        self.store.set_ref("stable", "g0001")
        t2 = dict(base_tree(), **{"guardrails.md": "v2\n"})
        self.store.commit("g0001", t2)
        for i in range(5):
            self.store.set_ref("stable", "g0002" if i % 2 else "g0001")
            ref = json.loads((self.root / "refs" / "stable.json").read_text())
            self.assertIn(ref["generation"], {"g0001", "g0002"})
        leftovers = [p.name for p in (self.root / "refs").iterdir() if p.name.endswith(".tmp")]
        self.assertEqual(leftovers, [])

    # -- materialise / swap ----------------------------------------------------

    def test_materialise_roundtrips_a_tree(self):
        tree = base_tree()
        self.store.init(tree=tree)
        dest = Path(tempfile.mkdtemp()) / "harness"
        self.store.materialise("g0001", dest)
        from harness2.core import tree as ht

        self.assertEqual(ht.read_tree(SURF, dest), tree)

    def test_swap_replaces_content_without_leaving_staging_dirs(self):
        self.store.init(tree=base_tree())
        t2 = dict(base_tree(), **{"scripts/summarize.py": "print('v2')\n"})
        self.store.commit("g0001", t2)

        dest = Path(tempfile.mkdtemp()) / "harness"
        self.store.swap("g0001", dest)
        self.assertIn("print('base')", (dest / "scripts" / "summarize.py").read_text())
        self.store.swap("g0002", dest)
        self.assertIn("print('v2')", (dest / "scripts" / "summarize.py").read_text())
        leftovers = [p.name for p in dest.parent.iterdir() if p.name.startswith(".")]
        self.assertEqual(leftovers, [])

    # -- verify ----------------------------------------------------------------

    def test_verify_clean_store_reports_nothing(self):
        self.store.init(tree=base_tree())
        t2 = dict(base_tree(), **{"guardrails.md": "v2\n"})
        self.store.commit("g0001", t2)
        self.store.set_ref("stable", "g0002")
        self.assertEqual(self.store.verify(), [])

    def test_verify_catches_a_tampered_generation(self):
        self.store.init(tree=base_tree())
        make_writable(self.store.tree_dir("g0001"))
        p = self.store.tree_dir("g0001") / "guardrails.md"
        p.write_text("tampered\n")
        problems = self.store.verify()
        self.assertTrue(any("was modified after it was written" in x for x in problems), problems)

    def test_verify_catches_a_dangling_ref(self):
        self.store.init(tree=base_tree())
        self.store.set_ref("stable", "g0001")
        mpath = self.store.gen_dir("g0001") / "manifest.json"
        make_writable(mpath)
        mpath.unlink()
        self.assertTrue(any("missing generation" in x for x in self.store.verify()))

    # -- cross-process writes --------------------------------------------------

    def test_a_second_store_does_not_reuse_an_id(self):
        """The id index is cached per store, so a second writer must not collide.

        This is the failure a cache invites: process A writes g0002 and remembers
        "top is 2"; process B, which listed earlier, would then also pick g0002.
        """
        self.store.init(tree=base_tree())
        first = self.store.commit("g0001", dict(base_tree(), **{"guardrails.md": "a\n"}))
        self.assertEqual(first.id, "g0002")

        # Another process, opened before that write, commits its own tree.
        other = open_store(self.root, SURF)
        second = other.commit("g0001", dict(base_tree(), **{"guardrails.md": "b\n"}))
        self.assertEqual(second.id, "g0003")

    def test_a_second_store_does_not_rewrite_existing_content(self):
        """The duplicate-content rule must survive the hash cache.

        The parent has to differ from the duplicate, or the cheaper "identical to
        parent" check fires first and the content index is never consulted.
        """
        self.store.init(tree=base_tree())
        original = dict(base_tree(), **{"guardrails.md": "a\n"})
        self.store.commit("g0001", original)
        self.store.commit("g0002", dict(base_tree(), **{"guardrails.md": "b\n"}))

        other = open_store(self.root, SURF)
        with self.assertRaises(StoreError) as ctx:
            other.commit("g0003", original)
        self.assertIn("already generation", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
