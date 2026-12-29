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

"""Product export for the RSH stage-1 policy loader.

Internal evaluation records (``evidence/generation-manifest.json``,
``evidence/attestation.json``, research ``refs/stable.json``, HMAC receipts)
stay in the research store. This module writes a different tree, at an
independent root, and only for ``payload_kind=policy-bundle``.

The on-disk names are the ones the loader reads: ``manifest.v1.json``,
``policy.json``, optional ``experience.json``, and ``refs/stable.json``.
Signatures are Ed25519 over a domain-separated digest. HMAC role keys are
never an input and are never written.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import sys
import threading
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator, Mapping

try:
    import fcntl
except ImportError:  # Windows has no flock.
    fcntl = None

try:
    import msvcrt
except ImportError:  # POSIX has no msvcrt byte locks.
    msvcrt = None

from .contracts import canonical
from .store import StoreError

MANIFEST_DOMAIN = b"rsh-rsi-manifest-v1\n"
REF_DOMAIN = b"rsh-rsi-ref-v1\n"
REVOKED_DOMAIN = b"rsh-rsi-revoked-v1\n"
_PUBLISH_GATES: dict[str, threading.Lock] = {}


@contextmanager
def _publish_lock(root: Path) -> Iterator[None]:
    """Hold a cross-process lock from the revision check through the pointer replace.

    Policy publish and revocation share ``refs/.publish.lock``. Linux takes
    ``flock``. Windows takes ``msvcrt.locking`` on one byte at offset zero,
    including when that file is empty. Nothing is written before the lock: a
    write into a region another process already locked fails on Windows. The
    thread lock stops this process from locking that descriptor twice. A crash
    closes the descriptor and drops the operating-system lock.
    """
    refs = root / "refs"
    refs.mkdir(parents=True, exist_ok=True)
    key = str(root.resolve())
    gate = _PUBLISH_GATES.setdefault(key, threading.Lock())
    with gate:
        fd = os.open(refs / ".publish.lock", os.O_CREAT | os.O_RDWR, 0o600)
        try:
            os.lseek(fd, 0, os.SEEK_SET)
            if fcntl is not None:
                fcntl.flock(fd, fcntl.LOCK_EX)
            elif msvcrt is not None:
                msvcrt.locking(fd, msvcrt.LK_LOCK, 1)
            else:
                raise ExportError("this platform has no cross-process publish lock")
            yield
        finally:
            if fcntl is not None:
                fcntl.flock(fd, fcntl.LOCK_UN)
            elif msvcrt is not None:
                try:
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
            os.close(fd)

POLICY_FIELDS = ("checklist", "contextPreferences", "toolGuidance")
CONTEXT_FIELDS = ("preferredInstructionFiles", "prioritizePaths", "focusHints")
FORBIDDEN_POLICY_KEYS = frozenset(
    {
        "systemPrompt",
        "system_prompt",
        "scripts",
        "tools",
        "sandbox",
        "hooks",
        "credentials",
        "env",
        "budget",
        "network",
        "payload_kind",
        "contract",
    }
)
INTERNAL_CONTRACTS = frozenset(
    {
        "GenerationManifest",
        "PolicyBundle",
        "Attestation",
        "TrialBatch",
        "ExecutionReceipt",
        "ScoreReceipt",
        "ReplayReceipt",
        "SyntheticReplay",
    }
)
KINDS = frozenset({"base", "auto", "manual", "import"})
APPROVER_MODES = frozenset({"manual", "auto"})
HEX64 = re.compile(r"^[0-9a-f]{64}$")
GEN_ID = re.compile(r"^g[0-9]{4,}$")
WORKSPACE_ID = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$")
ISO_TIMESTAMP = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$"
)
SAFE_RELATIVE = re.compile(r"^(?!/)(?!.*(?:^|/)+\.\.(?:/|$))[^\x00\\]+$")
INTEGER_GRAMMAR = re.compile(r"^-?(?:0|[1-9]\d*)$")
MIN_SAFE = -9007199254740991
MAX_SAFE = 9007199254740991
MAX_METADATA_BYTES = 65536
MAX_POLICY_BYTES = 32768
FORBIDDEN_KEYS = frozenset({"__proto__", "constructor", "prototype"})

MANIFEST_KEYS = frozenset(
    {
        "schemaVersion",
        "workspaceId",
        "generationId",
        "parentGenerationId",
        "parentManifestDigest",
        "kind",
        "createdAt",
        "policySnapshot",
        "experienceSnapshot",
        "allowedFields",
        "compatibleRange",
        "lastUsableGenerationId",
        "verification",
        "signer",
        "approver",
        "manifestDigest",
        "signature",
    }
)
STABLE_KEYS = frozenset(
    {
        "schemaVersion",
        "workspaceId",
        "generation",
        "manifestDigest",
        "revision",
        "updatedAt",
        "by",
        "reason",
        "signer",
        "signature",
    }
)
REVOKED_KEYS = frozenset(
    {
        "schemaVersion",
        "workspaceId",
        "revision",
        "updatedAt",
        "revokedGenerations",
        "revokedManifestDigests",
        "revokedSignerKeyIds",
        "reason",
        "signer",
        "signature",
    }
)


class ExportError(StoreError):
    """The product export was refused. The research store is unchanged."""


@dataclass(frozen=True)
class ExportTrust:
    """The only root a publish may write, plus the scope it must stay outside.

    ``production`` selects the production signer. A test export cannot set it,
    and a production export cannot use the restricted test key.
    """

    root: Path
    workspace: Path
    research_store: Path | None = None
    production: bool = False
    public_pem: str = ""
    key_id: str = ""


RESTRICTED_TEST_SIGNER = "signer-restricted-export"
RESTRICTED_TEST_APPROVER = "approver-restricted-export"


class StrictJsonError(ExportError):
    """A signed file is not strict JSON."""


def require_policy_bundle(payload_kind: str) -> None:
    """Harness trees and every other kind stay in the research store."""
    if payload_kind != "policy-bundle":
        raise ExportError(
            "only payload_kind=policy-bundle can be exported; "
            f"{payload_kind!r} is refused and is not loaded as a session policy"
        )


def refuse_internal_document(doc: Mapping) -> None:
    """Internal evaluation records are not renamed into the product format."""
    contract = doc.get("contract")
    if contract in INTERNAL_CONTRACTS or "payload_kind" in doc:
        raise ExportError(
            "internal evaluation records are not a product export; "
            "write policy.json under an independent root"
        )


def canonical_json(value: object) -> str:
    """Same bytes P1 hashes: sorted code points, no whitespace, raw UTF-8."""
    return canonical(value)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _exact_keys(doc: Mapping, allowed: frozenset[str], label: str) -> None:
    unknown = [key for key in doc if key not in allowed]
    missing = [key for key in allowed if key not in doc]
    if unknown:
        raise ExportError(f"{label} rejects unknown fields: " + ", ".join(sorted(unknown)))
    if missing:
        raise ExportError(f"{label} is missing: " + ", ".join(sorted(missing)))


def _ascii_key(key: str) -> bool:
    return all(0x20 <= ord(ch) <= 0x7E for ch in key)


class _Parser:
    def __init__(self, text: str, *, ascii_keys: bool) -> None:
        self.text = text
        self.ascii_keys = ascii_keys
        self.pos = 0
        self.max_depth = 64

    def parse(self) -> dict:
        self._skip()
        if self._peek() != 0x7B:
            raise StrictJsonError("top-level JSON value must be an object")
        root = self._object(1)
        self._skip()
        if self.pos != len(self.text):
            raise StrictJsonError(f"trailing content after JSON object at offset {self.pos}")
        if not isinstance(root, dict):
            raise StrictJsonError("top-level JSON value must be an object")
        return root

    def _peek(self) -> int:
        if self.pos >= len(self.text):
            return -1
        return ord(self.text[self.pos])

    def _skip(self) -> None:
        while self.pos < len(self.text) and self.text[self.pos] in " \t\r\n":
            self.pos += 1

    def _value(self, depth: int):
        if depth > self.max_depth:
            raise StrictJsonError(f"JSON nesting depth exceeds {self.max_depth}")
        self._skip()
        if self.pos >= len(self.text):
            raise StrictJsonError("unexpected end of JSON input")
        ch = ord(self.text[self.pos])
        if ch == 0x7B:
            return self._object(depth + 1)
        if ch == 0x5B:
            return self._array(depth + 1)
        if ch == 0x22:
            return self._string()
        if self.text.startswith("true", self.pos):
            self.pos += 4
            return True
        if self.text.startswith("false", self.pos):
            self.pos += 5
            return False
        if self.text.startswith("null", self.pos):
            self.pos += 4
            return None
        if ch == 0x2D or 0x30 <= ch <= 0x39:
            return self._number()
        raise StrictJsonError(f"unexpected character at offset {self.pos}")

    def _object(self, depth: int) -> dict:
        self.pos += 1
        self._skip()
        obj: dict = {}
        seen: set[str] = set()
        if self._peek() == 0x7D:
            self.pos += 1
            return obj
        while True:
            self._skip()
            key = self._string()
            if key in FORBIDDEN_KEYS:
                raise StrictJsonError(f"forbidden JSON key {key!r}")
            if self.ascii_keys and not _ascii_key(key):
                raise StrictJsonError(f"non-ASCII key {key!r} is forbidden in signed metadata")
            if key in seen:
                raise StrictJsonError(f"duplicate decoded JSON key {key!r}")
            seen.add(key)
            self._skip()
            if self._peek() != 0x3A:
                raise StrictJsonError(f"expected ':' after key at offset {self.pos}")
            self.pos += 1
            obj[key] = self._value(depth)
            self._skip()
            sep = self._peek()
            if sep == 0x7D:
                self.pos += 1
                return obj
            if sep != 0x2C:
                raise StrictJsonError(f"expected ',' or '}}' in object at offset {self.pos}")
            self.pos += 1

    def _array(self, depth: int) -> list:
        self.pos += 1
        self._skip()
        items: list = []
        if self._peek() == 0x5D:
            self.pos += 1
            return items
        while True:
            items.append(self._value(depth))
            self._skip()
            sep = self._peek()
            if sep == 0x5D:
                self.pos += 1
                return items
            if sep != 0x2C:
                raise StrictJsonError(f"expected ',' or ']' in array at offset {self.pos}")
            self.pos += 1

    def _string(self) -> str:
        if self._peek() != 0x22:
            raise StrictJsonError(f"expected string at offset {self.pos}")
        self.pos += 1
        out: list[str] = []
        while self.pos < len(self.text):
            code = ord(self.text[self.pos])
            if code == 0x22:
                self.pos += 1
                return "".join(out)
            if code < 0x20:
                raise StrictJsonError(f"unescaped control character at offset {self.pos}")
            if code == 0x5C:
                self.pos += 1
                if self.pos >= len(self.text):
                    raise StrictJsonError("unterminated escape sequence")
                esc = self.text[self.pos]
                self.pos += 1
                mapped = {
                    '"': '"',
                    "\\": "\\",
                    "/": "/",
                    "b": "\b",
                    "f": "\f",
                    "n": "\n",
                    "r": "\r",
                    "t": "\t",
                }
                if esc in mapped:
                    out.append(mapped[esc])
                    continue
                if esc != "u":
                    raise StrictJsonError(f"invalid escape \\{esc}")
                unit = self._hex4()
                if 0xD800 <= unit <= 0xDBFF:
                    if not self.text.startswith("\\u", self.pos):
                        raise StrictJsonError("lone high surrogate in \\uXXXX escape")
                    self.pos += 2
                    low = self._hex4()
                    if not 0xDC00 <= low <= 0xDFFF:
                        raise StrictJsonError("invalid low surrogate following high surrogate")
                    point = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00)
                    out.append(chr(point))
                elif 0xDC00 <= unit <= 0xDFFF:
                    raise StrictJsonError("lone low surrogate in \\uXXXX escape")
                else:
                    out.append(chr(unit))
                continue
            out.append(self.text[self.pos])
            self.pos += 1
        raise StrictJsonError("unterminated JSON string")

    def _hex4(self) -> int:
        if self.pos + 4 > len(self.text):
            raise StrictJsonError("truncated \\uXXXX escape")
        raw = self.text[self.pos : self.pos + 4]
        self.pos += 4
        try:
            return int(raw, 16)
        except ValueError as exc:
            raise StrictJsonError("invalid hex digit in \\uXXXX escape") from exc

    def _number(self) -> int:
        start = self.pos
        while self.pos < len(self.text) and self.text[self.pos] in "+-0123456789.eE":
            self.pos += 1
        raw = self.text[start : self.pos]
        if raw == "-0":
            raise StrictJsonError("negative zero (-0) is forbidden")
        if not INTEGER_GRAMMAR.fullmatch(raw):
            raise StrictJsonError(f"invalid or non-integer JSON number {raw!r}")
        value = int(raw)
        if value < MIN_SAFE or value > MAX_SAFE:
            raise StrictJsonError(f"integer {raw} is outside the safe common range")
        return value


def parse_strict_json(data: bytes, *, ascii_keys: bool) -> dict:
    """Decode one signed document. Unknown structure is checked by the caller."""
    if data.startswith(b"\xef\xbb\xbf"):
        raise StrictJsonError("UTF-8 BOM is forbidden in strict JSON")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise StrictJsonError(f"invalid UTF-8 byte sequence: {exc}") from exc
    if text.startswith("\ufeff"):
        raise StrictJsonError("UTF-8 BOM is forbidden in strict JSON")
    return _Parser(text, ascii_keys=ascii_keys).parse()


def assert_no_symlink(path: Path) -> None:
    """Refuse a symlink at the leaf or at any parent that is not the filesystem root."""
    if path.is_symlink():
        raise ExportError(f"symlink refused: {path}")
    cursor = Path(path.anchor) if path.is_absolute() else Path(".")
    parts = path.parts[1:] if path.is_absolute() else path.parts
    for part in parts:
        cursor = cursor / part
        if cursor.is_symlink():
            raise ExportError(f"symlink refused: {cursor}")


def assert_independent_root(
    dest: Path,
    *,
    research_store: Path | None = None,
    workspace: Path | None = None,
) -> Path:
    """The export root is outside the research store and the candidate workspace."""
    if not isinstance(dest, Path):
        dest = Path(dest)
    assert_no_symlink(dest)
    root = dest.resolve()

    def overlaps(other: Path) -> bool:
        try:
            root.relative_to(other)
            return True
        except ValueError:
            pass
        try:
            other.relative_to(root)
            return True
        except ValueError:
            return False

    if research_store is not None:
        if overlaps(Path(research_store).resolve()):
            raise ExportError("export root must be outside the research store")
    if workspace is not None:
        if overlaps(Path(workspace).resolve()):
            raise ExportError("export root must be outside the candidate workspace")
    return root


def _read_capped(path: Path, limit: int) -> bytes:
    assert_no_symlink(path)
    data = path.read_bytes()
    if len(data) > limit:
        raise ExportError(f"{path.name} exceeds {limit} bytes")
    return data


def _atomic_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    with open(tmp, "wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


def _sync_directory(path: Path) -> None:
    if os.name != "posix":
        return
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _pretty(doc: Mapping) -> bytes:
    return (json.dumps(doc, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def _load_ed25519():
    try:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives.asymmetric.ed25519 import (
            Ed25519PrivateKey,
            Ed25519PublicKey,
        )
        from cryptography.hazmat.primitives.serialization import (
            load_pem_private_key,
            load_pem_public_key,
        )
    except ImportError as exc:
        raise ExportError(
            "Ed25519 export needs the cryptography package in this environment"
        ) from exc
    return Ed25519PrivateKey, Ed25519PublicKey, InvalidSignature, load_pem_public_key, load_pem_private_key


def load_public_key_file(path: Path) -> tuple[str, str, object]:
    """Return key id, SPKI PEM, and a public key. Private PEMs are refused."""
    _EdPrivate, EdPublic, _Invalid, load_pem_public_key, _load_priv = _load_ed25519()
    raw = _read_capped(Path(path), MAX_METADATA_BYTES)
    doc = parse_strict_json(raw, ascii_keys=True)
    _exact_keys(doc, frozenset({"keyId", "algorithm", "publicKeyPem"}), "public key")
    if doc["algorithm"] != "ed25519":
        raise ExportError("public key algorithm must be ed25519")
    if not isinstance(doc["keyId"], str) or not doc["keyId"] or len(doc["keyId"]) > 128:
        raise ExportError("public key id is missing")
    pem = doc["publicKeyPem"]
    if not isinstance(pem, str) or "PRIVATE KEY" in pem or "BEGIN PUBLIC KEY" not in pem:
        raise ExportError("trusted signer must be an Ed25519 SPKI public key")
    key = load_pem_public_key(pem.encode("utf-8"))
    if not isinstance(key, EdPublic):
        raise ExportError("public key is not Ed25519")
    return doc["keyId"], pem, key


def new_export_key(seed: bytes | None = None) -> tuple[object, str]:
    """Create an in-memory signing key. The private bytes are not written."""
    EdPrivate, _EdPublic, _Invalid, _load_pub, _load_priv = _load_ed25519()
    from cryptography.hazmat.primitives import serialization

    if seed is None:
        key = EdPrivate.generate()
    else:
        material = hashlib.sha256(seed).digest()
        key = EdPrivate.from_private_bytes(material)
    pem = key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    ).decode("utf-8")
    if "PRIVATE KEY" in pem:
        raise ExportError("public key encoding produced a private PEM")
    return key, pem


def _sign(private_key: object, message: bytes) -> str:
    signature = private_key.sign(message)  # type: ignore[attr-defined]
    return base64.b64encode(signature).decode("ascii")


def _verify(public_key: object, message: bytes, signature: str) -> None:
    _EdPrivate, _EdPublic, InvalidSignature, _load_pub, _load_priv = _load_ed25519()
    try:
        raw = base64.b64decode(signature, validate=True)
    except Exception as exc:
        raise ExportError("signature is not standard base64") from exc
    try:
        public_key.verify(raw, message)  # type: ignore[attr-defined]
    except InvalidSignature as exc:
        raise ExportError("Ed25519 signature does not verify") from exc


def _timestamp(value: object, label: str) -> str:
    if not isinstance(value, str) or not ISO_TIMESTAMP.fullmatch(value):
        raise ExportError(f"{label} is not an ISO-8601 UTC timestamp")
    return value


def _hex_digest(value: object, label: str) -> str:
    if not isinstance(value, str) or not HEX64.fullmatch(value):
        raise ExportError(f"{label} is not a 64-character sha256 digest")
    return value


def _generation_id(value: object, label: str) -> str:
    if not isinstance(value, str) or not GEN_ID.fullmatch(value):
        raise ExportError(f"{label} is not a generation id")
    return value


def _workspace_id(value: object) -> str:
    if not isinstance(value, str) or not WORKSPACE_ID.fullmatch(value):
        raise ExportError("workspaceId is not a stable workspace identifier")
    return value


def _relative_path(value: object, label: str) -> str:
    if not isinstance(value, str) or not value or len(value) > 256 or not SAFE_RELATIVE.fullmatch(value):
        raise ExportError(f"{label} is not a relative path inside the generation")
    return value


def _validate_policy(policy: Mapping, allowed_fields: list[str]) -> None:
    if policy.get("schemaVersion") != 1:
        raise ExportError("policy.json schemaVersion must be 1")
    unknown = [key for key in policy if key not in ("schemaVersion", *POLICY_FIELDS)]
    if unknown or any(key in FORBIDDEN_POLICY_KEYS for key in policy):
        raise ExportError(
            "policy.json only allows checklist, contextPreferences, and toolGuidance; "
            "system prompts and other controls are refused"
        )
    present = [key for key in POLICY_FIELDS if key in policy]
    if not present:
        raise ExportError("policy.json needs at least one stage-1 field")
    if any(key not in allowed_fields for key in present):
        raise ExportError("policy.json contains a field the manifest does not allow")
    if "checklist" in policy:
        items = policy["checklist"]
        if not isinstance(items, list) or len(items) > 32:
            raise ExportError("checklist must be a list of at most 32 strings")
        if any(not isinstance(item, str) or not item or len(item) > 512 for item in items):
            raise ExportError("each checklist item must be 1 to 512 characters")
    if "contextPreferences" in policy:
        prefs = policy["contextPreferences"]
        if not isinstance(prefs, Mapping):
            raise ExportError("contextPreferences must be an object")
        extra = [key for key in prefs if key not in CONTEXT_FIELDS]
        if extra:
            raise ExportError("contextPreferences rejects unknown fields: " + ", ".join(extra))
        for name, limit in (
            ("preferredInstructionFiles", 32),
            ("prioritizePaths", 32),
            ("focusHints", 16),
        ):
            if name not in prefs:
                continue
            rows = prefs[name]
            if not isinstance(rows, list) or len(rows) > limit:
                raise ExportError(f"{name} exceeds its limit")
            for row in rows:
                if not isinstance(row, str) or not row or len(row) > (256 if name != "focusHints" else 512):
                    raise ExportError(f"{name} has an item that is empty or too long")
                if name != "focusHints":
                    _relative_path(row, name)
    if "toolGuidance" in policy:
        notes = policy["toolGuidance"]
        if not isinstance(notes, Mapping) or not notes:
            raise ExportError("toolGuidance must be a non-empty object of notes")
        for key, value in notes.items():
            if not isinstance(key, str) or not key or len(key) > 128:
                raise ExportError("toolGuidance names must be 1 to 128 characters")
            if key in FORBIDDEN_KEYS or key in FORBIDDEN_POLICY_KEYS:
                raise ExportError(f"toolGuidance refuses {key!r}")
            if not isinstance(value, str) or not value or len(value) > 1024:
                raise ExportError("toolGuidance notes must be 1 to 1024 characters")


def _bounded_code_points(value: object, label: str, maximum: int, *, minimum: int) -> None:
    """Match the loader's code-point bounds. ``len`` counts Unicode code points."""
    if not isinstance(value, str) or len(value) < minimum or len(value) > maximum:
        raise ExportError(f"{label} must be {minimum} to {maximum} Unicode code points")


