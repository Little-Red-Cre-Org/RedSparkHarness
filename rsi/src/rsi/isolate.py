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

"""Run one candidate or scorer call behind a user and mount namespace.

The child is a new Python interpreter, not a fork of this process. A fork
would copy the parent's address space, including imported grading data and
signing keys. The parent keeps those keys and only maps the child's user
namespace. Empty bind mounts cover the paths the child must not open. If the
namespace cannot be built, the call is not run in this process.
"""

from __future__ import annotations

import hashlib
import json
import os
import select
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Mapping

CLONE_NEWNS = 0x00020000
CLONE_NEWUSER = 0x10000000
MS_BIND = 4096
MS_REC = 16384
MS_PRIVATE = 1 << 18


class ConfineError(RuntimeError):
    """The call could not be placed behind the filesystem boundary."""


def job_digest(prompt: str, harness: Mapping, model: object, timeout: float) -> str:
    """Digest the prompt, harness, model, and budget sent to a fresh interpreter."""
    body = {
        "harness": {str(key): str(value) for key, value in harness.items()},
        "model": model,
        "prompt": prompt,
        "timeout": float(timeout),
    }
    raw = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _libc():
    import ctypes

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
    import ctypes

    rc = lib.mount(source.encode("utf-8"), target.encode("utf-8"), None, flags, None)
    if rc != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err), target)


def begin_user_namespace() -> None:
    """Enter a new user namespace, or refuse before any candidate work."""
    if os.environ.get("RSI_CONFINE_FAIL") == "1":
        raise OSError("no namespace")
    if os.name != "posix" or not hasattr(os, "unshare"):
        raise OSError("this platform cannot confine a candidate")
    os.unshare(getattr(os, "CLONE_NEWUSER", CLONE_NEWUSER))


def finish_mount_namespace(hide: list[str], workspace: Path, empty_dir: str, empty_file: str) -> None:
    """Hide ``hide`` after the parent has mapped this process."""
    if os.name != "posix" or not hasattr(os, "unshare"):
        raise OSError("this platform cannot confine a candidate")
    os.unshare(getattr(os, "CLONE_NEWNS", CLONE_NEWNS))
    lib = _libc()
    _mount(lib, "none", "/", MS_REC | MS_PRIVATE)
    for raw in hide:
        path = Path(raw)
        source = empty_dir if path.is_dir() else empty_file
        _mount(lib, source, str(path), MS_BIND)
    os.chdir(workspace)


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


def _child_env() -> dict[str, str]:
    allowed = (
        "PATH",
        "HOME",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TMPDIR",
        "TEMP",
        "TMP",
        "SYSTEMROOT",
        "PYTHONPATH",
        "RSI_CONFINE_FAIL",
    )
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    src = str(Path(__file__).resolve().parent.parent)
    current = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = src if not current else src + os.pathsep + current
    env["PYTHONUNBUFFERED"] = "1"
    return env


def _read_line(fd: int, deadline: float) -> bytes:
    buf = b""
    while b"\n" not in buf:
        remain = deadline - time.monotonic()
        if remain <= 0:
            raise TimeoutError("candidate confinement timed out")
        ready, _, _ = select.select([fd], [], [], remain)
        if not ready:
            raise TimeoutError("candidate confinement timed out")
        piece = os.read(fd, 65536)
        if not piece:
            break
        buf += piece
    return buf.split(b"\n", 1)[0]


def _map_child(pid: int) -> None:
    proc = Path(f"/proc/{pid}")
    (proc / "setgroups").write_text("deny\n", encoding="ascii")
    (proc / "uid_map").write_text(f"0 {os.geteuid()} 1\n", encoding="ascii")
    (proc / "gid_map").write_text(f"0 {os.getegid()} 1\n", encoding="ascii")


def _stop(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        try:
            proc.kill()
        except OSError:
            pass
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass


def run_confined(
    *,
    hide: list[Path],
    workspace: Path,
    timeout: float,
    job: dict,
) -> dict:
    """Run ``job`` in a fresh interpreter that cannot open ``hide``.

    The returned object is the child's report. A setup failure raises
    ``ConfineError`` and does not run the job in this process.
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
    spec = {
        "hide": [str(path) for path in covers],
        "workspace": str(Path(workspace).resolve()),
        "empty_dir": str(empty_dir),
        "empty_file": str(empty_file),
        "job": job,
    }
    proc = subprocess.Popen(
        [sys.executable, "-u", "-m", "rsi.candidate_child"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=str(Path(workspace).resolve()),
        env=_child_env(),
        start_new_session=True,
    )
    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
    errors: list[bytes] = []

    def _drain() -> None:
        try:
            errors.append(proc.stderr.read())
        except OSError:
            pass

    drain = threading.Thread(target=_drain, daemon=True)
    drain.start()
    deadline = time.monotonic() + limit
    try:
        proc.stdin.write(json.dumps(spec, ensure_ascii=False).encode("utf-8") + b"\n")
        proc.stdin.flush()
        ready_raw = _read_line(proc.stdout.fileno(), deadline)
        try:
            ready = json.loads(ready_raw.decode("utf-8"))
        except ValueError as exc:
            raise ConfineError("candidate confinement returned no result") from exc
        if not isinstance(ready, dict) or not ready.get("ready"):
            detail = ready.get("error") if isinstance(ready, dict) else ""
            raise ConfineError(str(detail or "candidate confinement was not established"))
        _map_child(proc.pid)
        proc.stdin.write(b'{"go": true}\n')
        proc.stdin.flush()
        raw = _read_line(proc.stdout.fileno(), deadline)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except ValueError as exc:
            raise ConfineError("candidate confinement returned no result") from exc
        if not isinstance(payload, dict) or not payload.get("confined"):
            detail = payload.get("error") if isinstance(payload, dict) else ""
            raise ConfineError(str(detail or "candidate confinement was not established"))
        if payload.get("interpreter") != "fresh" or payload.get("boundary") != "user-mount-namespace":
            raise ConfineError("candidate confinement was not a fresh interpreter")
        if not isinstance(payload.get("value"), dict):
            raise ConfineError("confined call did not return an object")
        return payload
    except TimeoutError as exc:
        raise ConfineError("candidate confinement timed out") from exc
    except OSError as exc:
        detail = b"".join(errors).decode("utf-8", errors="replace")[-400:]
        raise ConfineError(f"candidate confinement refused the run: {exc} {detail}") from exc
    finally:
        try:
            proc.stdin.close()
        except OSError:
            pass
        _stop(proc)
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except OSError:
                pass
        drain.join(timeout=2)
        if proc.stderr is not None:
            try:
                proc.stderr.close()
            except OSError:
                pass
        try:
            import shutil

            shutil.rmtree(cover_dir, ignore_errors=True)
        except Exception:
            pass


__all__ = [
    "ConfineError",
    "begin_user_namespace",
    "finish_mount_namespace",
    "job_digest",
    "run_confined",
]
