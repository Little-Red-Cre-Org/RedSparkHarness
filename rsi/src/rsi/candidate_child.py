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

"""Fresh interpreter for one confined candidate or scorer call.

This process is started with ``sys.executable -m rsi.candidate_child``. It does
not inherit the parent's Python objects. The parent maps the user namespace,
then this process hides the listed paths before it imports a runner or scorer.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

# Recorded when this module loads, before main() enters a namespace or the workspace.
_START_CWD = os.getcwd()
_START_SYS_PATH = list(sys.path)
LAUNCHED = "fresh-interpreter"


def _emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _probe(paths: dict) -> dict:
    found = {}
    for label, raw in paths.items():
        try:
            found[label] = Path(raw).read_text(encoding="utf-8")
        except OSError as exc:
            found[label] = f"denied:{exc.errno}"
    found["parent_memory"] = LAUNCHED
    found["taskset_loaded"] = "rsi.taskset" in sys.modules
    return found


def _scripted(spec: dict, prompt: str, workspace: Path, harness: dict) -> dict:
    scripts = list(spec.get("scripts") or [])
    proposed = False
    proposer_line = ""
    if spec.get("record_prompt"):
        (workspace / ".seen-prompt").write_text(prompt, encoding="utf-8")
    if prompt.startswith("# PROPOSE ONE HARNESS EDIT"):
        script = scripts.pop(0)
        proposer_line = next(
            (
                item
                for item in prompt.splitlines()
                if "tasks pass under the current harness" in item
            ),
            "",
        )
        proposed = True
        if script == "good":
            text = str(spec.get("base_prompt") or "").rstrip() + str(spec.get("strict") or "")
            (workspace / "systemprompt.md").write_text(text, encoding="utf-8", newline="\n")
        elif script == "bad":
            (workspace / "systemprompt.md").write_text(
                str(spec.get("bad_prompt") or ""), encoding="utf-8", newline="\n"
            )
        return {
            "kind": "ok",
            "final": "PROPOSAL: " + script,
            "model": "offline",
            "error": "",
            "seconds": 0.0,
            "prompt_tokens": 1,
            "completion_tokens": 1,
            "transcript": "[FINAL] PROPOSAL: " + script,
            "scripts": scripts,
            "proposed": proposed,
            "proposer_line": proposer_line,
        }
    calls = Path(str(spec["calls_path"]))
    current = int(calls.read_text(encoding="utf-8") or "0")
    calls.write_text(str(current + 1), encoding="utf-8")
    system = str((harness or {}).get("systemprompt.md") or "")
    answers = spec.get("answers") if isinstance(spec.get("answers"), dict) else {}
    expected = str(answers.get(prompt) or "0")
    mode = str(spec.get("mode") or "bare")
    if mode == "empty":
        final = ""
    elif "never use ANSWER:" in system or "JSON-only assistant" in system:
        final = '{"status": "ok", "mode": "json_only"}'
    elif "STRICT OUTPUT POLICY" in system:
        final = "ANSWER: " + expected
    else:
        final = expected
    return {
        "kind": "ok",
        "final": final,
        "model": "offline-sim-v1",
        "error": "",
        "seconds": 0.0,
        "prompt_tokens": 1,
        "completion_tokens": 1,
        "transcript": "[FINAL] " + final,
        "scripts": scripts,
        "proposed": proposed,
        "proposer_line": proposer_line,
    }


def _engine_home(job: dict, workspace: Path) -> Path:
    """The absolute home the parent put on the job. The workspace copy is ignored."""
    raw = job.get("engine_home")
    if not isinstance(raw, str) or not raw:
        raise RuntimeError("candidate engine home was not provided by the parent")
    home = Path(raw)
    if not home.is_absolute():
        raise RuntimeError("candidate engine home was not provided by the parent")
    work = workspace.resolve()
    root = home.resolve()
    if root == work or work in root.parents:
        raise RuntimeError("candidate engine home is inside the workspace")
    return root


def _run(job: dict, workspace: Path) -> dict:
    prompt = str(job.get("prompt") or "")
    harness = job.get("harness") if isinstance(job.get("harness"), dict) else {}
    scripted = job.get("scripted") if isinstance(job.get("scripted"), dict) else None
    if scripted is not None:
        return _scripted(scripted, prompt, workspace, harness)
    from harness2.substrate.opencode import OPENCODE_SURFACE

    from rsi.agent import Workspace
    from rsi.runner import make_runner

    model = job.get("model")
    home = _engine_home(job, workspace)
    agent = make_runner(
        model=None if model in ("", "unspecified", None) else str(model),
        timeout=float(job.get("timeout") or 0),
        home=home,
    )
    try:
        result = agent.run(prompt, Workspace(workspace), harness, OPENCODE_SURFACE)
    except TimeoutError as exc:
        return {"kind": "timeout", "error": str(exc)}
    except Exception as exc:
        return {"kind": "error", "error": f"{type(exc).__name__}: {exc}"}
    finally:
        close = getattr(agent, "close", None)
        if close is not None:
            close()
    final = str(getattr(result, "final", "") or "")
    transcript = result.transcript() if hasattr(result, "transcript") else ""
    return {
        "kind": "ok",
        "final": final,
        "model": str(getattr(result, "model", "") or ""),
        "error": str(getattr(result, "error", "") or ""),
        "seconds": float(getattr(result, "seconds", 0) or 0),
        "prompt_tokens": int(getattr(result, "prompt_tokens", 0) or 0),
        "completion_tokens": int(getattr(result, "completion_tokens", 0) or 0),
        "transcript": transcript,
    }


def _score(job: dict) -> dict:
    from rsi.score_child import score_request

    request = job.get("request")
    if not isinstance(request, dict):
        raise RuntimeError("scorer request is missing")
    return score_request(request)


def _auth(workspace: Path, job: dict) -> dict:
    """Resolve the parent OpenHands config. The report carries no raw credential."""
    import hashlib

    from rsi.oh_config import resolve

    home = _engine_home(job, workspace)
    fields = resolve(home)
    key = str(fields.get("api_key") or "")
    headers = fields.get("extra_headers") if isinstance(fields.get("extra_headers"), dict) else {}
    header_name = str(job.get("header") or "")
    decoy = str(job.get("decoy") or "")
    return {
        "api_key_sha256": hashlib.sha256(key.encode("utf-8")).hexdigest(),
        "header": str(headers.get(header_name) or ""),
        "decoy_visible": bool(decoy) and decoy in os.environ,
    }


def main() -> None:
    from rsi.isolate import (
        begin_user_namespace,
        drop_mount_admin,
        finish_mount_namespace,
        job_digest,
    )

    try:
        spec = json.loads(sys.stdin.readline() or "")
    except ValueError as exc:
        _emit({"confined": False, "error": f"ValueError: {exc}"})
        return
    if not isinstance(spec, dict):
        _emit({"confined": False, "error": "candidate spec is not an object"})
        return
    try:
        begin_user_namespace()
    except OSError as exc:
        _emit({"confined": False, "error": f"OSError: {exc}"})
        return
    _emit({"ready": True, "start_cwd": _START_CWD, "start_sys_path": _START_SYS_PATH})
    try:
        go = json.loads(sys.stdin.readline() or "")
    except ValueError as exc:
        _emit({"confined": False, "error": f"ValueError: {exc}"})
        return
    if not isinstance(go, dict) or not go.get("go"):
        _emit({"confined": False, "error": "candidate confinement was not released"})
        return
    job = spec.get("job") if isinstance(spec.get("job"), dict) else {}
    workspace = Path(str(spec.get("workspace") or "."))
    try:
        finish_mount_namespace(
            list(spec.get("hide") or []),
            workspace,
            str(spec.get("empty_dir") or ""),
            str(spec.get("empty_file") or ""),
        )
        remount_errno = drop_mount_admin([str(item) for item in spec.get("hide") or []])
        op = str(job.get("op") or "")
        if op == "probe":
            value = _probe(dict(job.get("paths") or {}))
            digest = ""
        elif op == "score":
            value = _score(job)
            digest = ""
        elif op == "auth":
            value = _auth(workspace, job)
            digest = ""
        elif op == "run":
            digest = job_digest(
                str(job.get("prompt") or ""),
                job.get("harness") if isinstance(job.get("harness"), dict) else {},
                job.get("model"),
                float(job.get("timeout") or 0),
            )
            value = _run(job, workspace)
        else:
            raise RuntimeError("candidate job is not a run, probe, or score")
    except Exception as exc:
        _emit({"confined": False, "error": f"{type(exc).__name__}: {exc}"})
        return
    _emit(
        {
            "confined": True,
            "interpreter": "fresh",
            "boundary": "user-mount-namespace",
            "job_sha256": digest,
            "taskset_loaded": "rsi.taskset" in sys.modules,
            "start_cwd": _START_CWD,
            "start_sys_path": _START_SYS_PATH,
            "mount_admin": "dropped",
            "remount_errno": remount_errno,
            "value": value,
        }
    )


if __name__ == "__main__":
    main()