def _validate_experience(doc: Mapping) -> None:
    _exact_keys(doc, frozenset({"schemaVersion", "summary", "entries"}), "experience.json")
    if doc["schemaVersion"] != 1:
        raise ExportError("experience.json schemaVersion must be 1")
    if not isinstance(doc["summary"], str) or len(doc["summary"]) > 4096:
        raise ExportError("experience summary is missing or too long")
    entries = doc["entries"]
    if not isinstance(entries, list) or len(entries) > 64:
        raise ExportError("experience entries must be a list of at most 64")
    for entry in entries:
        if not isinstance(entry, Mapping):
            raise ExportError("experience entry must be an object")
        allowed = frozenset({"id", "title", "summary", "sourceGenerationId"})
        _exact_keys(entry, frozenset(key for key in allowed if key in entry) | {"id", "summary"}, "experience entry")
        if any(key not in allowed for key in entry):
            raise ExportError("experience entry rejects unknown fields")
        _bounded_code_points(entry.get("id"), "experience entry id", 128, minimum=1)
        if "title" in entry:
            _bounded_code_points(entry.get("title"), "experience entry title", 256, minimum=1)
        _bounded_code_points(entry.get("summary"), "experience entry summary", 2048, minimum=1)
        if "sourceGenerationId" in entry:
            _generation_id(entry.get("sourceGenerationId"), "experience entry sourceGenerationId")


