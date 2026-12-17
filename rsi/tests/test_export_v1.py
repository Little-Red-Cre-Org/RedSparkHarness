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

"""The product export matches the public protocol vectors and refuses the internal record."""

from __future__ import annotations

import hashlib
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from rsi.contracts import canonical, rsh_session_policy_ok
from rsi.export_v1 import (
    POLICY_FIELDS,
    RESTRICTED_EXPERIENCE,
    RESTRICTED_POLICY,
    ExportError,
    ExportTrust,
    StrictJsonError,
    new_export_key,
    parse_strict_json,
    refuse_internal_document,
    require_policy_bundle,
    verify_store,
    write_policy_export,
    write_restricted_test_export,
    write_revocation,
)
from rsi.trials import Trust

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "protocol-v1"
CREATED = "2026-12-16T12:20:00Z"


def _trust(
    root: Path,
    scratch: Path,
    *,
    pem: str,
    production: bool = False,
    key_id: str = "signer-restricted-export",
) -> ExportTrust:
    workspace = scratch / "workspace"
    research = scratch / "research"
    workspace.mkdir(exist_ok=True)
    research.mkdir(exist_ok=True)
    return ExportTrust(
        root=root,
        workspace=workspace,
        research_store=research,
        production=production,
        public_pem=pem,
        key_id=key_id,
    )


