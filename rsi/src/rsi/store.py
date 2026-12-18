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

"""Immutable harness generations, a lineage, and a mutable pointer at the live one.

Harness2 already writes every candidate harness to its own directory, so the content of a
harness is solved. What it does not have is any notion of identity over time: a harness is
a directory name under `runs/`, there is no parent, no history, and no way to say which one
is live -- so there is nothing to roll back to and nothing to switch atomically.

This module adds exactly that, and nothing about how a harness is produced or improved:

    <root>/generations/<id>/
        manifest.json     id, parent, content_hash, content_sha256, digest_format, kind, created_at, note
        tree/             the c1..c8 tree, written once
        evidence/         optional: why this generation exists

    <root>/refs/<name>.json    {"generation": "<id>", ...}

Two invariants hold everything together:

* **A generation is immutable.** It is written once, under a name derived from its content,
  and never rewritten. Any change is a new generation whose `parent` names the old one.
* **The live harness is a pointer, not a copy.** Switching is one atomic
  `os.replace` of a small JSON file. Nothing is rebuilt, nothing is copied, no process
  needs to restart, and a rollback is the same operation in the other direction.

The content hash is `harness2.core.runmark.fingerprint`'s algorithm (sha1 over
`rel\0content\0` in sorted order), reused rather than reimplemented so that a generation
digest and a rollout's recorded harness digest are directly comparable.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import stat
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator, Mapping

try:
    import fcntl
except ImportError:  # Windows has no flock; the thread lock still covers this process.
    fcntl = None

from harness2.core import tree as harness_tree
from harness2.core.tree import SurfaceSpec, Tree

from .contracts import canonical

# One gate per store root and ref name. threading.RLock covers threads in this
# process; flock covers other processes. The depth lets set_ref lock again
# while adopt already holds the same lock.
_POINTER_GATES: dict[tuple[str, str], threading.RLock] = {}
_FLOCKS: dict[tuple[str, str], list[int]] = {}
# One gate per store. Registry files are shared by every ref, so this lock
# is not the per-ref pointer lock.
# Lock order is ref_lock, then the per-generation publish lock, then this lock.
_REGISTRY_GATES: dict[str, threading.RLock] = {}
_REGISTRY_FLOCKS: dict[str, list[int]] = {}
_GENERATION_GATES: dict[tuple[str, str], threading.RLock] = {}
_GENERATION_FLOCKS: dict[tuple[str, str], list[int]] = {}

KINDS = ("base", "auto", "manual", "import")

# `$` also matches before one trailing newline, so `g0001\n` would pass and
# become a lock file name. `\Z` is the end of the raw id.
_ID = re.compile(r"^g\d{4,}\Z")
_REF = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")

MANIFEST = "manifest.json"
ENROLLED = ".sha256-enrolled"
FORMAT_REGISTRY = ".digest-format"
DIGEST_FORMAT = "sha256-v1"
TREE_DIR = "tree"
EVIDENCE_DIR = "evidence"
_ABSENT = object()


class StoreError(RuntimeError):
    """A store operation was refused; the message says what to do instead."""


def content_hash(tree: Mapping[str, str]) -> str:
    """Digest a tree exactly the way `runmark.fingerprint` digests a tree on disk.

    Reimplemented rather than delegated because `fingerprint` takes a directory, but the
    record order has to match, and that order is not `sorted(str)`: `fingerprint` sorts
    `Path` objects, so `LongTermMEMORY.md` (capital L) sorts after `guardrails.md` there
    but before it lexicographically. Sorting `Path` here reproduces it. Matching matters
    because a generation digest is compared against the harness digest recorded on the
    rollouts it produced; a near-miss would make every generation look unrelated to its own
    runs.
    """
    h = hashlib.sha1()
    for p in sorted(Path(harness_tree.normalize_rel(rel)) for rel in tree):
        h.update(p.as_posix().encode("utf-8", errors="replace"))
        h.update(b"\0")
        h.update(str(tree[p.as_posix()]).encode("utf-8", errors="replace"))
        h.update(b"\0")
    return h.hexdigest()[:16]


def content_sha256(tree: Mapping[str, str]) -> str:
    """Full SHA-256 of the same bytes ``content_hash`` folds into 16 hex characters.

    The short SHA-1 value stays the historical generation index. Cache keys,
    evidence, and adoption also bind this digest, so a 16-character collision
    is not treated as the same tree.
    """
    h = hashlib.sha256()
    for p in sorted(Path(harness_tree.normalize_rel(rel)) for rel in tree):
        h.update(p.as_posix().encode("utf-8", errors="replace"))
        h.update(b"\0")
        h.update(str(tree[p.as_posix()]).encode("utf-8", errors="replace"))
        h.update(b"\0")
    return h.hexdigest()


def _write_tree_lf(
    surface: SurfaceSpec, tree: Tree, dest: Path, *, stubs: bool = False
) -> Path:
    """Write a tree with LF endings on every platform.

    `Path.write_text` translates "\n" to `os.linesep` unless told otherwise, so on Windows
    the bytes on disk would differ from the bytes in `tree` while reading back the same
    text. That matters here because a generation's digest is compared against
    `runmark.fingerprint`, which hashes RAW BYTES: without this the same harness would
    digest differently per platform and a generation could not be matched to the rollouts
    it produced.
    """
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    for rel, content in tree.items():
        p = dest / harness_tree.normalize_rel(rel)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(str(content), encoding="utf-8", newline="\n")
    if stubs:
        for rel, body in surface.stubs:
            p = dest / harness_tree.normalize_rel(rel)
            p.parent.mkdir(parents=True, exist_ok=True)
            if not p.exists():
                p.write_text(body, encoding="utf-8", newline="\n")
    return dest


def make_writable(path: Path | str) -> None:
    """Clear the write protection `Store` puts on a generation directory.

    Generation trees are frozen on purpose. This exists for the two callers that legitimately
    need to change or remove one: tests that simulate tampering, and a user disposing of a
    store directory (Windows refuses to delete a read-only file).
    """
    for p in sorted(Path(path).rglob("*"), reverse=True):
        try:
            if p.is_file():
                p.chmod(p.stat().st_mode | 0o666 if os.name == "posix" else p.stat().st_mode | 0o200)
        except OSError:
            pass
    try:
        Path(path).chmod(0o777 if os.name == "posix" else Path(path).stat().st_mode | 0o200)
    except OSError:
        pass


@dataclass(frozen=True)
class Generation:
    """One immutable harness state."""

    id: str
    parent: str | None
    content_hash: str
    kind: str
    created_at: float
    note: str = ""
    content_sha256: str = ""

    @property
    def label(self) -> str:
        return f"{self.id} ({self.kind}, {self.content_hash})"

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "parent": self.parent,
            "content_hash": self.content_hash,
            "content_sha256": self.content_sha256,
            "digest_format": DIGEST_FORMAT,
            "kind": self.kind,
            "created_at": self.created_at,
            "note": self.note,
        }

    @classmethod
    def from_dict(cls, d: Mapping) -> Generation:
        return cls(
            id=str(d["id"]),
            parent=(str(d["parent"]) if d.get("parent") else None),
            content_hash=str(d["content_hash"]),
            content_sha256=str(d.get("content_sha256") or ""),
            kind=str(d.get("kind") or "manual"),
            created_at=float(d.get("created_at") or 0.0),
            note=str(d.get("note") or ""),
        )


@dataclass(frozen=True)
class Ref:
    """A named pointer at one generation. `stable` is the one that is live."""

    name: str
    generation: str
    updated_at: float = 0.0
    by: str = ""
    reason: str = ""

    def to_dict(self) -> dict:
        return {
            "generation": self.generation,
            "updated_at": self.updated_at,
            "by": self.by,
            "reason": self.reason,
        }


@dataclass
class Store:
    """A generation store rooted at one directory."""

    root: Path
    surface: SurfaceSpec
    notes: list[str] = field(default_factory=list)

    # What this process has already seen: the highest generation number and every
    # content hash, or empty when unknown. Generation directories are immutable and
    # ids only grow. The cache can be stale-low after another process writes;
    # ``reread`` replaces it with a listing before an attested publish predicts
    # the next id. ``_attested_depth`` is non-zero only while that publish is
    # moving the pointer, which is what a production library allows.
    _top: int = field(default=0, init=False, repr=False)
    _hashes: dict[str, str] = field(default_factory=dict, init=False, repr=False)
    _attested_depth: int = field(default=0, init=False, repr=False)
    _attested_generation: str | None = field(default=None, init=False, repr=False)

    def __post_init__(self) -> None:
        self.root = Path(self.root)

    # -- layout ----------------------------------------------------------------

    @property
    def generations_dir(self) -> Path:
        return self.root / "generations"

    @property
    def refs_dir(self) -> Path:
        return self.root / "refs"

    def gen_dir(self, gen_id: str) -> Path:
        if not _ID.match(gen_id):
            raise StoreError(
                f"{gen_id!r} is not a generation id; they look like 'g0001'"
            )
        return self.generations_dir / gen_id

    def tree_dir(self, gen_id: str) -> Path:
        return self.gen_dir(gen_id) / TREE_DIR

    def evidence_dir(self, gen_id: str) -> Path:
        return self.gen_dir(gen_id) / EVIDENCE_DIR

    @property
    def library(self) -> str:
        """``research`` unless ``library.json`` says ``production``.

        A missing file stays research so existing stores and unit tests keep the
        manual promote path. Production refuses that path at the pointer.
        """
        path = self.root / "library.json"
        if not path.is_file():
            return "research"
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise StoreError(f"unreadable library.json in {self.root}: {exc}") from exc
        name = data.get("library", "research") if isinstance(data, dict) else None
        if name not in ("research", "production"):
            raise StoreError(f"unknown library {name!r}; expected research or production")
        return str(name)

    @property
    def trust_root(self) -> Path | None:
        """Trust directory recorded in ``library.json``. A caller path is not used."""
        path = self.root / "library.json"
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        raw = data.get("trust") if isinstance(data, dict) else None
        if not isinstance(raw, str) or not raw:
            return None
        return Path(raw)

    def declare_library(self, name: str, *, trust: Path | str | None = None) -> str:
        """Record which rules move ``stable``. Production cannot be downgraded.

        ``trust`` is stored for later attestation checks. Rollback does not
        accept a different directory from the caller.
        """
        if name not in ("research", "production"):
            raise StoreError(f"unknown library {name!r}; expected research or production")
        self.root.mkdir(parents=True, exist_ok=True)
        with self.ref_lock("stable"):
            if self.library == "production" and name != "production":
                raise StoreError("a production library cannot be changed back to research")
            self._write_library(name, trust)
        return name

    def _write_library(self, name: str, trust: Path | str | None) -> None:
        path = self.root / "library.json"
        existing: dict = {}
        if path.is_file():
            try:
                loaded = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                loaded = None
            if isinstance(loaded, dict):
                existing = loaded
        body_doc = {"library": name}
        if trust:
            body_doc["trust"] = str(Path(trust).resolve())
        elif isinstance(existing.get("trust"), str) and existing.get("trust"):
            body_doc["trust"] = existing["trust"]
        body = json.dumps(body_doc, indent=2, sort_keys=True) + "\n"
        tmp = path.with_suffix(f".json.{os.getpid()}.tmp")
        tmp.write_text(body, encoding="utf-8")
        os.replace(tmp, path)

    @contextmanager
    def attested(self, generation: str | None = None):
        """Allow the enclosed ``commit`` to move a production ``stable`` pointer.

        When ``generation`` is set, the pointer may move only to that id. The
        depth counter alone does not authorize a different generation.
        """
        self._attested_depth += 1
        previous = self._attested_generation
        if generation is not None:
            self._attested_generation = generation
        try:
            yield
        finally:
            self._attested_depth -= 1
            self._attested_generation = previous

    @contextmanager
    def ref_lock(self, name: str):
        """Hold the pointer lock shared by init, adoption, and rollback.

        The thread lock is reentrant so ``adopt`` can hold it across ``set_ref``.
        ``flock`` is held once per process. Without ``fcntl`` the thread lock
        still covers this process. A crash closes the descriptor and drops it.
        """
        self.ref_path(name)
        key = (str(self.root.resolve()), name)
        gate = _POINTER_GATES.setdefault(key, threading.RLock())
        with gate:
            if fcntl is None:
                yield
                return
            if key not in _FLOCKS:
                self.refs_dir.mkdir(parents=True, exist_ok=True)
                fd = os.open(self.refs_dir / f"{name}.lock", os.O_CREAT | os.O_RDWR, 0o600)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX)
                except BaseException:
                    os.close(fd)
                    raise
                _FLOCKS[key] = [fd, 1]
            else:
                _FLOCKS[key][1] += 1
            try:
                yield
            finally:
                slot = _FLOCKS.get(key)
                if slot is not None:
                    slot[1] -= 1
                    if slot[1] == 0:
                        fcntl.flock(slot[0], fcntl.LOCK_UN)
                        os.close(slot[0])
                        del _FLOCKS[key]

    @contextmanager
    def _registry_lock(self):
        """Serialize writers of the shared enrollment and format registries.

        Reentrant for one thread: a publish that already holds it may rewrite
        a registry. Lock order is ``ref_lock``, then ``_generation_lock``, then
        this lock. Taking an earlier lock while holding this one deadlocks
        with ``commit``.
        """
        key = str(self.root.resolve())
        gate = _REGISTRY_GATES.setdefault(key, threading.RLock())
        with gate:
            if fcntl is None:
                yield
                return
            if key not in _REGISTRY_FLOCKS:
                self.generations_dir.mkdir(parents=True, exist_ok=True)
                fd = os.open(
                    self.generations_dir / ".registry.lock", os.O_CREAT | os.O_RDWR, 0o600
                )
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX)
                except BaseException:
                    os.close(fd)
                    raise
                _REGISTRY_FLOCKS[key] = [fd, 1]
            else:
                _REGISTRY_FLOCKS[key][1] += 1
            try:
                yield
            finally:
                slot = _REGISTRY_FLOCKS.get(key)
                if slot is not None:
                    slot[1] -= 1
                    if slot[1] == 0:
                        fcntl.flock(slot[0], fcntl.LOCK_UN)
                        os.close(slot[0])
                        del _REGISTRY_FLOCKS[key]

    def _require_generation_id(self, gen_id: str) -> None:
        """Reject an id before it becomes a lock key or a lock file name."""
        lock_name = f".{gen_id}.publish.lock"
        if not _ID.match(gen_id) or len(lock_name.encode("utf-8")) > 255:
            raise StoreError(f"{gen_id!r} is not a generation id; they look like 'g0001'")

    @contextmanager
    def _generation_lock(self, gen_id: str):
        """Publish and delete of one generation. Other ids use another lock.

        Held from the intact check through the journal and pointer write, and
        again around a failed publish's retract and directory removal. Lock
        order is ``ref_lock``, then this lock, then ``_registry_lock``.
        The id is checked before the key and the lock file exist.
        """
        self._require_generation_id(gen_id)
        key = (str(self.root.resolve()), gen_id)
        gate = _GENERATION_GATES.setdefault(key, threading.RLock())
        with gate:
            if fcntl is None:
                yield
                return
            if key not in _GENERATION_FLOCKS:
                self.generations_dir.mkdir(parents=True, exist_ok=True)
                fd = os.open(
                    self.generations_dir / f".{gen_id}.publish.lock",
                    os.O_CREAT | os.O_RDWR,
                    0o600,
                )
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX)
                except BaseException:
                    os.close(fd)
                    raise
                _GENERATION_FLOCKS[key] = [fd, 1]
            else:
                _GENERATION_FLOCKS[key][1] += 1
            try:
                yield
            finally:
                slot = _GENERATION_FLOCKS.get(key)
                if slot is not None:
                    slot[1] -= 1
                    if slot[1] == 0:
                        fcntl.flock(slot[0], fcntl.LOCK_UN)
                        os.close(slot[0])
                        del _GENERATION_FLOCKS[key]

    def _guard_stable_move(
        self, name: str, gen_id: str | None, *, by: str, trust: Path | str | object | None = None
    ) -> None:
        """Refuse an illegal move of a production stable pointer.

        The first pointer (``by='init'`` while none exists) stays available.
        Rollback may return to an ancestor, the trusted initial generation, or
        a generation whose attestation signature verifies. A 64-character
        placeholder is not a signature. Every other stable move has to happen
        inside ``attested()``.
        """
        if name != "stable" or self.library != "production":
            return
        if self._attested_depth > 0:
            if (
                self._attested_generation is not None
                and gen_id is not None
                and gen_id != self._attested_generation
            ):
                raise StoreError(
                    "an attested publish can only move stable to the verified generation"
                )
            return
        current = self.get_ref(name)
        if by == "init" and current is None:
            if gen_id is None or gen_id != self._trusted_initial():
                raise StoreError(
                    "production init can only publish the trusted initial generation"
                )
            return
        if by in ("rollback", "cli") and current is not None and gen_id is not None:
            if (
                self._is_ancestor(gen_id, current.generation)
                or gen_id == self._trusted_initial()
                or self._attestation_verifies(gen_id, trust)
            ):
                return
        raise StoreError(
            "a production library only moves stable through an attested batch, "
            "the first init, or a rollback to an ancestor, the trusted initial "
            "version, or a generation with a real attestation"
        )

    def _is_ancestor(self, gen_id: str, of_id: str) -> bool:
        if gen_id == of_id:
            return False
        try:
            return any(item.id == gen_id for item in self.lineage(of_id))
        except StoreError:
            return False

    def _trusted_initial(self) -> str | None:
        """The single parentless base generation written by init."""
        roots = [item for item in self.generations() if not item.parent and item.kind == "base"]
        if len(roots) != 1:
            return None
        return roots[0].id

    def _enrolled_path(self) -> Path:
        return self.generations_dir / ENROLLED

    def _read_registry_snapshot(self, path: Path, label: str) -> tuple[bytes | None, set[str]]:
        """One open of ``path``. A missing file is not an empty file.

        The bytes are the rollback snapshot and the parsed lines are the id
        set. ``None`` means the file was confirmed absent. ``b""`` means the
        file exists and is empty. Permission errors and other read failures
        are not an empty registry.
        """
        try:
            payload = path.read_bytes()
        except FileNotFoundError:
            return None, set()
        except OSError as exc:
            raise StoreError(f"{label} could not be read; refusing the pointer") from exc
        try:
            text = payload.decode("utf-8")
        except UnicodeError as exc:
            raise StoreError(f"{label} could not be read; refusing the pointer") from exc
        return payload, {line.strip() for line in text.splitlines() if line.strip()}

    def _read_id_set(self, path: Path, label: str) -> set[str]:
        """Ids listed in ``path``. Only a confirmed missing file is empty."""
        return self._read_registry_snapshot(path, label)[1]

    def _sha256_enrolled(self) -> set[str]:
        return self._read_id_set(self._enrolled_path(), "enrollment")

    def _write_id_set(self, path: Path, names: set[str], prefix: str) -> None:
        with self._registry_lock():
            self._write_id_set_unlocked(path, names, prefix)

    def _write_id_set_unlocked(self, path: Path, names: set[str], prefix: str) -> None:
        """Write ``names``. The caller holds ``_registry_lock``."""
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = "\n".join(sorted(names)) + "\n"
        tmp = path.parent / f"{prefix}.{os.getpid()}.tmp"
        tmp.write_text(payload, encoding="utf-8", newline="\n")
        os.replace(tmp, path)

    def _restore_registry_bytes(self, path: Path, payload: bytes | None) -> None:
        """Put one registry file back. The caller holds ``_registry_lock``."""
        if payload is None:
            path.unlink(missing_ok=True)
            return
        tmp = path.parent / f"{path.name}.{os.getpid()}.restore.tmp"
        tmp.write_bytes(payload)
        os.replace(tmp, path)

    def _enroll_sha256(self, gen_id: str, current: set[str], *, fresh: bool = False) -> None:
        """Add ``gen_id`` without dropping ids another ref just wrote.

        ``fresh`` means ``current`` was read in this critical section. Otherwise
        the on-disk set is read again under the registry lock and merged.
        """
        if fresh:
            if gen_id in current:
                return
            self._write_id_set_unlocked(
                self._enrolled_path(), set(current) | {gen_id}, ".sha256-enrolled"
            )
            return
        with self._registry_lock():
            _, names = self._read_registry_snapshot(self._enrolled_path(), "enrollment")
            if gen_id in names:
                return
            self._write_id_set_unlocked(
                self._enrolled_path(), names | {gen_id}, ".sha256-enrolled"
            )

    def _format_path(self) -> Path:
        return self.generations_dir / FORMAT_REGISTRY

    def _format_registered(self) -> set[str]:
        return self._read_id_set(self._format_path(), "format registry")

    def _mark_format(self, gen_id: str, current: set[str], *, fresh: bool = False) -> None:
        """Add ``gen_id`` without dropping ids another ref just wrote.

        ``fresh`` means ``current`` was read in this critical section. Otherwise
        the on-disk set is read again under the registry lock and merged.
        """
        if fresh:
            if gen_id in current:
                return
            self._write_id_set_unlocked(
                self._format_path(), set(current) | {gen_id}, ".digest-format"
            )
            return
        with self._registry_lock():
            _, names = self._read_registry_snapshot(self._format_path(), "format registry")
            if gen_id in names:
                return
            self._write_id_set_unlocked(
                self._format_path(), names | {gen_id}, ".digest-format"
            )

    def _raw_manifest(self, gen_id: str) -> dict:
        path = self.gen_dir(gen_id) / MANIFEST
        try:
            body = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, ValueError) as exc:
            raise StoreError(f"{gen_id} digest source is unknown; refusing the pointer") from exc
        if not isinstance(body, dict):
            raise StoreError(f"{gen_id} digest source is unknown; refusing the pointer")
        return body

    def _digest_basis(
        self,
        gen_id: str,
        raw: Mapping,
        enrolled: set[str] | None = None,
        registered: set[str] | None = None,
    ) -> str:
        """How this manifest may be checked.

        ``legacy`` is only a file that never carried a format stamp, a full
        digest key, a format-registry entry, or a ``.sha256-enrolled`` line.
        An id already enrolled by an older store still requires the full
        digest, even when the format stamp was added later and is absent.
        An unreadable enrollment file or format registry is not that legacy
        case. ``sha256`` was written by this store or already has a full digest.
        Anything else is ``unknown``.
        """
        marker = raw.get("digest_format", _ABSENT)
        if marker is not _ABSENT and marker != DIGEST_FORMAT:
            return "unknown"
        if registered is None:
            registered = self._format_registered()
        if gen_id in registered or marker == DIGEST_FORMAT:
            return "sha256"
        if "content_sha256" in raw:
            value = raw.get("content_sha256")
            if not isinstance(value, str) or not value:
                return "unknown"
            return "sha256"
        if enrolled is None:
            enrolled = self._sha256_enrolled()
        if gen_id in enrolled:
            return "sha256"
        return "legacy"

    def _admit_lines(self, gen_id: str, mutate) -> None:
        """Read both registries, run ``mutate``, then add ``gen_id``.

        Both snapshots are taken in this critical section before ``mutate``.
        A read failure skips ``mutate`` and writes nothing. The lines written
        afterwards are the snapshots just read, plus ``gen_id``, so a set from
        outside this lock is not stored.
        """
        enrolled_path = self._enrolled_path()
        format_path = self._format_path()
        with self._registry_lock():
            enrolled_bytes, enrolled = self._read_registry_snapshot(
                enrolled_path, "enrollment"
            )
            format_bytes, registered = self._read_registry_snapshot(
                format_path, "format registry"
            )
            mutate()
            try:
                self._enroll_sha256(gen_id, enrolled, fresh=True)
                self._mark_format(gen_id, registered, fresh=True)
            except OSError as exc:
                try:
                    self._restore_registry_bytes(enrolled_path, enrolled_bytes)
                    self._restore_registry_bytes(format_path, format_bytes)
                except OSError as restore_error:
                    raise StoreError(
                        f"registry update failed ({exc}); restore failed ({restore_error})"
                    ) from exc
                raise

    def _backfill_full_digest(
        self, gen: Generation, full: str, enrolled: set[str], registered: set[str]
    ) -> Generation:
        """Record the full digest on a baseline manifest that never had one.

        The registry snapshot is taken before the directory mode or the manifest
        changes. The generation directory keeps its mode. The manifest is
        replaced only after the new bytes are complete. Enrollment and the
        format registry are written only after that replace and after the
        directory mode is back. A crash before the replace leaves the legacy
        manifest, so the same upgrade can be retried. The saved mode lives
        beside the generation, so a later process can restore it before it enrolls.
        """
        del enrolled, registered

        def upgrade() -> None:
            directory = self.gen_dir(gen.id)
            path = directory / MANIFEST
            self._restore_directory_mode(gen.id)
            saved = stat.S_IMODE(directory.stat().st_mode)
            widened = False
            try:
                if os.name == "posix" and not (saved & stat.S_IWUSR):
                    self._remember_directory_mode(gen.id, saved)
                    os.chmod(directory, saved | stat.S_IWUSR)
                    widened = True
                body = json.loads(path.read_text(encoding="utf-8"))
                body["content_sha256"] = full
                body["digest_format"] = DIGEST_FORMAT
                payload = json.dumps(body, indent=2, sort_keys=True)
                tmp = directory / f"manifest.json.{os.getpid()}.tmp"
                try:
                    tmp.write_text(payload, encoding="utf-8", newline="\n")
                    self._chmod_readonly(tmp)
                    if not self._is_readonly(tmp):
                        raise StoreError(
                            f"{gen.id} manifest is not read-only; refusing the pointer"
                        )
                    os.replace(tmp, path)
                except BaseException:
                    try:
                        tmp.unlink()
                    except OSError:
                        pass
                    raise
            finally:
                if widened:
                    self._restore_directory_mode(gen.id)
            self._require_manifest_readonly(gen.id)

        self._admit_lines(gen.id, upgrade)
        return self.get(gen.id)

    def _directory_mode_path(self, gen_id: str) -> Path:
        return self.generations_dir / f".{gen_id}.directory-mode"

    def _directory_mode_text(self, gen_id: str) -> str | None:
        """Saved mode text, or None when the mark is confirmed absent.

        An unreadable mark is not absent. Publishing would skip the restore
        and then enroll.
        """
        path = self._directory_mode_path(gen_id)
        try:
            return path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except OSError as exc:
            raise StoreError(
                f"{gen_id} directory mode was not restored; refusing the pointer"
            ) from exc

    def _remember_directory_mode(self, gen_id: str, mode: int) -> None:
        """Record the mode to restore. A later process can read this file.

        An existing mark is the original mode. A retry that finds the
        directory already widened must not overwrite it with that wider mode.
        """
        if self._directory_mode_text(gen_id) is not None:
            return
        path = self._directory_mode_path(gen_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        tmp.write_text(f"{mode:04o}\n", encoding="utf-8", newline="\n")
        os.replace(tmp, path)

    def _restore_directory_mode(self, gen_id: str) -> None:
        """Put the generation directory back, then drop the mark.

        Enrollment and a pointer move wait until the mode matches the mark.
        A failed chmod leaves the mark in place and does not enroll.
        """
        text = self._directory_mode_text(gen_id)
        if text is None:
            return
        path = self._directory_mode_path(gen_id)
        text = text.strip()
        try:
            expected = int(text, 8)
        except ValueError as exc:
            raise StoreError(
                f"{gen_id} directory mode was not restored; refusing the pointer"
            ) from exc
        directory = self.gen_dir(gen_id)
        if stat.S_IMODE(directory.stat().st_mode) != expected:
            try:
                os.chmod(directory, expected)
            except OSError as exc:
                raise StoreError(
                    f"{gen_id} directory mode was not restored; refusing the pointer"
                ) from exc
        if stat.S_IMODE(directory.stat().st_mode) != expected:
            raise StoreError(
                f"{gen_id} directory mode was not restored; refusing the pointer"
            )
        try:
            path.unlink()
        except OSError as exc:
            raise StoreError(
                f"{gen_id} directory mode was not restored; refusing the pointer"
            ) from exc

    def _chmod_readonly(self, path: Path) -> None:
        if os.name != "posix":
            os.chmod(path, path.stat().st_mode & ~0o222)
        else:
            os.chmod(path, 0o444)

    def _is_readonly(self, path: Path) -> bool:
        mode = stat.S_IMODE(path.stat().st_mode)
        if os.name != "posix":
            return not (mode & 0o222)
        return mode == 0o444

    def _require_manifest_readonly(self, gen_id: str) -> None:
        """The manifest stays read-only before a pointer may move.

        A failed chmod is not enrollment. The next check can set the mode and
        then enroll; it does not publish while the file is still writable.
        """
        path = self.gen_dir(gen_id) / MANIFEST
        if self._is_readonly(path):
            return
        try:
            self._chmod_readonly(path)
        except OSError as exc:
            raise StoreError(
                f"{gen_id} manifest is not read-only; refusing the pointer"
            ) from exc
        if not self._is_readonly(path):
            raise StoreError(f"{gen_id} manifest is not read-only; refusing the pointer")

    def _refuse_digest(self, gen_id: str, actual: str, expected: str) -> None:
        raise StoreError(
            f"{gen_id} content does not match its manifest "
            f"({actual} != {expected}); refusing the pointer"
        )

    def _require_intact(
        self,
        gen_id: str,
        enrolled: set[str] | None = None,
        registered: set[str] | None = None,
    ) -> Generation:
        gen = self.get(gen_id)
        tree = self.tree_of(gen_id)
        actual = content_hash(tree)
        actual_full = content_sha256(tree)
        # Read both registries before a directory restore or a manifest chmod.
        # A caller that already holds both sets, including a generation it just
        # wrote, reuses them so this check does not read either file again.
        if enrolled is None:
            enrolled = self._sha256_enrolled()
        if registered is None:
            registered = self._format_registered()
        basis = self._digest_basis(gen_id, self._raw_manifest(gen_id), enrolled, registered)
        if basis == "unknown":
            raise StoreError(f"{gen_id} digest source is unknown; refusing the pointer")
        if basis == "sha256":
            if actual != gen.content_hash or not gen.content_sha256 or actual_full != gen.content_sha256:
                self._refuse_digest(gen_id, actual, gen.content_hash)
            if gen_id not in enrolled or gen_id not in registered:
                def publish_modes() -> None:
                    self._restore_directory_mode(gen_id)
                    self._require_manifest_readonly(gen_id)

                self._admit_lines(gen_id, publish_modes)
            else:
                self._restore_directory_mode(gen_id)
                self._require_manifest_readonly(gen_id)
            return gen
        if actual != gen.content_hash:
            self._refuse_digest(gen_id, actual, gen.content_hash)
        return self._backfill_full_digest(gen, actual_full, enrolled, registered)

    def _extend_registries(self, gen_id: str) -> tuple[set[str], set[str]]:
        """Add ``gen_id`` to both registries under the store registry lock.

        Both files are read before either is written. A later failure puts the
        saved bytes back, so another ref's id is not dropped.
        """
        enrolled_path = self._enrolled_path()
        format_path = self._format_path()
        with self._registry_lock():
            enrolled_bytes, enrolled = self._read_registry_snapshot(enrolled_path, "enrollment")
            format_bytes, registered = self._read_registry_snapshot(format_path, "format registry")
            try:
                self._enroll_sha256(gen_id, enrolled, fresh=True)
                self._mark_format(gen_id, registered, fresh=True)
            except BaseException as exc:
                try:
                    self._restore_registry_bytes(enrolled_path, enrolled_bytes)
                    self._restore_registry_bytes(format_path, format_bytes)
                except OSError as restore_error:
                    error = StoreError(
                        f"registry update failed ({exc}); restore failed "
                        f"({restore_error}); the generation directory was kept"
                    )
                    error.keep_generation = True
                    raise error from exc
                raise
            return set(enrolled) | {gen_id}, set(registered) | {gen_id}

    def _retract_generation(self, gen_id: str) -> None:
        """Drop ``gen_id`` from the registries as they stand now.

        Other ids stay. When a rewrite fails, both files are put back and the
        caller keeps the generation directory.
        """
        enrolled_path = self._enrolled_path()
        format_path = self._format_path()
        with self._registry_lock():
            enrolled_bytes, enrolled = self._read_registry_snapshot(enrolled_path, "enrollment")
            format_bytes, registered = self._read_registry_snapshot(format_path, "format registry")
            if gen_id not in enrolled and gen_id not in registered:
                return
            try:
                if gen_id in enrolled:
                    self._write_id_set_unlocked(
                        enrolled_path, enrolled - {gen_id}, ".sha256-enrolled"
                    )
                if gen_id in registered:
                    self._write_id_set_unlocked(
                        format_path, registered - {gen_id}, ".digest-format"
                    )
            except OSError as exc:
                # A rewrite that landed is undone. Both files go back to the
                # bytes from before this attempt, so the tables stay together.
                try:
                    self._restore_registry_bytes(enrolled_path, enrolled_bytes)
                    self._restore_registry_bytes(format_path, format_bytes)
                except OSError as restore_error:
                    error = StoreError(
                        f"registry rollback failed ({exc}); restore failed "
                        f"({restore_error}); the generation directory was kept"
                    )
                    error.keep_generation = True
                    raise error from exc
                error = StoreError(
                    f"registry rollback failed ({exc}); the generation directory was kept"
                )
                error.keep_generation = True
                raise error from exc

    def _generation_is_referenced(self, gen_id: str) -> bool:
        """True when a pointer or its journal already names ``gen_id``."""
        if not self.refs_dir.is_dir():
            return False
        for path in self.refs_dir.iterdir():
            if not path.is_file():
                continue
            if path.name.endswith(".lock") or path.name.endswith(".tmp"):
                continue
            if not (path.name.endswith(".json") or path.name.endswith(".journal")):
                continue
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, UnicodeError, ValueError):
                continue
            if isinstance(data, dict) and data.get("generation") == gen_id:
                return True
        return False

    def _drop_generation(self, gen_id: str) -> None:
        """Remove a generation that was written and then not published."""
        with self._generation_lock(gen_id):
            self._drop_generation_unlocked(gen_id)

    def _drop_generation_unlocked(self, gen_id: str) -> None:
        """Remove ``gen_id`` when it is still unreferenced. The caller holds the lock."""
        if self._generation_is_referenced(gen_id):
            return
        path = self.gen_dir(gen_id)
        if path.exists():
            for item in [path, *path.rglob("*")]:
                try:
                    item.chmod(0o755 if item.is_dir() else 0o644)
                except OSError:
                    pass
            shutil.rmtree(path)
        self._top = 0
        self._hashes = {}

    def _generation_matches(
        self, gen_id: str, enrolled: set[str], registered: set[str]
    ) -> bool:
        """Whether ``gen_id`` may be selected. This does not change modes or registries."""
        try:
            gen = self.get(gen_id)
            tree = self.tree_of(gen_id)
            actual = content_hash(tree)
            actual_full = content_sha256(tree)
            basis = self._digest_basis(
                gen_id, self._raw_manifest(gen_id), enrolled, registered
            )
        except StoreError as exc:
            if "could not be read" in str(exc):
                raise
            return False
        if basis == "unknown":
            return False
        if basis == "sha256":
            return bool(
                gen.content_sha256
                and actual == gen.content_hash
                and actual_full == gen.content_sha256
            )
        return actual == gen.content_hash

    def _select_generation(
        self, gen_id: str, enrolled: set[str], registered: set[str]
    ) -> bool:
        """Prepare ``gen_id`` when it matches. A rejected id is left unchanged."""
        if not self._generation_matches(gen_id, enrolled, registered):
            return False
        try:
            self._require_intact(gen_id, enrolled, registered)
        except StoreError as exc:
            if "could not be read" in str(exc):
                raise
            return False
        return True

    def _attestation_verifies(self, gen_id: str, trust: Path | str | object | None = None) -> bool:
        """Verify the attestation with the library trust, not a caller path."""
        del trust
        root = self.trust_root
        if root is None:
            return False
        path = self.evidence_dir(gen_id) / "attestation.json"
        if not path.is_file():
            return False
        try:
            raw = path.read_bytes()
            doc = json.loads(raw.decode("utf-8"))
        except (OSError, UnicodeError, ValueError):
            return False
        if not isinstance(doc, dict) or doc.get("contract") != "Attestation":
            return False
        if raw != canonical(doc).encode("utf-8"):
            return False
        if not _verify_role_signature(root, "orchestrator", doc):
            return False
        try:
            gen = self.get(gen_id)
            full = content_sha256(self.tree_of(gen_id))
        except StoreError:
            return False
        return (
            doc.get("generation") == gen_id
            and doc.get("candidate_digest") == gen.content_hash
            and doc.get("candidate_sha256") == full
            and doc.get("parent_id") == (gen.parent or "")
        )

    # -- create ----------------------------------------------------------------

    def init(self, *, kind: str = "base", note: str = "", tree: Tree | None = None) -> Generation:
        """Create the store and its first generation. Idempotent when already initialised."""
        self.generations_dir.mkdir(parents=True, exist_ok=True)
        self.refs_dir.mkdir(parents=True, exist_ok=True)
        existing = self.generations()
        if existing:
            return existing[0]
        if tree is None:
            raise StoreError(
                "the first generation needs a tree: pass the c1..c8 tree to seed the store "
                "(see read_tree on the base harness)"
            )
        return self._write(None, tree, kind=kind, note=note or "initial generation")[0]

    def import_tree(self, source: Path, *, kind: str = "import", note: str = "") -> Generation:
        """Seed or extend the store from a harness directory on disk."""
        tree = harness_tree.read_tree(self.surface, source)
        if not tree:
            raise StoreError(
                f"no editable files under {source}; is that a harness tree for "
                f"surface {self.surface.name!r}?"
            )
        siblings = self.generations()
        parent = siblings[-1].id if siblings else None
        return self._write(parent, tree, kind=kind, note=note or f"imported from {source}")[0]

    def promote(
        self, parent: str, tree: Tree, *, kind: str = "manual", note: str = "", ref: str = "stable"
    ) -> Generation:
        """Write `tree` as a new generation and optionally point `ref` at it."""
        return self.commit(parent, tree, kind=kind, note=note, ref=ref)

    def commit(
        self,
        parent: str | None,
        tree: Tree,
        *,
        kind: str = "manual",
        note: str = "",
        ref: str | None = None,
        evidence: Mapping[str, str] | None = None,
    ) -> Generation:
        """Write a generation and, when `ref` is given, move that pointer to it.

        A production ``stable`` move is refused before the generation is written,
        unless this call is inside ``attested()``. A crash in ``set_ref`` after
        the write leaves the pointer where it was. The new id is removed from
        the registries as they stand, so another ref's id stays. The directory
        is removed only after that update succeeds and no publish of this same
        id holds the generation lock or has written a pointer.
        """
        if ref is None:
            return self._write(parent, tree, kind=kind, note=note, evidence=evidence)[0]
        with self.ref_lock(ref):
            self._guard_stable_move(ref, None, by=f"{kind}-commit")
            gen, enrolled, registered = self._write(
                parent, tree, kind=kind, note=note, evidence=evidence
            )
            try:
                self._require_intact(gen.id, enrolled, registered)
                self.set_ref(
                    ref,
                    gen.id,
                    by=f"{kind}-commit",
                    reason=note,
                    enrolled=enrolled,
                    registered=registered,
                )
            except StoreError as original:
                target = self.ref_path(ref)
                current = self._parse_ref_file(ref, target) if target.is_file() else None
                if current is None or current.generation != gen.id:
                    with self._generation_lock(gen.id):
                        if not self._generation_is_referenced(gen.id):
                            try:
                                self._retract_generation(gen.id)
                            except StoreError as rollback:
                                error = StoreError(f"{original} {rollback}")
                                error.keep_generation = True
                                raise error from original
                            self._drop_generation(gen.id)
                raise
            return gen

    def _write(
        self,
        parent: str | None,
        tree: Tree,
        *,
        kind: str,
        note: str,
        evidence: Mapping[str, str] | None = None,
    ) -> tuple[Generation, set[str], set[str]]:
        if kind not in KINDS:
            raise StoreError(f"unknown kind {kind!r}; expected one of {KINDS}")
        if parent is not None:
            if not self.gen_dir(parent).is_dir():
                raise StoreError(f"parent generation {parent!r} does not exist")
            parent_hash = self.get(parent).content_hash
        else:
            parent_hash = None

        digest = content_hash(tree)
        full = content_sha256(tree)
        if parent_hash is not None and parent_hash == digest:
            raise StoreError(
                f"tree is identical to parent {parent} (content_hash {digest}); a generation "
                f"that changes nothing would add a node to the lineage without meaning one"
            )
        # Content that already exists anywhere in the store must not be written again. The
        # check above only catches "same as parent", which misses the case that matters in
        # practice: adopt A, adopt B, roll back to A, then re-adopt B's content -- the new
        # node would duplicate a generation that is already in the lineage, and anything
        # keyed by content_hash (evidence, rollout reuse) would become ambiguous.
        #
        # Both answers come from the same index. This used to list the store twice per
        # write (``_by_hash`` then ``_next_id``), and every listing re-reads every
        # manifest, so the pair dominated commit cost: at 155 generations it was most of
        # a 67ms write. Now the listing happens once per process.
        top, known = self._seen()
        existing = known.get(digest)
        if existing is not None and existing != parent:
            existing_full = content_sha256(self.tree_of(existing))
            incoming_full = content_sha256(tree)
            if existing_full == incoming_full:
                raise StoreError(
                    f"this tree is already generation {existing} (content_hash {digest}); "
                    f"generations are content-addressed, so re-adopting it would create a "
                    f"duplicate. Point a ref at {existing} instead of writing it again."
                )
            raise StoreError(
                f"historical content_hash {digest} is already generation {existing}, "
                f"but the full sha256 differs ({existing_full} != {incoming_full}); "
                f"the 16-character index is not enough to reuse that generation"
            )

        gen_id = f"g{top + 1:04d}"
        d = self.gen_dir(gen_id)
        d.mkdir(parents=True, exist_ok=False)
        extended = False
        try:
            _write_tree_lf(self.surface, tree, d / TREE_DIR)
            if evidence:
                ed = d / EVIDENCE_DIR
                ed.mkdir(parents=True, exist_ok=True)
                for name, body in evidence.items():
                    p = ed / harness_tree.normalize_rel(name)
                    p.parent.mkdir(parents=True, exist_ok=True)
                    p.write_text(str(body), encoding="utf-8")
            gen = Generation(
                id=gen_id,
                parent=parent,
                content_hash=digest,
                kind=kind,
                created_at=time.time(),
                note=note,
                content_sha256=full,
            )
            (d / MANIFEST).write_text(
                json.dumps(gen.to_dict(), indent=2, sort_keys=True), encoding="utf-8"
            )
            # One locked read of both registries, then both writes. The check
            # and the pointer publish reuse the sets that include this id.
            enrolled, registered = self._extend_registries(gen_id)
            extended = True
            self._make_readonly(d)
        except BaseException as exc:
            keep = bool(getattr(exc, "keep_generation", False))
            if not keep:
                with self._generation_lock(gen_id):
                    if not self._generation_is_referenced(gen_id):
                        if extended:
                            try:
                                self._retract_generation(gen_id)
                            except StoreError as rollback:
                                error = StoreError(f"{exc} {rollback}")
                                error.keep_generation = True
                                raise error from exc
                        if not self._generation_is_referenced(gen_id):
                            shutil.rmtree(d, ignore_errors=True)
            raise
        self._observe(gen)
        return gen, enrolled, registered

    def _by_hash(self) -> dict[str, Generation]:
        return {g.content_hash: g for g in self.generations()}

    def find_by_hash(self, digest: str) -> Generation | None:
        """The generation with this content, if the store already holds it."""
        return self._by_hash().get(digest)

    def _next_id(self) -> str:
        """The next free id.

        Only a full listing can tell us the store is untouched by other
        processes, so scan the first time and then trust `_top`: directories are
        immutable and ids only grow, so a cached number can be stale-low but never
        stale-high, and a stale-low number is corrected on the next `_write`.
        """
        if self._top == 0:
            self._top = max((int(g.id[1:]) for g in self.generations()), default=0)
        return f"g{self._top + 1:04d}"

    def _observe(self, gen: Generation) -> None:
        """Remember that `gen` now exists, so later writes skip a full listing."""
        self._top = max(self._top, int(gen.id[1:]))
        self._hashes[gen.content_hash] = gen.id

    def _seen(self) -> tuple[int, dict[str, str]]:
        """The highest id and hash index, listing the store once when unknown.

        A process that has never listed cannot know what another process wrote, so
        the first write pays for one listing and every later write does not. The
        store is small enough that this trades nothing away: a listing is bounded by
        the number of generations, and this makes it once per process instead of
        once per write.
        """
        if self._top == 0:
            self.reread()
        return self._top, self._hashes

    def reread(self) -> None:
        """Replace the cached id index with what is on disk now.

        Call this under ``ref_lock`` before predicting ``g{top+1}``. Leaving
        ``_top`` at zero would make that prediction ``g0001`` on a store that
        already has generations, because a zero means "not loaded yet".
        """
        gens = self.generations()
        self._top = max((int(item.id[1:]) for item in gens), default=0)
        self._hashes = {item.content_hash: item.id for item in gens}

    def _make_readonly(self, d: Path) -> None:
        """Best-effort write protection. POSIX bits do not stop the owner on Windows, so the
        read-only attribute is set there; either way the contract is also enforced in code by
        refusing to write into an existing generation directory.
        """
        for p in sorted(d.rglob("*"), reverse=True):
            try:
                if p.is_file():
                    if os.name != "posix":
                        p.chmod(p.stat().st_mode & ~0o222)
                    else:
                        p.chmod(0o444)
            except OSError:
                pass

    # -- read ------------------------------------------------------------------

    def generations(self) -> list[Generation]:
        """Every generation, oldest first, ordered by numeric id."""
        d = self.generations_dir
        if not d.is_dir():
            return []
        out = []
        for p in d.iterdir():
            if p.is_dir() and _ID.match(p.name) and (p / MANIFEST).is_file():
                try:
                    out.append(Generation.from_dict(json.loads((p / MANIFEST).read_text())))
                except (OSError, ValueError, KeyError):
                    continue
        return sorted(out, key=lambda g: int(g.id[1:]))

    def get(self, gen_id: str) -> Generation:
        m = self.gen_dir(gen_id) / MANIFEST
        if not m.is_file():
            raise StoreError(f"no generation {gen_id!r} in {self.root}")
        return Generation.from_dict(json.loads(m.read_text(encoding="utf-8")))

    def exists(self, gen_id: str) -> bool:
        try:
            return (self.gen_dir(gen_id) / MANIFEST).is_file()
        except StoreError:
            return False

    def tree_of(self, gen_id: str) -> Tree:
        """Read a generation's tree back. This is what a rollout is materialised from."""
        return harness_tree.read_tree(self.surface, self.tree_dir(gen_id))

    def lineage(self, gen_id: str) -> list[Generation]:
        """`gen_id` followed by its ancestors, nearest first."""
        out: list[Generation] = []
        seen: set[str] = set()
        cur: str | None = gen_id
        while cur:
            if cur in seen:
                raise StoreError(f"lineage of {gen_id!r} is cyclic at {cur!r}")
            seen.add(cur)
            g = self.get(cur)
            out.append(g)
            cur = g.parent
        return out

    def children(self, gen_id: str) -> list[Generation]:
        return [g for g in self.generations() if g.parent == gen_id]

    def roots(self) -> list[Generation]:
        return [g for g in self.generations() if not g.parent]

    # -- refs ------------------------------------------------------------------

    def ref_path(self, name: str) -> Path:
        if not _REF.match(name):
            raise StoreError(
                f"invalid ref name {name!r}; lowercase letters, digits, '_' or '-' "
                f"(e.g. 'stable')"
            )
        return self.refs_dir / f"{name}.json"

    def set_ref(
        self,
        name: str,
        gen_id: str,
        *,
        by: str = "",
        reason: str = "",
        trust: Path | str | object | None = None,
        enrolled: set[str] | None = None,
        registered: set[str] | None = None,
    ) -> Ref:
        """Point `name` at `gen_id`. The pointer write is locked and journaled.

        The raw id is checked before the pointer lock and before any lock key
        or lock file. A rejected id is not stripped into a legal one.
        ``enrolled`` and ``registered`` are sets already read under this lock.
        When both are given, the intact check reuses them.
        """
        self._require_generation_id(gen_id)
        with self.ref_lock(name):
            with self._generation_lock(gen_id):
                self._require_intact(gen_id, enrolled, registered)
                self._guard_stable_move(name, gen_id, by=by, trust=trust)
                ref = Ref(
                    name=name, generation=gen_id, updated_at=time.time(), by=by, reason=reason
                )
                self._publish_pointer(name, ref)
                return ref

    def _publish_pointer(self, name: str, ref: Ref) -> None:
        payload = json.dumps(ref.to_dict(), indent=2, sort_keys=True)
        self.refs_dir.mkdir(parents=True, exist_ok=True)
        self._write_durable(self.refs_dir / f"{name}.journal", payload)
        target = self.ref_path(name)
        tmp = target.with_suffix(f".json.{os.getpid()}.tmp")
        self._write_durable(tmp, payload)
        os.replace(tmp, target)

    def _write_durable(self, path: Path, payload: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())

    def _parse_ref_file(self, name: str, path: Path) -> Ref | None:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            generation = str(data["generation"])
        except (OSError, ValueError, KeyError, TypeError):
            return None
        return Ref(
            name=name,
            generation=generation,
            updated_at=float(data.get("updated_at") or 0.0),
            by=str(data.get("by") or ""),
            reason=str(data.get("reason") or ""),
        )

    def recover_ref(self, name: str = "stable") -> Ref | None:
        """Restore a torn pointer from its journal. A valid pointer is left alone."""
        with self.ref_lock(name):
            return self._recover_unlocked(name)

    def _recover_unlocked(self, name: str) -> Ref | None:
        # One registry read for both generations. A read error stops before any
        # mode change or pointer replace. Only the selected generation is then
        # modified; a rejected generation keeps its mode and mark.
        enrolled = self._sha256_enrolled()
        registered = self._format_registered()
        target = self.ref_path(name)
        current = self._parse_ref_file(name, target) if target.is_file() else None
        if current is not None and self._select_generation(current.generation, enrolled, registered):
            self._discard_pointer_tmp(name)
            return current
        journal_path = self.refs_dir / f"{name}.journal"
        journal = self._parse_ref_file(name, journal_path) if journal_path.is_file() else None
        if journal is None or not self._select_generation(journal.generation, enrolled, registered):
            return None
        payload = journal_path.read_text(encoding="utf-8")
        tmp = target.with_suffix(f".json.recover.{os.getpid()}.tmp")
        self._write_durable(tmp, payload)
        os.replace(tmp, target)
        return self._parse_ref_file(name, target)

    def _discard_pointer_tmp(self, name: str) -> None:
        if not self.refs_dir.is_dir():
            return
        prefix = f"{name}.json."
        for path in self.refs_dir.iterdir():
            if path.is_file() and path.name.startswith(prefix) and path.name.endswith(".tmp"):
                path.unlink(missing_ok=True)

    def get_ref(self, name: str = "stable") -> Ref | None:
        p = self.ref_path(name)
        if not p.is_file():
            return None
        parsed = self._parse_ref_file(name, p)
        if parsed is not None:
            return parsed
        restored = self.recover_ref(name)
        if restored is None:
            raise StoreError(f"ref {name!r} is unreadable and has no journal")
        return restored

    def refs(self) -> dict[str, Ref]:
        out: dict[str, Ref] = {}
        if not self.refs_dir.is_dir():
            return out
        for p in sorted(self.refs_dir.glob("*.json")):
            try:
                r = self.get_ref(p.stem)
            except (OSError, ValueError, KeyError, StoreError):
                continue
            if r:
                out[r.name] = r
        return out

    def current(self, name: str = "stable") -> Generation:
        """The generation `name` points at; refuses loudly when nothing is live."""
        ref = self.get_ref(name)
        if ref is None:
            raise StoreError(
                f"no {name!r} ref in {self.root}; point one with set_ref({name!r}, <gen>) "
                f"or promote a generation"
            )
        return self.get(ref.generation)

    def rollback(
        self,
        gen_id: str,
        *,
        name: str = "stable",
        by: str = "rollback",
        trust: Path | str | object | None = None,
    ) -> Ref:
        """Point `name` back at an existing generation. No rebuild, no copy."""
        return self.set_ref(name, gen_id, by=by, reason=f"rolled back to {gen_id}", trust=trust)

    # -- materialise -----------------------------------------------------------

    def materialise(self, gen_id: str, dest: Path) -> Path:
        """Write a generation's tree to `dest`, replacing whatever is there."""
        return _write_tree_lf(self.surface, self.tree_of(gen_id), dest, stubs=True)

    def swap(self, gen_id: str, dest: Path) -> Path:
        """Atomically make `dest` hold `gen_id`, using two renames.

        The new tree is built beside `dest` first, so no reader ever observes a directory
        holding half the old harness and half the new one.
        """
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        staging = dest.parent / f".{dest.name}.staging-{gen_id}-{os.getpid()}"
        retired = dest.parent / f".{dest.name}.retired-{os.getpid()}"
        shutil.rmtree(staging, ignore_errors=True)
        shutil.rmtree(retired, ignore_errors=True)
        self.materialise(gen_id, staging)
        try:
            if dest.exists():
                os.rename(dest, retired)
            os.rename(staging, dest)
        except BaseException:
            shutil.rmtree(staging, ignore_errors=True)
            if retired.exists() and not dest.exists():
                os.rename(retired, dest)
            raise
        shutil.rmtree(retired, ignore_errors=True)
        return dest

    # -- drift -----------------------------------------------------------------

    def verify(self) -> list[str]:
        """Problems that would make the lineage or a ref untrustworthy."""
        problems: list[str] = []
        enrolled: set[str] | None
        registered: set[str] | None
        try:
            enrolled = self._sha256_enrolled()
        except StoreError as exc:
            problems.append(str(exc))
            enrolled = None
        try:
            registered = self._format_registered()
        except StoreError as exc:
            problems.append(str(exc))
            registered = None
        gens = {g.id: g for g in self.generations()}
        for g in gens.values():
            if g.parent and g.parent not in gens:
                problems.append(f"{g.id} names missing parent {g.parent}")
            tree = self.tree_of(g.id)
            actual = content_hash(tree)
            actual_full = content_sha256(tree)
            basis = ""
            if enrolled is not None and registered is not None:
                try:
                    basis = self._digest_basis(
                        g.id, self._raw_manifest(g.id), enrolled, registered
                    )
                except StoreError as exc:
                    message = str(exc)
                    if "could not be read" in message:
                        problems.append(
                            message if message.startswith(g.id) else f"{g.id} {message}"
                        )
                    else:
                        problems.append(f"{g.id} digest source is unknown")
                    basis = ""
            try:
                self._directory_mode_text(g.id)
            except StoreError as exc:
                problems.append(str(exc))
            if not basis:
                continue
            if basis == "unknown":
                problems.append(f"{g.id} digest source is unknown")
                continue
            mismatched = actual != g.content_hash or (
                basis != "legacy" and (not g.content_sha256 or actual_full != g.content_sha256)
            )
            if mismatched:
                problems.append(
                    f"{g.id} tree digests to {actual}, manifest says {g.content_hash} "
                    f"(the generation was modified after it was written)"
                )
        for name, ref in self.refs().items():
            if ref.generation not in gens:
                problems.append(f"ref {name!r} points at missing generation {ref.generation}")
        return problems

    def __iter__(self) -> Iterator[Generation]:
        return iter(self.generations())