def _signer_stamp(doc: Mapping, key_id: str) -> None:
    _exact_keys(doc, frozenset({"keyId", "algorithm", "signedAt"}), "signer")
    if doc["keyId"] != key_id or doc["algorithm"] != "ed25519":
        raise ExportError("signer is not the trusted Ed25519 key")
    _timestamp(doc["signedAt"], "signer.signedAt")


def _approver_stamp(doc: Mapping) -> None:
    _exact_keys(doc, frozenset({"id", "mode", "approvedAt"}), "approver")
    if not isinstance(doc["id"], str) or not doc["id"] or len(doc["id"]) > 128:
        raise ExportError("approver id is missing")
    if doc["mode"] not in APPROVER_MODES:
        raise ExportError("approver mode must be manual or auto")
    _timestamp(doc["approvedAt"], "approver.approvedAt")


def _manifest_body_digest(doc: Mapping) -> str:
    body = {key: value for key, value in doc.items() if key not in ("manifestDigest", "signature")}
    return sha256_hex(canonical_json(body).encode("utf-8"))


def _ref_message(domain: bytes, doc: Mapping) -> bytes:
    body = {key: value for key, value in doc.items() if key != "signature"}
    return domain + canonical_json(body).encode("utf-8")


def _check_manifest_shape(doc: Mapping, key_id: str) -> None:
    _exact_keys(doc, MANIFEST_KEYS, "manifest.v1.json")
    if doc["schemaVersion"] != 1:
        raise ExportError("manifest schemaVersion must be 1")
    _workspace_id(doc["workspaceId"])
    _generation_id(doc["generationId"], "generationId")
    parent = doc["parentGenerationId"]
    parent_digest = doc["parentManifestDigest"]
    if parent is None and parent_digest is None:
        pass
    elif isinstance(parent, str) and isinstance(parent_digest, str):
        _generation_id(parent, "parentGenerationId")
        _hex_digest(parent_digest, "parentManifestDigest")
    else:
        raise ExportError("parent generation and parent manifest digest must both be set or both be null")
    if doc["kind"] not in KINDS:
        raise ExportError("manifest kind is not a stage-1 kind")
    _timestamp(doc["createdAt"], "createdAt")
    pointer = doc["policySnapshot"]
    if not isinstance(pointer, Mapping):
        raise ExportError("policySnapshot must be an object")
    _exact_keys(pointer, frozenset({"digest", "path"}), "policySnapshot")
    _hex_digest(pointer["digest"], "policySnapshot.digest")
    _relative_path(pointer["path"], "policySnapshot.path")
    experience = doc["experienceSnapshot"]
    if experience is not None:
        if not isinstance(experience, Mapping):
            raise ExportError("experienceSnapshot must be an object or null")
        _exact_keys(experience, frozenset({"digest", "path"}), "experienceSnapshot")
        _hex_digest(experience["digest"], "experienceSnapshot.digest")
        _relative_path(experience["path"], "experienceSnapshot.path")
    fields = doc["allowedFields"]
    if not isinstance(fields, list) or not fields or len(fields) != len(set(fields)):
        raise ExportError("allowedFields must be a non-empty set")
    if any(name not in POLICY_FIELDS for name in fields):
        raise ExportError("allowedFields only permits checklist, contextPreferences, and toolGuidance")
    span = doc["compatibleRange"]
    if not isinstance(span, Mapping):
        raise ExportError("compatibleRange must be an object")
    _exact_keys(
        span,
        frozenset(
            {
                "minSessionFormat",
                "maxSessionFormat",
                "minPolicySchemaVersion",
                "maxPolicySchemaVersion",
            }
        ),
        "compatibleRange",
    )
    for name in span:
        if not _is_int(span[name]) or span[name] < 1:
            raise ExportError(f"{name} must be an integer >= 1")
    if span["minSessionFormat"] > span["maxSessionFormat"]:
        raise ExportError("session format range is reversed")
    if span["minPolicySchemaVersion"] > span["maxPolicySchemaVersion"]:
        raise ExportError("policy schema range is reversed")
    last = doc["lastUsableGenerationId"]
    if last is not None:
        _generation_id(last, "lastUsableGenerationId")
    verification = doc["verification"]
    if not isinstance(verification, Mapping):
        raise ExportError("verification must be an object")
    allowed_verification = frozenset({"verdictId", "passed", "evaluatedAt", "summary"})
    if any(key not in allowed_verification for key in verification):
        raise ExportError("verification rejects unknown fields")
    for required in ("verdictId", "passed", "evaluatedAt"):
        if required not in verification:
            raise ExportError(f"verification is missing {required}")
    if not isinstance(verification["verdictId"], str) or not verification["verdictId"]:
        raise ExportError("verdictId is missing")
    if not isinstance(verification["passed"], bool):
        raise ExportError("verification.passed must be a boolean")
    _timestamp(verification["evaluatedAt"], "verification.evaluatedAt")
    if "summary" in verification and (
        not isinstance(verification["summary"], str) or len(verification["summary"]) > 1024
    ):
        raise ExportError("verification summary is too long")
    if not isinstance(doc["signer"], Mapping) or not isinstance(doc["approver"], Mapping):
        raise ExportError("signer and approver must be objects")
    _signer_stamp(doc["signer"], key_id)
    _approver_stamp(doc["approver"])
    _hex_digest(doc["manifestDigest"], "manifestDigest")
    if not isinstance(doc["signature"], str) or not doc["signature"]:
        raise ExportError("manifest signature is missing")