class ExportV1Tests(unittest.TestCase):
    def test_canonical_vector_matches_the_public_fixture(self) -> None:
        vector = json.loads((FIXTURES / "positive" / "canonical-vector.json").read_text(encoding="utf-8"))
        spelled = canonical(vector["input"])
        self.assertEqual(spelled, vector["canonical"])
        self.assertEqual(hashlib.sha256(spelled.encode("utf-8")).hexdigest(), vector["sha256"])

    def test_committed_restricted_sample_verifies(self) -> None:
        root = FIXTURES / "restricted-export"
        found = verify_store(root / "store", root / "signer.pub.json")
        self.assertEqual(found["generation"], "g0001")
        self.assertEqual(found["revision"], 1)
        public = (root / "signer.pub.json").read_text(encoding="utf-8")
        self.assertNotIn("PRIVATE KEY", public)

    def test_public_positive_store_verifies(self) -> None:
        found = verify_store(
            FIXTURES / "positive" / "store",
            FIXTURES / "public-keys" / "signer-test-1.pub.json",
        )
        expected = json.loads((FIXTURES / "positive" / "expected-digests.json").read_text(encoding="utf-8"))
        self.assertEqual(found["generation"], "g0001")
        self.assertEqual(found["manifestDigest"], expected["g0001"]["manifestDigest"])
        self.assertEqual(found["policyDigest"], expected["g0001"]["policyDigest"])
        g0002 = json.loads(
            (FIXTURES / "positive" / "store" / "generations" / "g0002" / "manifest.v1.json").read_text(
                encoding="utf-8"
            )
        )
        self.assertEqual(g0002["manifestDigest"], expected["g0002"]["manifestDigest"])

    def test_public_negative_vectors_are_refused(self) -> None:
        anomalies = FIXTURES / "negative" / "parser-anomalies"
        for path in sorted(anomalies.iterdir()):
            with self.subTest(path=path.name):
                with self.assertRaises(StrictJsonError):
                    parse_strict_json(path.read_bytes(), ascii_keys=True)
        key = FIXTURES / "public-keys" / "signer-test-1.pub.json"
        for name in ("bad-signature", "disallowed-field", "legacy-unsigned"):
            with self.subTest(store=name):
                with self.assertRaises(ExportError):
                    verify_store(FIXTURES / "negative" / name / "store", key)

    def test_internal_records_are_not_a_product_export(self) -> None:
        internal = {"contract": "GenerationManifest", "payload_kind": "policy-bundle", "version": 1}
        self.assertFalse(rsh_session_policy_ok(internal))
        self.assertIn("研究筛选", rsh_session_policy_ok.__doc__ or "")
        compatibility = (
            Path(__file__).resolve().parents[1] / "contracts" / "v1" / "COMPATIBILITY.md"
        ).read_text(encoding="utf-8")
        self.assertIn("研究筛选", compatibility)
        self.assertIn("与 P1 导出互验相互隔离", compatibility)
        with self.assertRaises(ExportError):
            refuse_internal_document(internal)
        with self.assertRaises(ExportError):
            require_policy_bundle("harness-tree")

    def test_restricted_export_round_trips_without_a_private_key(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        trust = Trust.open(root / "trust")
        secret = (trust.root / "orchestrator.key").read_bytes()
        result = write_restricted_test_export(
            root / "export",
            research_store=root / "research",
            workspace=root / "workspace",
        )
        public = Path(result["publicKey"])
        self.assertTrue(public.is_file())
        self.assertNotIn("PRIVATE KEY", public.read_text(encoding="utf-8"))
        found = verify_store(Path(result["store"]), public)
        self.assertEqual(found["generation"], "g0001")
        self.assertEqual(found["revision"], 1)
        for path in Path(result["store"]).rglob("*"):
            if path.is_file():
                blob = path.read_bytes()
                self.assertNotIn(secret, blob)
                self.assertNotIn(b"PRIVATE KEY", blob)
                self.assertNotIn(b"orchestrator.key", blob)
        self.assertFalse((Path(result["store"]) / "generations" / "g0001" / "evidence").exists())

    def test_export_refuses_the_research_store_and_a_symlink(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        research = root / "research"
        research.mkdir()
        with self.assertRaises(ExportError) as missing:
            write_restricted_test_export(root / "export", research_store=research)
        self.assertIn("workspace", str(missing.exception))
        workspace = root / "workspace"
        workspace.mkdir()
        with self.assertRaises(ExportError):
            write_restricted_test_export(
                research / "inside", research_store=research, workspace=workspace
            )
        real = root / "real"
        real.mkdir()
        link = root / "link"
        link.symlink_to(real, target_is_directory=True)
        with self.assertRaises(ExportError):
            write_restricted_test_export(link, workspace=workspace)

    def test_revision_replay_and_revocation_are_refused(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        common = dict(
            private_key=private,
            key_id="signer-restricted-export",
            public_pem=pem,
            workspace_id="ws-restricted-test",
            policy=RESTRICTED_POLICY,
            experience=RESTRICTED_EXPERIENCE,
            allowed_fields=list(POLICY_FIELDS),
            created_at=CREATED,
            reason="restricted test",
            trust=_trust(root, Path(tmp.name), pem=pem),
        )
        write_policy_export(root, generation_id="g0001", revision=1, **common)
        with self.assertRaises(ExportError):
            write_policy_export(root, generation_id="g0002", revision=1, **common)
        public = Path(tmp.name) / "signer.pub.json"
        public.write_text(
            json.dumps({"keyId": "signer-restricted-export", "algorithm": "ed25519", "publicKeyPem": pem}) + "\n",
            encoding="utf-8",
        )
        write_revocation(
            root,
            private_key=private,
            key_id="signer-restricted-export",
            public_pem=pem,
            workspace_id="ws-restricted-test",
            revision=1,
            updated_at=CREATED,
            revoked_generations=["g0001"],
            revoked_manifest_digests=[],
            reason="withdraw the test generation",
        )
        with self.assertRaises(ExportError):
            verify_store(root, public)
        with self.assertRaises(ExportError):
            write_revocation(
                root,
                private_key=private,
                key_id="signer-restricted-export",
                public_pem=pem,
                workspace_id="ws-restricted-test",
                revision=2,
                updated_at=CREATED,
                revoked_generations=[],
                revoked_manifest_digests=[],
                reason="drop the previous revocation",
            )

    def _export(self, root: Path, private, pem: str, generation: str, revision: int) -> None:
        write_policy_export(
            root,
            private_key=private,
            key_id="signer-restricted-export",
            public_pem=pem,
            workspace_id="ws-restricted-test",
            policy=RESTRICTED_POLICY,
            experience=RESTRICTED_EXPERIENCE,
            allowed_fields=list(POLICY_FIELDS),
            created_at=CREATED,
            reason="restricted test",
            generation_id=generation,
            revision=revision,
            trust=_trust(root, root.parent, pem=pem),
        )

    def test_failed_publish_removes_an_unpublished_generation(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        stable = (root / "refs" / "stable.json").read_bytes()
        from rsi import export_v1 as export_mod

        original = export_mod._atomic_bytes

        def boom(path: Path, data: bytes) -> None:
            if path.name == "manifest.v1.json":
                raise ExportError("manifest write failed")
            original(path, data)

        with patch("rsi.export_v1._atomic_bytes", side_effect=boom):
            with self.assertRaises(ExportError) as failed:
                self._export(root, private, pem, "g0002", 2)
        self.assertIn("manifest write failed", str(failed.exception))
        self.assertFalse((root / "generations" / "g0002").exists())
        self.assertEqual((root / "refs" / "stable.json").read_bytes(), stable)
        self.assertTrue((root / "generations" / "g0001" / "manifest.v1.json").is_file())

    def test_concurrent_publish_keeps_one_revision(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        errors: list[str] = []

        def publish(generation: str) -> None:
            try:
                self._export(root, private, pem, generation, 2)
            except ExportError as exc:
                errors.append(str(exc))

        threads = [
            threading.Thread(target=publish, args=("g0002",)),
            threading.Thread(target=publish, args=("g0003",)),
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertEqual([thread.is_alive() for thread in threads], [False, False])
        present = [
            name
            for name in ("g0002", "g0003")
            if (root / "generations" / name).is_dir()
        ]
        self.assertEqual(present, [json.loads((root / "refs" / "stable.json").read_text(encoding="utf-8"))["generation"]])
        self.assertEqual(len(errors), 1)
        self.assertIn("does not advance", errors[0])
        self.assertEqual(len(present), 1)

    def test_publish_refuses_a_revoked_signer(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        stable = (root / "refs" / "stable.json").read_bytes()
        write_revocation(
            root,
            private_key=private,
            key_id="signer-restricted-export",
            public_pem=pem,
            workspace_id="ws-restricted-test",
            revision=1,
            updated_at=CREATED,
            revoked_generations=[],
            revoked_manifest_digests=[],
            revoked_signer_key_ids=["signer-restricted-export"],
            reason="retire the signer",
        )
        with self.assertRaises(ExportError) as refused:
            self._export(root, private, pem, "g0002", 2)
        self.assertIn("signing key is revoked", str(refused.exception))
        self.assertFalse((root / "generations" / "g0002").exists())
        self.assertEqual((root / "refs" / "stable.json").read_bytes(), stable)

    def test_experience_entries_match_loader_bounds(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        public = Path(tmp.name) / "signer.pub.json"
        public.write_text(
            json.dumps(
                {"keyId": "signer-restricted-export", "algorithm": "ed25519", "publicKeyPem": pem}
            )
            + "\n",
            encoding="utf-8",
        )
        mark = "🙂"
        self.assertEqual(len(mark), 1)
        accepted = {
            "schemaVersion": 1,
            "summary": "",
            "entries": [
                {
                    "id": mark * 128,
                    "title": "t" * 256,
                    "summary": "s" * 2048,
                    "sourceGenerationId": "g0001",
                }
            ],
        }
        write_policy_export(
            root,
            private_key=private,
            key_id="signer-restricted-export",
            public_pem=pem,
            workspace_id="ws-restricted-test",
            policy=RESTRICTED_POLICY,
            experience=accepted,
            allowed_fields=list(POLICY_FIELDS),
            created_at=CREATED,
            reason="bounded experience",
            generation_id="g0001",
            revision=1,
            trust=_trust(root, root.parent, pem=pem),
        )
        self.assertEqual(verify_store(root, public)["generation"], "g0001")
        refused = [
            {"id": "", "summary": "ok"},
            {"id": "i" * 129, "summary": "ok"},
            {"id": mark * 129, "summary": "ok"},
            {"id": "ok", "title": "", "summary": "ok"},
            {"id": "ok", "title": "t" * 257, "summary": "ok"},
            {"id": "ok", "summary": ""},
            {"id": "ok", "summary": "s" * 2049},
            {"id": "ok", "summary": "ok", "sourceGenerationId": "g001"},
            {"id": "ok", "summary": "ok", "sourceGenerationId": "g１２３４"},
            {"id": "ok", "summary": "ok", "sourceGenerationId": "not-a-generation"},
            {"id": 1, "summary": "ok"},
        ]
        for entry in refused:
            with self.subTest(entry=entry):
                with self.assertRaises(ExportError):
                    write_policy_export(
                        root,
                        private_key=private,
                        key_id="signer-restricted-export",
                        public_pem=pem,
                        workspace_id="ws-restricted-test",
                        policy=RESTRICTED_POLICY,
                        experience={"schemaVersion": 1, "summary": "kept", "entries": [entry]},
                        allowed_fields=list(POLICY_FIELDS),
                        created_at=CREATED,
                        reason="refused experience",
                        generation_id="g0002",
                        revision=2,
                        trust=_trust(root, root.parent, pem=pem),
                    )
                self.assertFalse((root / "generations" / "g0002").exists())

    def test_publish_checks_parent_digest_before_replacing_stable(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        stable = (root / "refs" / "stable.json").read_bytes()
        parent = json.loads(
            (root / "generations" / "g0001" / "manifest.v1.json").read_text(encoding="utf-8")
        )
        with self.assertRaises(ExportError) as wrong:
            write_policy_export(
                root,
                private_key=private,
                key_id="signer-restricted-export",
                public_pem=pem,
                workspace_id="ws-restricted-test",
                policy=RESTRICTED_POLICY,
                allowed_fields=list(POLICY_FIELDS),
                created_at=CREATED,
                reason="wrong parent",
                generation_id="g0002",
                revision=2,
                parent_generation_id="g0001",
                parent_manifest_digest="ab" * 32,
                trust=_trust(root, root.parent, pem=pem),
            )
        self.assertIn("parent manifest", str(wrong.exception))
        self.assertFalse((root / "generations" / "g0002").exists())
        self.assertEqual((root / "refs" / "stable.json").read_bytes(), stable)
        write_policy_export(
            root,
            private_key=private,
            key_id="signer-restricted-export",
            public_pem=pem,
            workspace_id="ws-restricted-test",
            policy=RESTRICTED_POLICY,
            allowed_fields=list(POLICY_FIELDS),
            created_at=CREATED,
            reason="real parent",
            generation_id="g0002",
            revision=2,
            parent_generation_id="g0001",
            parent_manifest_digest=parent["manifestDigest"],
            trust=_trust(root, root.parent, pem=pem),
        )
        public = root.parent / "signer.pub.json"
        public.write_text(
            json.dumps(
                {"keyId": "signer-restricted-export", "algorithm": "ed25519", "publicKeyPem": pem}
            )
            + "\n",
            encoding="utf-8",
        )
        self.assertEqual(verify_store(root, public)["generation"], "g0002")

    def test_publish_verifies_parent_bytes_before_replacing_stable(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        stable = (root / "refs" / "stable.json").read_bytes()
        policy = root / "generations" / "g0001" / "policy.json"
        original = policy.read_bytes()
        policy.write_bytes(original + b"\n")
        parent = json.loads(
            (root / "generations" / "g0001" / "manifest.v1.json").read_text(encoding="utf-8")
        )
        with self.assertRaises(ExportError) as corrupt:
            write_policy_export(
                root,
                private_key=private,
                key_id="signer-restricted-export",
                public_pem=pem,
                workspace_id="ws-restricted-test",
                policy=RESTRICTED_POLICY,
                allowed_fields=list(POLICY_FIELDS),
                created_at=CREATED,
                reason="corrupt parent bytes",
                generation_id="g0002",
                revision=2,
                parent_generation_id="g0001",
                parent_manifest_digest=parent["manifestDigest"],
                trust=_trust(root, root.parent, pem=pem),
            )
        self.assertIn("policy bytes", str(corrupt.exception))
        self.assertFalse((root / "generations" / "g0002").exists())
        self.assertFalse((root / ".staging").exists())
        self.assertEqual((root / "refs" / "stable.json").read_bytes(), stable)
        policy.write_bytes(original)
        public = root.parent / "signer.pub.json"
        public.write_text(
            json.dumps(
                {"keyId": "signer-restricted-export", "algorithm": "ed25519", "publicKeyPem": pem}
            )
            + "\n",
            encoding="utf-8",
        )
        self.assertEqual(verify_store(root, public)["generation"], "g0001")

    def test_configured_signer_rejects_a_different_key(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        public = root.parent / "signer.pub.json"
        public.write_text(
            json.dumps(
                {"keyId": "signer-restricted-export", "algorithm": "ed25519", "publicKeyPem": pem}
            )
            + "\n",
            encoding="utf-8",
        )
        self.assertEqual(verify_store(root, public)["generation"], "g0001")
        stable = (root / "refs" / "stable.json").read_bytes()
        other_private, other_pem = new_export_key()
        with self.assertRaises(ExportError) as mismatched:
            write_policy_export(
                root,
                private_key=other_private,
                key_id="signer-restricted-export",
                public_pem=other_pem,
                workspace_id="ws-restricted-test",
                policy=RESTRICTED_POLICY,
                allowed_fields=list(POLICY_FIELDS),
                created_at=CREATED,
                reason="signer is not the configured key",
                generation_id="g0002",
                revision=2,
                trust=_trust(root, root.parent, pem=pem),
            )
        self.assertIn("trusted configuration", str(mismatched.exception))
        self.assertFalse((root / "generations" / "g0002").exists())
        self.assertEqual((root / "refs" / "stable.json").read_bytes(), stable)
        self.assertEqual(verify_store(root, public)["generation"], "g0001")

    def test_interrupted_stable_write_keeps_the_old_pointer(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        stable = (root / "refs" / "stable.json").read_bytes()
        from rsi import export_v1 as export_mod

        original = export_mod._atomic_bytes

        def boom(path: Path, data: bytes) -> None:
            if path.name == "stable.json":
                raise ExportError("stable write failed")
            original(path, data)

        with patch("rsi.export_v1._atomic_bytes", side_effect=boom):
            with self.assertRaises(ExportError) as failed:
                self._export(root, private, pem, "g0002", 2)
        self.assertIn("stable write failed", str(failed.exception))
        self.assertFalse((root / "generations" / "g0002").exists())
        self.assertFalse((root / ".staging").exists())
        self.assertEqual((root / "refs" / "stable.json").read_bytes(), stable)

    def test_test_export_and_production_export_use_different_signers(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        scratch = Path(tmp.name)
        with self.assertRaises(ExportError) as test_key:
            write_policy_export(
                root,
                private_key=private,
                key_id="signer-prod",
                approver_id="approver-prod",
                public_pem=pem,
                workspace_id="ws-restricted-test",
                policy=RESTRICTED_POLICY,
                allowed_fields=list(POLICY_FIELDS),
                created_at=CREATED,
                reason="test key refused",
                generation_id="g0001",
                revision=1,
                trust=_trust(root, scratch, pem=pem, production=False),
            )
        self.assertIn("restricted test signer", str(test_key.exception))
        with self.assertRaises(ExportError) as production:
            write_policy_export(
                root,
                private_key=private,
                key_id="signer-restricted-export",
                public_pem=pem,
                workspace_id="ws-restricted-test",
                policy=RESTRICTED_POLICY,
                allowed_fields=list(POLICY_FIELDS),
                created_at=CREATED,
                reason="production refuses the test key",
                generation_id="g0001",
                revision=1,
                trust=_trust(root, scratch, pem=pem, production=True),
            )
        self.assertIn("production", str(production.exception))
        other = scratch / "other-root"
        with self.assertRaises(ExportError) as moved:
            write_policy_export(
                other,
                private_key=private,
                key_id="signer-restricted-export",
                public_pem=pem,
                workspace_id="ws-restricted-test",
                policy=RESTRICTED_POLICY,
                allowed_fields=list(POLICY_FIELDS),
                created_at=CREATED,
                reason="wrong root",
                generation_id="g0001",
                revision=1,
                trust=_trust(root, scratch, pem=pem),
            )
        self.assertIn("trusted root", str(moved.exception))
        self.assertFalse((root / "generations" / "g0001").exists())
        write_policy_export(
            root,
            private_key=private,
            key_id="signer-prod",
            approver_id="approver-prod",
            public_pem=pem,
            workspace_id="ws-restricted-test",
            policy=RESTRICTED_POLICY,
            allowed_fields=list(POLICY_FIELDS),
            created_at=CREATED,
            reason="production signer",
            generation_id="g0001",
            revision=1,
            trust=_trust(root, scratch, pem=pem, production=True, key_id="signer-prod"),
        )
        public = scratch / "signer.pub.json"
        public.write_text(
            json.dumps({"keyId": "signer-prod", "algorithm": "ed25519", "publicKeyPem": pem}) + "\n",
            encoding="utf-8",
        )
        self.assertEqual(verify_store(root, public)["keyId"], "signer-prod")

    def test_mismatched_signing_key_keeps_the_old_pointer(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        public = Path(tmp.name) / "signer.pub.json"
        public.write_text(
            json.dumps(
                {"keyId": "signer-restricted-export", "algorithm": "ed25519", "publicKeyPem": pem}
            )
            + "\n",
            encoding="utf-8",
        )
        self.assertEqual(verify_store(root, public)["generation"], "g0001")
        stable = (root / "refs" / "stable.json").read_bytes()
        other, _other_pem = new_export_key()
        with self.assertRaises(ExportError) as bad:
            write_policy_export(
                root,
                private_key=other,
                key_id="signer-restricted-export",
                public_pem=pem,
                workspace_id="ws-restricted-test",
                policy=RESTRICTED_POLICY,
                experience=RESTRICTED_EXPERIENCE,
                allowed_fields=list(POLICY_FIELDS),
                created_at=CREATED,
                reason="wrong private key",
                generation_id="g0002",
                revision=2,
                trust=_trust(root, root.parent, pem=pem),
            )
        self.assertIn("signature", str(bad.exception))
        self.assertFalse((root / "generations" / "g0002").exists())
        self.assertFalse((root / ".staging").exists())
        self.assertEqual((root / "refs" / "stable.json").read_bytes(), stable)
        self.assertEqual(verify_store(root, public)["generation"], "g0001")

    def test_mismatched_revocation_key_leaves_the_export_verifiable(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        public = Path(tmp.name) / "signer.pub.json"
        public.write_text(
            json.dumps(
                {"keyId": "signer-restricted-export", "algorithm": "ed25519", "publicKeyPem": pem}
            )
            + "\n",
            encoding="utf-8",
        )
        self.assertEqual(verify_store(root, public)["generation"], "g0001")
        stable = (root / "refs" / "stable.json").read_bytes()
        other, _other_pem = new_export_key()
        with self.assertRaises(ExportError) as bad:
            write_revocation(
                root,
                private_key=other,
                key_id="signer-restricted-export",
                public_pem=pem,
                workspace_id="ws-restricted-test",
                revision=1,
                updated_at=CREATED,
                revoked_generations=["g0001"],
                revoked_manifest_digests=[],
                reason="wrong private key",
            )
        self.assertIn("signature", str(bad.exception))
        self.assertFalse((root / "refs" / "revoked.json").exists())
        self.assertEqual((root / "refs" / "stable.json").read_bytes(), stable)
        self.assertEqual(verify_store(root, public)["generation"], "g0001")

    def test_publish_lock_blocks_another_process(self) -> None:
        import os
        import subprocess
        import sys

        from rsi import export_v1

        if os.name == "nt":
            self.assertIsNone(export_v1.fcntl)
            self.assertIsNotNone(export_v1.msvcrt)
        else:
            self.assertIsNotNone(export_v1.fcntl)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        private, pem = new_export_key()
        self._export(root, private, pem, "g0001", 1)
        probe = (
            "import os, sys\n"
            "try:\n"
            "    fd = os.open(sys.argv[1], os.O_RDWR)\n"
            "    if os.name == 'nt':\n"
            "        import msvcrt\n"
            "        os.lseek(fd, 0, os.SEEK_SET)\n"
            "    else:\n"
            "        import fcntl\n"
            "except Exception as exc:\n"
            "    sys.stdout.write('LOCK_START_FAILED\\n')\n"
            "    sys.stderr.write(repr(exc) + '\\n')\n"
            "    raise SystemExit(3)\n"
            "try:\n"
            "    if os.name == 'nt':\n"
            "        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)\n"
            "    else:\n"
            "        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
            "except (BlockingIOError, OSError) as exc:\n"
            "    sys.stdout.write('LOCK_BUSY\\n')\n"
            "    sys.stderr.write(repr(exc) + '\\n')\n"
            "    raise SystemExit(2)\n"
            "except Exception as exc:\n"
            "    sys.stdout.write('LOCK_START_FAILED\\n')\n"
            "    sys.stderr.write(repr(exc) + '\\n')\n"
            "    raise SystemExit(3)\n"
            "sys.stdout.write('LOCK_FREE\\n')\n"
            "raise SystemExit(0)\n"
        )
        lock_path = root / "refs" / ".publish.lock"
        self.assertEqual(lock_path.stat().st_size, 0)

        def observe() -> subprocess.CompletedProcess[str]:
            try:
                return subprocess.run(
                    [sys.executable, "-c", probe, str(lock_path)],
                    capture_output=True,
                    text=True,
                    timeout=15,
                    check=False,
                )
            except subprocess.TimeoutExpired as exc:
                self.fail(f"publish lock probe exceeded 15s: {exc}")

        def expect(result: subprocess.CompletedProcess[str], code: int, marker: str) -> None:
            detail = f"stdout={result.stdout!r} stderr={result.stderr!r}"
            self.assertEqual(result.returncode, code, detail)
            self.assertEqual(result.stdout, marker + "\n", detail)

        with export_v1._publish_lock(root):
            self.assertEqual(lock_path.stat().st_size, 0)
            expect(observe(), 2, "LOCK_BUSY")
        expect(observe(), 0, "LOCK_FREE")
        self.assertEqual(lock_path.stat().st_size, 0)

    def test_empty_publish_lock_serializes_two_processes(self) -> None:
        import subprocess
        import sys

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        (root / "refs").mkdir(parents=True)
        lock_path = root / "refs" / ".publish.lock"
        lock_path.write_bytes(b"")
        log = Path(tmp.name) / "order.log"
        script = (
            "import os, sys, time\n"
            "from pathlib import Path\n"
            "from rsi.export_v1 import _publish_lock\n"
            "root = Path(sys.argv[1])\n"
            "log = Path(sys.argv[2])\n"
            "name = sys.argv[3]\n"
            "with _publish_lock(root):\n"
            "    with log.open('a', encoding='utf-8') as handle:\n"
            "        handle.write('enter ' + name + '\\n')\n"
            "        handle.flush()\n"
            "        os.fsync(handle.fileno())\n"
            "    time.sleep(0.3)\n"
            "    with log.open('a', encoding='utf-8') as handle:\n"
            "        handle.write('leave ' + name + '\\n')\n"
            "        handle.flush()\n"
            "        os.fsync(handle.fileno())\n"
        )
        procs = [
            subprocess.Popen(
                [sys.executable, "-c", script, str(root), str(log), name],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            for name in ("a", "b")
        ]
        for proc in procs:
            try:
                out, err = proc.communicate(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
                out, err = proc.communicate()
                self.fail(f"empty lock process timed out stdout={out!r} stderr={err!r}")
            self.assertEqual(proc.returncode, 0, f"stdout={out!r} stderr={err!r}")
        lines = [line for line in log.read_text(encoding="utf-8").splitlines() if line]
        self.assertEqual(lines[0].split()[0], "enter", lines)
        self.assertEqual(lines[1].split()[0], "leave", lines)
        self.assertEqual(lines[0].split()[1], lines[1].split()[1], lines)
        self.assertEqual(lines[2].split()[0], "enter", lines)
        self.assertEqual(lines[3].split()[0], "leave", lines)
        self.assertEqual(lines[2].split()[1], lines[3].split()[1], lines)
        self.assertNotEqual(lines[0].split()[1], lines[2].split()[1], lines)
        self.assertEqual(lock_path.stat().st_size, 0)


if __name__ == "__main__":
    unittest.main()
