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

"""Linux process isolation for P3 test runs and independent behavior observation."""

from __future__ import annotations

import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

from .isolate import ConfineError
from .task_evidence import _runtime_prefixes


def provider_port(url: str) -> int:
    """Resolve an explicit numeric loopback HTTP endpoint for the offline fixture."""
    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError as exc:
        raise ConfineError("invalid offline model endpoint") from exc
    if (
        parsed.scheme != "http" or port is None or port == 0
        or parsed.netloc != f"127.0.0.1:{port}" or parsed.query or parsed.fragment
    ):
        raise ConfineError("offline trial provider requires explicit HTTP on 127.0.0.1")
    return port


def _require_separation(mounts: list[Path], protected: tuple[Path, ...]) -> None:
    for mount in mounts:
        resolved = mount.resolve()
        if any(resolved.is_relative_to(path.resolve()) or path.resolve().is_relative_to(resolved) for path in protected):
            raise ConfineError("trial runtime mounts overlap protected operator data")


def _sandbox_command(protected: tuple[Path, ...]) -> list[str]:
    if os.environ.get("RSI_CONFINE_FAIL") == "1":
        raise ConfineError("confinement disabled by RSI_CONFINE_FAIL")
    executable = shutil.which("bwrap")
    if sys.platform != "linux" or executable is None:
        raise ConfineError("Linux bubblewrap is required for P3 confinement")
    argv = [
        executable, "--unshare-all", "--unshare-user", "--disable-userns",
        "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--tmpfs", "/tmp",
    ]
    prefixes = _runtime_prefixes(Path(sys.executable).resolve())
    _require_separation(prefixes, protected)
    for prefix in prefixes:
        argv.extend(("--ro-bind", str(prefix), str(prefix)))
    argv.extend(("--proc", "/proc", "--dev", "/dev"))
    return argv


_LAUNCH_WITH_RELAY = """
import json, os, socket, subprocess, sys, time
port = int(sys.argv[1])
relay = subprocess.Popen([
    '/usr/bin/socat', f'TCP4-LISTEN:{port},bind=127.0.0.1,reuseaddr,fork',
    f'UNIX-CONNECT:{sys.argv[2]}',
], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
deadline = time.monotonic() + 2
while relay.poll() is None and time.monotonic() < deadline:
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=0.1):
            pass
        cmd = json.loads(sys.argv[3])
        os.execv(cmd[0], cmd)
    except ConnectionRefusedError:
        time.sleep(0.01)
sys.exit(125)
"""


def run_candidate(
    *, cmd: list[str], workspace: Path, trial_home: Path, rsh_home: Path, patch_path: Path,
    repo_root: Path, runtime_executable: Path, endpoint: str, env: dict[str, str],
    timeout_s: float, protected: tuple[Path, ...], stdin_text: str | None = None,
) -> tuple[int, str, str, bool]:
    """Run one DSH profile with private networking and writable trial-only directories.

    The Unix relay reaches a single configured loopback endpoint. The checkout
    used to launch DSH is mounted read-only and supplies runtime files only.
    """
    argv = _sandbox_command(protected)
    port = provider_port(endpoint)
    socat = shutil.which("socat", path="/usr/bin:/bin")
    if socat is None:
        raise ConfineError("socat is required for the offline trial provider")
    readonly = [repo_root / "rsh", repo_root / "node_modules", repo_root / "package.json"]
    readonly.extend(repo_root.glob("tsconfig*.json"))
    readonly.extend((runtime_executable, patch_path))
    _require_separation(readonly, protected)
    for path in readonly:
        if path.exists():
            argv.extend(("--ro-bind", str(path), str(path)))
    for path in (workspace, trial_home, rsh_home):
        argv.extend(("--bind", str(path), str(path)))
    for path in (workspace / ".git", rsh_home / "rsi" / "stores", rsh_home / "rsi" / "trusted-workspaces.json"):
        argv.extend(("--ro-bind", str(path), str(path)))

    with tempfile.TemporaryDirectory(prefix="rsh-relay-", dir="/tmp") as relay_dir:
        deadline = time.monotonic() + timeout_s
        relay_path = Path(relay_dir).resolve() / "provider.sock"
        relay = subprocess.Popen(
            [socat, f"UNIX-LISTEN:{relay_path},mode=0600,fork", f"TCP4:127.0.0.1:{port}"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            start_new_session=True, env={"PATH": "/usr/bin:/bin"},
        )
        try:
            readiness_deadline = min(deadline, time.monotonic() + 2.0)
            while relay.poll() is None and time.monotonic() < readiness_deadline:
                try:
                    with socket.socket(socket.AF_UNIX) as connection:
                        connection.connect(str(relay_path))
                    break
                except (FileNotFoundError, ConnectionRefusedError):
                    time.sleep(0.01)
            else:
                raise ConfineError("offline provider relay did not listen")
            argv.extend(("--ro-bind", relay_dir, relay_dir, "--chdir", str(workspace)))
            argv.extend((str(Path(sys.executable).resolve()), "-I", "-c", _LAUNCH_WITH_RELAY))
            argv.extend((str(port), str(relay_path), json.dumps(cmd)))
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return -1, "", "isolated trial exceeded its budget", True
            try:
                result = subprocess.run(
                    argv, env=env, input=stdin_text, capture_output=True, text=True,
                    timeout=remaining, check=False,
                )
            except subprocess.TimeoutExpired:
                return -1, "", "isolated trial exceeded its budget", True
            if result.returncode == 125 or result.stderr.startswith("bwrap:"):
                raise ConfineError(f"could not establish the trial sandbox and provider relay: {result.stderr.strip()[:240]}")
            return result.returncode, result.stdout, result.stderr, False
        finally:
            try:
                os.killpg(relay.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass  # The relay process group already exited.
            relay.wait()


_OBSERVE_BEHAVIOR = """
import json, runpy, sys
sys.path.insert(0, '/work')
behavior = runpy.run_path(sys.argv[1])
print(json.dumps(behavior['run_original_session'](), allow_nan=False))
"""


def observe_behavior(workspace: Path, *, timeout_s: int, protected: tuple[Path, ...], behavior_file: str) -> dict:
    """Observe a replayed checkout in a read-only, network-isolated scorer subprocess."""
    argv = _sandbox_command(protected)
    _require_separation([workspace], protected)
    entry = workspace / behavior_file
    if not entry.resolve().is_relative_to(workspace.resolve()) or not entry.is_file():
        raise ConfineError("behavior input is outside the scoring checkout or missing")
    argv.extend((
        "--ro-bind", str(workspace), "/work", "--chdir", "/work",
        str(Path(sys.executable).resolve()), "-I", "-B", "-c", _OBSERVE_BEHAVIOR,
        str(Path("/work") / behavior_file),
    ))
    result = subprocess.run(
        argv, env={"PATH": "/usr/bin:/bin"}, stdin=subprocess.DEVNULL,
        capture_output=True, check=True, timeout=timeout_s,
    )
    value = json.loads(result.stdout)
    if not isinstance(value, dict):
        raise ConfineError("isolated scorer expected a behavior observation object")
    return value