def _contained_file(gen_dir: Path, relative: str) -> Path:
    path = gen_dir / relative
    assert_no_symlink(path)
    try:
        path.resolve().relative_to(gen_dir.resolve())
    except ValueError as exc:
        raise ExportError(f"{relative} escapes the generation directory") from exc
    return path


def _verify_generation(gen_dir: Path, public_key: object, key_id: str, workspace_id: str) -> dict:
    if (gen_dir / "manifest.json").exists() or (gen_dir / "evidence").exists():
        raise ExportError(f"{gen_dir.name} still carries an internal research record")
    manifest_path = gen_dir / "manifest.v1.json"
    if not manifest_path.is_file():
        raise ExportError(f"{gen_dir.name} has no manifest.v1.json")
    manifest = parse_strict_json(_read_capped(manifest_path, MAX_METADATA_BYTES), ascii_keys=True)
    _check_manifest_shape(manifest, key_id)
    if manifest["workspaceId"] != workspace_id or manifest["generationId"] != gen_dir.name:
        raise ExportError(f"{gen_dir.name} manifest does not match its directory")
    if _manifest_body_digest(manifest) != manifest["manifestDigest"]:
        raise ExportError(f"{gen_dir.name} manifestDigest does not match the canonical body")
    _verify(
        public_key,
        MANIFEST_DOMAIN + manifest["manifestDigest"].encode("ascii"),
        manifest["signature"],
    )
    policy_path = _contained_file(gen_dir, manifest["policySnapshot"]["path"])
    policy_bytes = _read_capped(policy_path, MAX_POLICY_BYTES)
    if sha256_hex(policy_bytes) != manifest["policySnapshot"]["digest"]:
        raise ExportError(f"{gen_dir.name} policy bytes do not match policySnapshot.digest")
    policy = parse_strict_json(policy_bytes, ascii_keys=False)
    _validate_policy(policy, list(manifest["allowedFields"]))
    experience = manifest["experienceSnapshot"]
    if experience is not None:
        exp_path = _contained_file(gen_dir, experience["path"])
        exp_bytes = _read_capped(exp_path, MAX_POLICY_BYTES)
        if sha256_hex(exp_bytes) != experience["digest"]:
            raise ExportError(f"{gen_dir.name} experience bytes do not match experienceSnapshot.digest")
        _validate_experience(parse_strict_json(exp_bytes, ascii_keys=True))
    return manifest


