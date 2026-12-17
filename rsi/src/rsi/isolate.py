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

"""Run one candidate call where secret paths cannot be opened.

The parent keeps its own mounts and its signing keys. The child is a forked
process in a new user and mount namespace. Empty bind mounts cover the trust
store, the credential directory, and the task-source file. If that namespace
cannot be built, the call is not run in the parent.

A fork copies the parent's address space. Covering a file does not wipe
objects the parent had already imported. Callers must not pass hidden answers
into the callable, and a failed setup must not fall back to an unconfined run.
"""

from __future__ import annotations

import ctypes
import json
import os
import select
import signal
import tempfile
import time
from pathlib import Path
from typing import Callable

CLONE_NEWNS = 0x00020000
CLONE_NEWUSER = 0x10000000
MS_BIND = 4096
MS_REC = 16384
MS_PRIVATE = 1 << 18


class ConfineError(RuntimeError):
    """The candidate could not be placed behind the filesystem boundary."""


def _libc():
    lib = ctypes.CDLL(None, use_errno=True)
    lib.mount.argtypes = [
        ctypes.c_char_p,
        ctypes.c_char_p,
        ctypes.c_char_p,
        ctypes.c_ulong,
        ctypes.c_void_p,
    ]
    lib.mount.restype = ctypes.c_int
    return lib


def _mount(lib, source: str, target: str, flags: int) -> None:
    rc = lib.mount(source.encode("utf-8"), target.encode("utf-8"), None, flags, None)
    if rc != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err), target)


def _write_all(fd: int, payload: bytes) -> None:
    view = memoryview(payload)
    while view:
        wrote = os.write(fd, view)
        if wrote <= 0:
            raise OSError("short write")
        view = view[wrote:]


def _read_until(fd: int, deadline: float) -> bytes:
    chunks: list[bytes] = []
    while True:
        remain = deadline - time.monotonic()
        if remain <= 0:
            raise TimeoutError("candidate confinement timed out")
        ready, _, _ = select.select([fd], [], [], remain)
        if not ready:
            raise TimeoutError("candidate confinement timed out")
        piece = os.read(fd, 65536)
        if not piece:
            return b"".join(chunks)
        chunks.append(piece)


def _covers(hide: list[Path], workspace: Path) -> list[Path]:
    work = workspace.resolve()
    covered: list[Path] = []
    seen: set[Path] = set()
    for raw in hide:
        path = Path(raw).resolve()
        if path in seen:
            continue
        seen.add(path)
        if path == work or work in path.parents or path in work.parents:
            raise ConfineError("confinement would hide the candidate workspace")
        if path.is_symlink():
            raise ConfineError("confinement refuses a symlink cover")
        if not path.exists():
            raise ConfineError(f"confinement cover does not exist: {path}")
        covered.append(path)
    if not covered:
        raise ConfineError("confinement has nothing to hide")
    return covered


def _reap(pid: int) -> None:
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
    try:
        os.waitpid(pid, 0)
    except OSError:
        pass


def run_confined(call: Callable[[], dict], *, hide: list[Path], workspace: Path, timeout: float) -> dict:
    """Return ``call()`` from a child that cannot open ``hide``.

    ``call`` must return a JSON object. A setup failure raises ``ConfineError``
    and does not invoke ``call`` in this process.
    """
    if os.name != "posix" or not hasattr(os, "fork") or not hasattr(os, "unshare"):
        raise ConfineError("this platform cannot confine a candidate; refusing the run")
    covers = _covers(hide, Path(workspace))
    limit = float(timeout)
    if limit <= 0:
        raise ConfineError("confinement timeout must be positive")
    cover_dir = Path(tempfile.mkdtemp(prefix="rsi-cover-"))
    empty_dir = cover_dir / "empty-dir"
    empty_file = cover_dir / "empty-file"
    empty_dir.mkdir(mode=0o755)
    empty_file.write_bytes(b"")
    os.chmod(empty_file, 0o644)
    ready_r, ready_w = os.pipe()
    go_r, go_w = os.pipe()
    result_r, result_w = os.pipe()
    pid = os.fork()
    if pid == 0:
        try:
            os.close(ready_r)
            os.close(go_w)
            os.close(result_r)
            os.unshare(getattr(os, "CLONE_NEWUSER", CLONE_NEWUSER))
            os.write(ready_w, b"R")
            if os.read(go_r, 1) != b"G":
                os._exit(2)
            os.unshare(getattr(os, "CLONE_NEWNS", CLONE_NEWNS))
            lib = _libc()
            _mount(lib, "none", "/", MS_REC | MS_PRIVATE)
            for path in covers:
                source = empty_dir if path.is_dir() else empty_file
                _mount(lib, str(source), str(path), MS_BIND)
            os.chdir(Path(workspace))
            value = call()
            if not isinstance(value, dict):
                raise ConfineError("confined call did not return an object")
            _write_all(result_w, json.dumps({"confined": True, "value": value}).encode("utf-8"))
            os.close(result_w)
            os._exit(0)
        except BaseException as exc:
            try:
                _write_all(
                    result_w,
                    json.dumps({"confined": False, "error": f"{type(exc).__name__}: {exc}"}).encode("utf-8"),
                )
                os.close(result_w)
            except Exception:
                pass
            os._exit(1)
    os.close(ready_w)
    os.close(go_r)
    os.close(result_w)
    deadline = time.monotonic() + limit
    try:
        ready, _, _ = select.select([ready_r], [], [], max(0.0, deadline - time.monotonic()))
        if not ready or os.read(ready_r, 1) != b"R":
            raise ConfineError("candidate confinement did not become ready")
        proc = Path(f"/proc/{pid}")
        (proc / "setgroups").write_text("deny\n", encoding="ascii")
        (proc / "uid_map").write_text(f"0 {os.geteuid()} 1\n", encoding="ascii")
        (proc / "gid_map").write_text(f"0 {os.getegid()} 1\n", encoding="ascii")
        os.write(go_w, b"G")
        raw = _read_until(result_r, deadline)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except ValueError as exc:
            raise ConfineError("candidate confinement returned no result") from exc
        if not isinstance(payload, dict) or not payload.get("confined"):
            detail = payload.get("error") if isinstance(payload, dict) else ""
            raise ConfineError(str(detail or "candidate confinement was not established"))
        value = payload.get("value")
        if not isinstance(value, dict):
            raise ConfineError("confined call did not return an object")
        return value
    except TimeoutError as exc:
        raise ConfineError("candidate confinement timed out") from exc
    finally:
        for fd in (ready_r, go_w, result_r):
            try:
                os.close(fd)
            except OSError:
                pass
        _reap(pid)
        try:
            import shutil

            shutil.rmtree(cover_dir, ignore_errors=True)
        except Exception:
            pass


__all__ = ["ConfineError", "run_confined"]
