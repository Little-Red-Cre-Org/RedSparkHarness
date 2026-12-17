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
import unittest
from pathlib import Path

from rsi.contracts import canonical, rsh_session_policy_ok
from rsi.export_v1 import (
    POLICY_FIELDS,
    RESTRICTED_EXPERIENCE,
    RESTRICTED_POLICY,
    ExportError,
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
        with self.assertRaises(ExportError):
            write_restricted_test_export(research / "inside", research_store=research)
        real = root / "real"
        real.mkdir()
        link = root / "link"
        link.symlink_to(real, target_is_directory=True)
        with self.assertRaises(ExportError):
            write_restricted_test_export(link)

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


if __name__ == "__main__":
    unittest.main()