def verify_store(store: Path, public_key_path: Path) -> dict:
    """Verify one export root. A failure leaves every file where it was."""
    key_id, _pem, public_key = load_public_key_file(public_key_path)
    root = Path(store)
    assert_no_symlink(root)
    stable_path = root / "refs" / "stable.json"
    stable_bytes = _read_capped(stable_path, MAX_METADATA_BYTES)
    stable = parse_strict_json(stable_bytes, ascii_keys=True)
    _exact_keys(stable, STABLE_KEYS, "refs/stable.json")
    if stable["schemaVersion"] != 1:
        raise ExportError("stable schemaVersion must be 1")
    _workspace_id(stable["workspaceId"])
    generation = _generation_id(stable["generation"], "stable generation")
    _hex_digest(stable["manifestDigest"], "stable manifestDigest")
    if not _is_int(stable["revision"]) or stable["revision"] < 1:
        raise ExportError("stable revision must be an integer >= 1")
    _timestamp(stable["updatedAt"], "stable updatedAt")
    if not isinstance(stable["by"], str) or not stable["by"] or len(stable["by"]) > 128:
        raise ExportError("stable by is missing")
    if not isinstance(stable["reason"], str) or len(stable["reason"]) > 1024:
        raise ExportError("stable reason is too long")
    if not isinstance(stable["signer"], Mapping):
        raise ExportError("stable signer must be an object")
    _signer_stamp(stable["signer"], key_id)
    _verify(public_key, _ref_message(REF_DOMAIN, stable), stable["signature"])

    revoked_path = root / "refs" / "revoked.json"
    revoked = None
    if revoked_path.exists():
        revoked_bytes = _read_capped(revoked_path, MAX_METADATA_BYTES)
        revoked = parse_strict_json(revoked_bytes, ascii_keys=True)
        _exact_keys(revoked, REVOKED_KEYS, "refs/revoked.json")
        if revoked["schemaVersion"] != 1 or revoked["workspaceId"] != stable["workspaceId"]:
            raise ExportError("revoked registry does not match the stable workspace")
        if not _is_int(revoked["revision"]) or revoked["revision"] < 1:
            raise ExportError("revoked revision must be an integer >= 1")
        _timestamp(revoked["updatedAt"], "revoked updatedAt")
        if not isinstance(revoked["signer"], Mapping):
            raise ExportError("revoked signer must be an object")
        _signer_stamp(revoked["signer"], key_id)
        _verify(public_key, _ref_message(REVOKED_DOMAIN, revoked), revoked["signature"])
        if generation in revoked["revokedGenerations"] or stable["manifestDigest"] in revoked["revokedManifestDigests"]:
            raise ExportError(f"{generation} is revoked")
        if key_id in revoked["revokedSignerKeyIds"]:
            raise ExportError("the signing key is revoked")

    generations = root / "generations"
    if not generations.is_dir():
        raise ExportError("export root has no generations directory")
    manifests: dict[str, dict] = {}
    for gen_dir in sorted(generations.iterdir(), key=lambda path: path.name):
        if gen_dir.is_symlink():
            raise ExportError(f"symlink refused: {gen_dir}")
        if not gen_dir.is_dir():
            continue
        manifests[gen_dir.name] = _verify_generation(gen_dir, public_key, key_id, stable["workspaceId"])
    manifest = manifests.get(generation)
    if manifest is None:
        raise ExportError(f"stable generation {generation} is not in the export")
    if manifest["manifestDigest"] != stable["manifestDigest"]:
        raise ExportError("stable manifest digest does not match the generation")
    return {
        "workspaceId": stable["workspaceId"],
        "generation": generation,
        "revision": stable["revision"],
        "manifestDigest": manifest["manifestDigest"],
        "policyDigest": manifest["policySnapshot"]["digest"],
        "keyId": key_id,
        "revoked": revoked is not None,
    }


def _reject_rollback(path: Path, revision: int, public_key: object, key_id: str, label: str) -> Mapping | None:
    if not path.exists():
        if revision < 1:
            raise ExportError(f"{label} revision must start at 1")
        return None
    previous = parse_strict_json(_read_capped(path, MAX_METADATA_BYTES), ascii_keys=True)
    if not isinstance(previous.get("signer"), Mapping):
        raise ExportError(f"existing {label} has no signer")
    _signer_stamp(previous["signer"], key_id)
    domain = REF_DOMAIN if label == "stable" else REVOKED_DOMAIN
    _verify(public_key, _ref_message(domain, previous), previous["signature"])
    old = previous.get("revision")
    if not _is_int(old):
        raise ExportError(f"existing {label} revision is not an integer")
    if revision <= old:
        raise ExportError(
            f"{label} revision {revision} does not advance past {old}; replay and rollback are refused"
        )
    if label == "stable":
        body = {key: value for key, value in previous.items() if key != "signature"}
        return body
    return previous


def _bind_export_root(dest: Path, trust: ExportTrust) -> Path:
    """Resolve the trusted root and refuse a destination outside it."""
    if not isinstance(trust, ExportTrust):
        raise ExportError("export publish needs a trusted export configuration")
    if trust.workspace is None:
        raise ExportError("export trust requires a workspace")
    workspace = Path(trust.workspace)
    research = Path(trust.research_store) if trust.research_store is not None else None
    root = assert_independent_root(Path(trust.root), research_store=research, workspace=workspace)
    dest_root = assert_independent_root(Path(dest), research_store=research, workspace=workspace)
    if dest_root != root:
        raise ExportError("export destination is not the trusted root")
    return root


def _require_export_role(trust: ExportTrust, key_id: str, approver_id: str) -> None:
    """Test exports and production exports do not share a signer."""
    if trust.production:
        if key_id == RESTRICTED_TEST_SIGNER or approver_id == RESTRICTED_TEST_APPROVER:
            raise ExportError("a restricted test signer cannot publish a production export")
        return
    if key_id != RESTRICTED_TEST_SIGNER or approver_id != RESTRICTED_TEST_APPROVER:
        raise ExportError("a test export can only use the restricted test signer")


