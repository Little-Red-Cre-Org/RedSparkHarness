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

"""Score one sealed answer in a process that never sees the candidate workspace.

The parent passes answer bytes, the execution receipt, the frozen task
snapshot, and a trust directory that holds only the scorer key. This process
does not load the live task bank and does not hold the execution signing key.
"""

from __future__ import annotations

import base64
import hashlib
import json
import sys

from .contracts import FORMAT_VERSION, SCORER_VERSION, sha256_canonical
from .taskset import grade_expected
from .trials import (
    Trust,
    task_full_digest,
    task_input_digest,
    task_output_digest,
)


def score_request(req: dict) -> dict:
    answer = base64.b64decode(req["answer_b64"])
    receipt = req["receipt"]
    trust = Trust(req["trust_root"])
    answer_sha = hashlib.sha256(answer).hexdigest()
    status = str(receipt.get("status") or "")
    identity = receipt.get("identity") if isinstance(receipt.get("identity"), dict) else {}
    supplied = str(req.get("execution_sha256") or "")
    computed = sha256_canonical(receipt) if isinstance(receipt, dict) else ""
    # The parent passes the digest of the canonical execution.json bytes.
    # Recomputing from a re-indented document would not be that file.
    execution_sha = supplied or computed
    base = {
        "contract": "ScoreReceipt",
        "format_version": FORMAT_VERSION,
        "signer": "scorer",
        "scorer_version": SCORER_VERSION,
        "binding_digest": str(identity.get("binding_digest") or ""),
        "execution_sha256": execution_sha,
        "answer_sha256": answer_sha,
        "batch_id": str(req.get("batch_id") or ""),
        "tree_sha256": str(req.get("tree_sha256") or ""),
        "task_id": str(req.get("task_id") or ""),
        "scoreable": False,
        "passed": False,
        "value_ok": False,
        "shape": "rejected",
        "status": status or "rejected",
        "hidden": True,
        "synthetic": False,
    }
    if supplied and computed and supplied != computed:
        base["status"] = "checksum"
        return _sign(trust, base)
    if receipt.get("contract") != "ExecutionReceipt":
        base["status"] = "not-execution"
        return _sign(trust, base)
    # The parent verifies the execution HMAC. This process has no execution key.
    if answer_sha != receipt.get("answer_sha256") or len(answer) != int(receipt.get("answer_bytes") or -1):
        base["status"] = "checksum"
        return _sign(trust, base)
    if identity.get("scorer_version") != SCORER_VERSION or identity.get("format_version") != FORMAT_VERSION:
        base["status"] = "old-format"
        return _sign(trust, base)
    if status != "finished" or not answer.strip():
        base["status"] = status or "empty"
        return _sign(trust, base)
    if identity.get("task_id") and identity.get("task_id") != base["task_id"]:
        base["status"] = "crossed-task"
        return _sign(trust, base)
    snapshot = req.get("task_snapshot")
    files = snapshot.get("files") if isinstance(snapshot, dict) else None
    prompt = snapshot.get("prompt") if isinstance(snapshot, dict) else None
    expected = snapshot.get("expected") if isinstance(snapshot, dict) else None
    if (
        not isinstance(snapshot, dict)
        or not isinstance(files, dict)
        or not isinstance(prompt, str)
        or not isinstance(expected, str)
        or str(snapshot.get("id") or "") != base["task_id"]
    ):
        base["status"] = "no-snapshot"
        return _sign(trust, base)
    live_input = task_input_digest(base["task_id"], prompt, files)
    live_output = task_output_digest(expected)
    live_full = task_full_digest(base["task_id"], prompt, files, expected)
    if (
        identity.get("task_digest") != live_input
        or identity.get("task_output_digest") != live_output
        or identity.get("task_full_digest") != live_full
    ):
        base["status"] = "task-changed"
        return _sign(trust, base)
    graded = grade_expected(expected, answer.decode("utf-8", errors="replace"))
    base.update(
        scoreable=True,
        passed=bool(graded["passed"]),
        value_ok=bool(graded["value_ok"]),
        shape=str(graded["shape"]),
        status="finished",
    )
    return _sign(trust, base)


def _sign(trust: Trust, payload: dict) -> dict:
    """Sign the score, including the digest of the score body itself.

    ``score_sha256`` is the canonical digest of every field except the
    signature. The HMAC covers that digest, the execution receipt digest,
    and the answer digest. The file on disk has to be those exact bytes.
    """
    body = {key: value for key, value in payload.items() if key not in ("signature", "score_sha256")}
    body["score_sha256"] = sha256_canonical(body)
    body["signature"] = trust.sign("scorer", body)
    return body


def main() -> None:
    req = json.loads(sys.stdin.read() or "{}")
    json.dump(score_request(req), sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
