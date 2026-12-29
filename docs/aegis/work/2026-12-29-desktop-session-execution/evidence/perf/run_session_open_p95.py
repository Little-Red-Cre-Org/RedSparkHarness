#!/usr/bin/env python3
"""Collect fresh-process Session-open samples and summarize p50/p95/max."""

import json
import math
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[6]
OUT = Path(__file__).resolve().parent
RUNS = 10
COMMAND = [
    "pnpm", "exec", "vitest", "run", "--config", "config/vitest/bench.config.ts",
    "rsh/Tests/benchmarks/session-open", "-t",
    "profiles all four phases under normal heap|produces first Host history within|resumes a cold Agent within",
]
METRICS = ["totalMs", "openMs", "readMs", "sessionRestoreMs", "projectionMs", "cpuUserMs", "retainedHeapMb", "peakRssMb"]


def percentile(values, q):
    ordered = sorted(values)
    return ordered[max(0, math.ceil(q * len(ordered)) - 1)]


def main():
    samples = {}
    for index in range(RUNS):
        proc = subprocess.run(COMMAND, cwd=ROOT, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        log = OUT / f"session-open-p95-run-{index + 1:02d}.log"
        log.write_text(proc.stdout, encoding="utf-8")
        if proc.returncode != 0:
            print(f"run {index + 1} failed: {log}", file=sys.stderr)
            return 1
        for line in proc.stdout.splitlines():
            if not line.startswith('{"benchmark":"session-open/'):
                continue
            row = json.loads(line)
            name = row["benchmark"]
            result = row.get("result")
            if result is None:
                continue
            for metric in METRICS:
                if metric in result:
                    samples.setdefault(name, {}).setdefault(metric, []).extend(result[metric]["samples"])
                elif metric in row.get("phases", {}):
                    samples.setdefault(name, {}).setdefault(metric, []).append(row["phases"][metric])
    summary = {}
    for name, metrics in sorted(samples.items()):
        summary[name] = {}
        for metric, values in sorted(metrics.items()):
            summary[name][metric] = {
                "count": len(values),
                "p50": percentile(values, 0.50),
                "p95": percentile(values, 0.95),
                "max": max(values),
            }
    (OUT / "session-open-p95-summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