def _same_pem(left: str, right: str) -> bool:
    return left.strip() == right.strip()


def _configured_signer(trust: ExportTrust, key_id: str, public_pem: str) -> tuple[str, object]:
    """The public key and key id stored on the trusted export configuration."""
    if not trust.public_pem.strip() or not trust.key_id:
        raise ExportError("export trust has no configured signer")
    if key_id != trust.key_id or not _same_pem(public_pem, trust.public_pem):
        raise ExportError("export signer does not match the trusted configuration")
    return trust.key_id, load_public_key_material(trust.public_pem)


def _check_export_parent(
    root: Path,
    workspace_id: str,
    parent_generation_id: str | None,
    parent_manifest_digest: str | None,
    public_key: object,
    key_id: str,
) -> None:
    if parent_generation_id is None and parent_manifest_digest is None:
        return
    if not parent_generation_id or not parent_manifest_digest:
        raise ExportError("parent generation and parent manifest digest are both required")
    _generation_id(parent_generation_id, "parentGenerationId")
    parent_dir = root / "generations" / parent_generation_id
    if not (parent_dir / "manifest.v1.json").is_file():
        raise ExportError("parent generation is not in this export")
    manifest = _verify_generation(parent_dir, public_key, key_id, workspace_id)
    if manifest.get("manifestDigest") != parent_manifest_digest:
        raise ExportError("parent manifest digest does not match")
    if manifest.get("workspaceId") != workspace_id:
        raise ExportError("parent generation is for another workspace")


def write_policy_export(
    dest: Path,
    *,
    private_key: object,
    key_id: str,
    public_pem: str,
    workspace_id: str,
    generation_id: str,
    policy: Mapping,
    allowed_fields: list[str],
    revision: int,
    created_at: str,
    reason: str,
    by: str = "restricted-export",
    kind: str = "manual",
    approver_id: str = "approver-restricted-export",
    approver_mode: str = "manual",
    experience: Mapping | None = None,
    parent_generation_id: str | None = None,
    parent_manifest_digest: str | None = None,
    last_usable_generation_id: str | None = None,
    summary: str = "Restricted policy export",
    verdict_id: str | None = None,
    research_store: Path | None = None,
    workspace: Path | None = None,
    payload_kind: str = "policy-bundle",
    trust: ExportTrust | None = None,
) -> dict:
    """Write one signed generation and move ``refs/stable.json`` forward.

    ``payload_kind`` is accepted only so a harness-tree caller fails here
    instead of producing a file the loader could mistake for a policy.
    """
    require_policy_bundle(payload_kind)
    root = _bind_export_root(dest, trust) if isinstance(trust, ExportTrust) else None
    if root is None:
        raise ExportError("export publish needs a trusted export configuration")
    _require_export_role(trust, key_id, approver_id)
    refuse_internal_document(policy)
    if experience is not None:
        refuse_internal_document(experience)
    if "PRIVATE KEY" in public_pem or "PRIVATE KEY" in trust.public_pem:
        raise ExportError("refusing to write a private key into the export")
    del research_store, workspace
    configured_id, public_key = _configured_signer(trust, key_id, public_pem)
    _workspace_id(workspace_id)
    _generation_id(generation_id, "generationId")
    _timestamp(created_at, "createdAt")
    if kind not in KINDS:
        raise ExportError("export kind is not a stage-1 kind")
    if not allowed_fields or any(name not in POLICY_FIELDS for name in allowed_fields):
        raise ExportError("allowed fields must be chosen from checklist, contextPreferences, toolGuidance")
    _validate_policy(policy, allowed_fields)
    if experience is not None:
        _validate_experience(experience)

    gen_dir = root / "generations" / generation_id
    if gen_dir.exists():
        raise ExportError(f"{generation_id} already exists; generations are immutable")
    policy_bytes = _pretty(policy)
    if len(policy_bytes) > MAX_POLICY_BYTES:
        raise ExportError("policy.json exceeds 32 KiB")
    experience_pointer = None
    experience_bytes = None
    if experience is not None:
        experience_bytes = _pretty(experience)
        if len(experience_bytes) > MAX_POLICY_BYTES:
            raise ExportError("experience.json exceeds 32 KiB")
        experience_pointer = {"digest": sha256_hex(experience_bytes), "path": "experience.json"}

    body = {
        "schemaVersion": 1,
        "workspaceId": workspace_id,
        "generationId": generation_id,
        "parentGenerationId": parent_generation_id,
        "parentManifestDigest": parent_manifest_digest,
        "kind": kind,
        "createdAt": created_at,
        "policySnapshot": {"digest": sha256_hex(policy_bytes), "path": "policy.json"},
        "experienceSnapshot": experience_pointer,
        "allowedFields": list(allowed_fields),
        "compatibleRange": {
            "minSessionFormat": 3,
            "maxSessionFormat": 3,
            "minPolicySchemaVersion": 1,
            "maxPolicySchemaVersion": 1,
        },
        "lastUsableGenerationId": last_usable_generation_id,
        "verification": {
            "verdictId": verdict_id if verdict_id is not None else f"verdict-{generation_id}",
            "passed": True,
            "evaluatedAt": created_at,
            "summary": summary,
        },
        "signer": {"keyId": key_id, "algorithm": "ed25519", "signedAt": created_at},
        "approver": {"id": approver_id, "mode": approver_mode, "approvedAt": created_at},
    }
    manifest_digest = _manifest_body_digest(body)
    manifest = {
        **body,
        "manifestDigest": manifest_digest,
        "signature": _sign(private_key, MANIFEST_DOMAIN + manifest_digest.encode("ascii")),
    }
    _check_manifest_shape(manifest, configured_id)

    stable_path = root / "refs" / "stable.json"
    revoked_path = root / "refs" / "revoked.json"

    ref_body = {
        "schemaVersion": 1,
        "workspaceId": workspace_id,
        "generation": generation_id,
        "manifestDigest": manifest_digest,
        "revision": revision,
        "updatedAt": created_at,
        "by": by,
        "reason": reason,
        "signer": {"keyId": key_id, "algorithm": "ed25519", "signedAt": created_at},
    }
    stable = {
        **ref_body,
        "signature": _sign(private_key, _ref_message(REF_DOMAIN, ref_body)),
    }
    stable_bytes = _pretty(stable)
    staging = root / ".staging" / generation_id
    with _publish_lock(root):
        rebound = _bind_export_root(dest, trust)  # type: ignore[arg-type]
        if rebound != root:
            raise ExportError("export destination is not the trusted root")
        _require_export_role(trust, key_id, approver_id)  # type: ignore[arg-type]
        configured_id, public_key = _configured_signer(trust, key_id, public_pem)
        if gen_dir.exists():
            raise ExportError(f"{generation_id} already exists; generations are immutable")
        _check_export_parent(
            root,
            workspace_id,
            parent_generation_id,
            parent_manifest_digest,
            public_key,
            configured_id,
        )
        _reject_rollback(stable_path, revision, public_key, key_id, "stable")
        if revoked_path.exists():
            revoked = parse_strict_json(_read_capped(revoked_path, MAX_METADATA_BYTES), ascii_keys=True)
            _verify(public_key, _ref_message(REVOKED_DOMAIN, revoked), revoked["signature"])
            if generation_id in revoked.get("revokedGenerations", []):
                raise ExportError(f"{generation_id} is revoked")
            if manifest_digest in revoked.get("revokedManifestDigests", []):
                raise ExportError(f"{generation_id} manifest digest is revoked")
            revoked_signers = revoked.get("revokedSignerKeyIds") or []
            if key_id in revoked_signers:
                raise ExportError("the signing key is revoked")
        try:
            if staging.exists():
                shutil.rmtree(staging)
            staging.parent.mkdir(parents=True, exist_ok=True)
            staging.mkdir()
            _atomic_bytes(staging / "policy.json", policy_bytes)
            if experience_bytes is not None:
                _atomic_bytes(staging / "experience.json", experience_bytes)
            _atomic_bytes(staging / "manifest.v1.json", _pretty(manifest))
            _verify_generation(staging, public_key, key_id, workspace_id)
            _sync_directory(staging)
            gen_dir.parent.mkdir(parents=True, exist_ok=True)
            if staging.stat().st_dev != gen_dir.parent.stat().st_dev:
                raise ExportError("staged generation is not on the export volume")
            os.rename(staging, gen_dir)
            _sync_directory(gen_dir.parent)
            _sync_directory(root)
            _verify(public_key, _ref_message(REF_DOMAIN, stable), stable["signature"])
            _atomic_bytes(stable_path, stable_bytes)
            _sync_directory(stable_path.parent)
        except BaseException:
            # An interruption can arrive after replace and before the write returns.
            if gen_dir.exists():
                try:
                    visible = _read_capped(stable_path, MAX_METADATA_BYTES)
                except FileNotFoundError:
                    visible = None
                except (OSError, ExportError):
                    visible = stable_bytes  # Without a readable pointer, preserve the generation.
                if visible != stable_bytes:
                    shutil.rmtree(gen_dir, ignore_errors=True)
                    _sync_directory(gen_dir.parent)
            shutil.rmtree(staging, ignore_errors=True)
            raise
        finally:
            if staging.parent.is_dir() and not any(staging.parent.iterdir()):
                staging.parent.rmdir()
    return {
        "generation": generation_id,
        "revision": revision,
        "manifestDigest": manifest_digest,
        "policyDigest": body["policySnapshot"]["digest"],
        "store": str(root),
    }