def _trust_directory(trust: Path | str | object | None) -> Path | None:
    """Directory that holds the role keys.

    A path is that directory. ``pathlib.Path.root`` is the filesystem anchor
    (``/`` on POSIX), so it must not be read off a Path. A Trust object stores
    the directory on ``.root``.
    """
    if trust is None or trust == "":
        return None
    if isinstance(trust, (str, os.PathLike)):
        return Path(trust)
    root = getattr(trust, "root", None)
    if isinstance(root, (str, os.PathLike)):
        return Path(root)
    return None


def _verify_role_signature(trust_root: Path, role: str, payload: Mapping) -> bool:
    """HMAC over the canonical payload. A fixed-length string is not enough."""
    got = payload.get("signature")
    if not isinstance(got, str) or len(got) != 64:
        return False
    try:
        secret = (Path(trust_root) / f"{role}.key").read_bytes()
    except OSError:
        return False
    body = {name: value for name, value in payload.items() if name != "signature"}
    mac = hmac.new(secret, canonical(body).encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(mac, got)


def open_store(root: Path | str, surface: SurfaceSpec) -> Store:
    """A store handle; the directory is created on first write, not here."""
    return Store(Path(root), surface)


def ensure_ready(root: Path | str, surface: SurfaceSpec) -> Store:
    """Open a store, giving a fresh one a first generation and a stable ref.

    Every read path starts from 'stable', so a store that has never been
    written refuses the first run with "no 'stable' ref" -- which is a fine
    error for a CLI that has an init subcommand, and a dead end for a window
    that has no way to tell the reader to go run one. Seeding the same empty
    base that init writes makes opening the app enough on its own.
    """
    store = open_store(root, surface)
    with store.ref_lock("stable"):
        if store.get_ref("stable") is not None:
            return store
        existing = store.generations()
        if existing:
            if store.library == "production":
                # A production pointer names the unique parentless base. The newest
                # child is not an init, and the guard would refuse it.
                initial = store._trusted_initial()
                if initial is None:
                    raise StoreError(
                        "production init can only publish the trusted initial generation"
                    )
                store.set_ref("stable", initial, by="init", reason="trusted initial generation")
                return store
            # Generations without a pointer happen when a commit skipped the ref;
            # on a research library the newest one is what a reader means by "current".
            store.set_ref("stable", existing[-1].id, by="init", reason="newest generation")
            return store
        gen = store.init(
            tree={a: "" for a in surface.always_on} | {"systemprompt.md": ""},
            kind="base",
            note="empty base",
        )
        store.set_ref("stable", gen.id, by="init", reason="first generation")
        return store


__all__ = [
    "Generation",
    "Ref",
    "Store",
    "StoreError",
    "content_hash",
    "content_sha256",
    "ensure_ready",
    "make_writable",
    "open_store",
    "KINDS",
]
