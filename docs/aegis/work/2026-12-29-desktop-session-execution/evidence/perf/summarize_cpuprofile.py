#!/usr/bin/env python3
"""Summarize self time in a Node CPU profile."""

import json
import sys
from collections import defaultdict
from pathlib import Path

profile = json.loads(Path(sys.argv[1]).read_text())
nodes = {node["id"]: node for node in profile["nodes"]}
self_time = defaultdict(int)

for sample, delta in zip(profile.get("samples", []), profile.get("timeDeltas", []), strict=False):
    node = nodes[sample]
    frame = node["callFrame"]
    name = frame.get("functionName") or "(anonymous)"
    url = frame.get("url") or ""
    line = frame.get("lineNumber", -1) + 1
    self_time[(name, url, line)] += delta

for (name, url, line), micros in sorted(self_time.items(), key=lambda item: item[1], reverse=True)[:40]:
    print(f"{micros / 1000:10.3f} ms  {name}  {url}:{line}")