def load_public_key_material(pem: str) -> object:
    _EdPrivate, EdPublic, _Invalid, load_pem_public_key, _load_priv = _load_ed25519()
    if "PRIVATE KEY" in pem or "BEGIN PUBLIC KEY" not in pem:
        raise ExportError("trusted signer must be an Ed25519 SPKI public key")
    key = load_pem_public_key(pem.encode("utf-8"))
    if not isinstance(key, EdPublic):
        raise ExportError("public key is not Ed25519")
    return key


def read_stable_ref(dest: Path, *, public_pem: str, key_id: str) -> dict | None:
    """Read and verify ``refs/stable.json`` if present, or return ``None``."""
    root = assert_independent_root(dest)
    stable_path = root / "refs" / "stable.json"
    if not stable_path.exists():
        return None
    public_key = load_public_key_material(public_pem)
    stable = parse_strict_json(_read_capped(stable_path, MAX_METADATA_BYTES), ascii_keys=True)
    _exact_keys(stable, STABLE_KEYS, "refs/stable.json")
    if not isinstance(stable.get("signer"), Mapping):
        raise ExportError("stable signer must be an object")
    _signer_stamp(stable["signer"], key_id)
    _verify(public_key, _ref_message(REF_DOMAIN, stable), stable["signature"])
    return stable


def _is_export_ancestor(
    root: Path,
    workspace_id: str,
    current_gen_id: str,
    target_gen_id: str,
    public_key: object,
    key_id: str,
) -> bool:
    cursor: str | None = current_gen_id
    seen: set[str] = set()
    while cursor is not None:
        if cursor == target_gen_id:
            return True
        if cursor in seen:
            return False
        seen.add(cursor)
        gen_dir = root / "generations" / cursor
        if not (gen_dir / "manifest.v1.json").is_file():
            return False
        manifest = _verify_generation(gen_dir, public_key, key_id, workspace_id)
        parent = manifest.get("parentGenerationId")
        cursor = str(parent) if isinstance(parent, str) and parent else None
    return False


def rollback_policy_export(
    dest: Path,
    *,
    private_key: object,
    key_id: str,
    public_pem: str,
    workspace_id: str,
    target_generation_id: str,
    revision: int,
    updated_at: str,
    reason: str,
    by: str = "rollback",
    require_ancestor: bool = True,
    trust: ExportTrust | None = None,
) -> dict:
    """Atomically move ``refs/stable.json`` back to an existing verified generation at ``revision``.

    Reuses the monotonic ``revision`` rule so ``rsi-policy`` accepts the rollback as a newer
    pointer move without copying or mutating generation directories or workspace files.
    """
    if not isinstance(trust, ExportTrust):
        raise ExportError("export rollback needs a trusted export configuration")
    root = _bind_export_root(dest, trust)
    _workspace_id(workspace_id)
    _generation_id(target_generation_id, "target_generation_id")
    _timestamp(updated_at, "updatedAt")
    if not isinstance(by, str) or not by or len(by) > 128:
        raise ExportError("rollback by is missing")
    if not isinstance(reason, str) or len(reason) > 1024:
        raise ExportError("rollback reason is too long")
    if "PRIVATE KEY" in public_pem or "PRIVATE KEY" in trust.public_pem:
        raise ExportError("refusing to write a private key into the export")
    if trust.production and key_id == RESTRICTED_TEST_SIGNER:
        raise ExportError("a restricted test signer cannot publish a production export")
    if not trust.production and key_id != RESTRICTED_TEST_SIGNER:
        raise ExportError("a test export can only use the restricted test signer")

    stable_path = root / "refs" / "stable.json"
    revoked_path = root / "refs" / "revoked.json"
    with _publish_lock(root):
        rebound = _bind_export_root(dest, trust)
        if rebound != root:
            raise ExportError("export destination is not the trusted root")
        configured_id, public_key = _configured_signer(trust, key_id, public_pem)
        previous = _reject_rollback(stable_path, revision, public_key, configured_id, "stable")
        if previous is None:
            raise ExportError("cannot rollback an export root without an existing refs/stable.json")
        if previous.get("workspaceId") != workspace_id:
            raise ExportError("existing stable workspaceId does not match rollback workspace")
        target_dir = root / "generations" / target_generation_id
        if not target_dir.is_dir():
            raise ExportError(f"rollback target generation {target_generation_id} is not in the export")
        target_manifest = _verify_generation(target_dir, public_key, configured_id, workspace_id)
        approver_id = str((target_manifest.get("approver") or {}).get("id") or "")
        _require_export_role(trust, configured_id, approver_id)

        if revoked_path.exists():
            revoked = parse_strict_json(_read_capped(revoked_path, MAX_METADATA_BYTES), ascii_keys=True)
            _verify(public_key, _ref_message(REVOKED_DOMAIN, revoked), revoked["signature"])
            if target_generation_id in revoked.get("revokedGenerations", []):
                raise ExportError(f"{target_generation_id} is revoked")
            if target_manifest["manifestDigest"] in revoked.get("revokedManifestDigests", []):
                raise ExportError(f"{target_generation_id} manifest digest is revoked")
            if configured_id in (revoked.get("revokedSignerKeyIds") or []):
                raise ExportError("the signing key is revoked")

        current_gen = str(previous.get("generation") or "")
        if require_ancestor and not _is_export_ancestor(
            root, workspace_id, current_gen, target_generation_id, public_key, configured_id
        ):
            raise ExportError(
                f"rollback target {target_generation_id} is not an ancestor of {current_gen}"
            )

        ref_body = {
            "schemaVersion": 1,
            "workspaceId": workspace_id,
            "generation": target_generation_id,
            "manifestDigest": target_manifest["manifestDigest"],
            "revision": revision,
            "updatedAt": updated_at,
            "by": by,
            "reason": reason,
            "signer": {"keyId": configured_id, "algorithm": "ed25519", "signedAt": updated_at},
        }
        stable = {
            **ref_body,
            "signature": _sign(private_key, _ref_message(REF_DOMAIN, ref_body)),
        }
        _verify(public_key, _ref_message(REF_DOMAIN, stable), stable["signature"])
        _atomic_bytes(stable_path, _pretty(stable))
        _sync_directory(stable_path.parent)
    return {
        "generation": target_generation_id,
        "revision": revision,
        "manifestDigest": target_manifest["manifestDigest"],
        "policyDigest": target_manifest["policySnapshot"]["digest"],
        "store": str(root),
    }


def write_revocation(
    dest: Path,
    *,
    private_key: object,
    key_id: str,
    public_pem: str,
    workspace_id: str,
    revision: int,
    updated_at: str,
    revoked_generations: list[str],
    revoked_manifest_digests: list[str],
    reason: str,
    revoked_signer_key_ids: list[str] | None = None,
) -> dict:
    """Publish a higher revocation revision that still contains every prior id."""
    root = assert_independent_root(dest)
    public_key = load_public_key_material(public_pem)
    path = root / "refs" / "revoked.json"
    with _publish_lock(root):
        previous = _reject_rollback(path, revision, public_key, key_id, "revoked")
        if previous is not None:
            for label, old_key, new_values in (
                ("generation", "revokedGenerations", revoked_generations),
                ("digest", "revokedManifestDigests", revoked_manifest_digests),
                ("signer", "revokedSignerKeyIds", revoked_signer_key_ids or []),
            ):
                missing = [item for item in previous.get(old_key, []) if item not in new_values]
                if missing:
                    raise ExportError(
                        f"revocation revision dropped a previously revoked {label}: " + ", ".join(missing)
                    )
        body = {
            "schemaVersion": 1,
            "workspaceId": workspace_id,
            "revision": revision,
            "updatedAt": updated_at,
            "revokedGenerations": list(revoked_generations),
            "revokedManifestDigests": list(revoked_manifest_digests),
            "revokedSignerKeyIds": list(revoked_signer_key_ids or []),
            "reason": reason,
            "signer": {"keyId": key_id, "algorithm": "ed25519", "signedAt": updated_at},
        }
        signed = {**body, "signature": _sign(private_key, _ref_message(REVOKED_DOMAIN, body))}
        _verify(public_key, _ref_message(REVOKED_DOMAIN, signed), signed["signature"])
        _atomic_bytes(path, _pretty(signed))
    return {"revision": revision, "path": str(path)}


RESTRICTED_POLICY = {
    "schemaVersion": 1,
    "checklist": ["RESTRICTED_TEST_EXPORT: Confirm the checklist item before applying."],
    "contextPreferences": {
        "preferredInstructionFiles": ["AGENTS.md"],
        "prioritizePaths": ["rsi/"],
        "focusHints": ["Load only checklist, contextPreferences, and toolGuidance."],
    },
    "toolGuidance": {"read_file": "Read the schema before editing. Do not add tools."},
}
RESTRICTED_EXPERIENCE = {
    "schemaVersion": 1,
    "summary": "Restricted test export. This snapshot is not injected into the prompt.",
    "entries": [],
}


def write_restricted_test_export(
    dest: Path,
    *,
    private_key: object | None = None,
    key_id: str = "signer-restricted-export",
    created_at: str = "2026-12-16T12:20:00Z",
    research_store: Path | None = None,
    workspace: Path | None = None,
) -> dict:
    """Write a public store P1 can load. The private key is not stored.

    This entry cannot publish a production export. It always uses the
    restricted test signer and a non-production trust configuration.
    """
    if workspace is None:
        raise ExportError("export trust requires a workspace")
    if key_id != RESTRICTED_TEST_SIGNER:
        raise ExportError("a test export can only use the restricted test signer")
    if private_key is None:
        private_key, public_pem = new_export_key()
    else:
        from cryptography.hazmat.primitives import serialization

        public_pem = private_key.public_key().public_bytes(  # type: ignore[attr-defined]
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("utf-8")
    package = assert_independent_root(dest, research_store=research_store, workspace=workspace)
    store = package / "store"
    result = write_policy_export(
        store,
        private_key=private_key,
        key_id=key_id,
        public_pem=public_pem,
        workspace_id="ws-restricted-test",
        generation_id="g0001",
        policy=RESTRICTED_POLICY,
        experience=RESTRICTED_EXPERIENCE,
        allowed_fields=list(POLICY_FIELDS),
        revision=1,
        created_at=created_at,
        reason="Restricted test export for the stage-1 loader",
        summary="Restricted test export. Not a production adoption.",
        trust=ExportTrust(
            root=store,
            workspace=Path(workspace),
            research_store=research_store,
            production=False,
            public_pem=public_pem,
            key_id=key_id,
        ),
    )
    public_doc = {"keyId": key_id, "algorithm": "ed25519", "publicKeyPem": public_pem}
    _atomic_bytes(package / "signer.pub.json", _pretty(public_doc))
    result["publicKey"] = str(package / "signer.pub.json")
    result["store"] = str(store)
    return result


def _cli_verify(args: argparse.Namespace) -> int:
    try:
        found = verify_store(Path(args.store), Path(args.public_key))
    except ExportError as exc:
        print(f"refuse: {exc}", file=sys.stderr)
        return 1
    print(
        "ok workspace={workspaceId} generation={generation} revision={revision} "
        "manifest={manifestDigest} policy={policyDigest} key={keyId}".format(**found)
    )
    return 0


def _cli_write(args: argparse.Namespace) -> int:
    try:
        result = write_restricted_test_export(
            Path(args.dest),
            research_store=Path(args.research_store) if args.research_store else None,
            workspace=Path(args.workspace) if args.workspace else None,
        )
    except ExportError as exc:
        print(f"refuse: {exc}", file=sys.stderr)
        return 1
    print(
        "wrote store={store} publicKey={publicKey} generation={generation} "
        "revision={revision} manifest={manifestDigest} policy={policyDigest}".format(**result)
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="rsi.export_v1")
    commands = parser.add_subparsers(dest="cmd", required=True)
    verify = commands.add_parser("verify", help="verify an export root with one SPKI public key")
    verify.add_argument("--store", required=True)
    verify.add_argument("--public-key", required=True)
    verify.set_defaults(func=_cli_verify)
    write = commands.add_parser(
        "write-test-export",
        help="write a restricted public test export; the private key is not stored",
    )
    write.add_argument("--dest", required=True)
    write.add_argument("--research-store")
    write.add_argument("--workspace", required=True)
    write.set_defaults(func=_cli_write)
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())


__all__ = [
    "ExportError",
    "ExportTrust",
    "MANIFEST_DOMAIN",
    "POLICY_FIELDS",
    "REF_DOMAIN",
    "REVOKED_DOMAIN",
    "StrictJsonError",
    "assert_independent_root",
    "canonical_json",
    "load_public_key_file",
    "main",
    "new_export_key",
    "parse_strict_json",
    "read_stable_ref",
    "refuse_internal_document",
    "require_policy_bundle",
    "rollback_policy_export",
    "verify_store",
    "write_policy_export",
    "write_restricted_test_export",
    "write_revocation",
]
