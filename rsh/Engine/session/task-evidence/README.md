---
description: "Opt-in post-task minimal redacted TaskEvidence.v1 exporter, redaction-whitelist validator, revocation store, and append-only audit logger for Native Headless and SDK sessions."
kind: "package-reference"
---

# @redspark/rsh-task-evidence

English | [中文](README.zh.md)

## Summary

`@redspark/rsh-task-evidence` provides the `taskEvidence` Native Host service for exporting minimal, whitelist-redacted `TaskEvidence.v1` artifacts strictly after a Headless or SDK task settles and only when explicitly authorized by a user-controlled grant under `$RSH_HOME`. Export is disabled by default (`enabled: false`), refuses repository-local `.rsi/` directories and symlinked paths, mints random non-session-derived `tev_` identifiers, rejects sensitive patterns, session markers, home paths, overlong strings, and unknown fields without stripping, enforces grant time windows and revocations, preserves append-only `audit.jsonl` records across sample deletion, and never alters the user task exit code on export failure.

## Table of Contents

- [Use this package](#use-this-package)
- [Dev Note](#dev-note)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Install the Provider in a native Headless or SDK profile. Default profile templates keep `enabled: false`; enable export explicitly through a profile patch paired with a valid workspace grant in `<evidenceRoot>/grants.json`.

```json
{
  "id": "task-evidence",
  "plugin": "@redspark/rsh-task-evidence",
  "scope": "root",
  "config": {
    "enabled": false
  }
}
```

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Master switch; `false` skips all post-task evidence writes |
| `rshHome` | `$RSH_HOME` or `~/.redspark` | User-controlled root hosting `rsi/evidence/` |
| `evidenceRoot` | `<rshHome>/rsi/evidence` | Symlink-free directory outside the workspace and Git root for `samples/` and `audit.jsonl` |
| `grantsPath` | `<evidenceRoot>/grants.json` | Explicit workspace export authorization registry |
| `revocationsPath` | `<evidenceRoot>/revocations.json` | Grant revocation list (`RevocationList.v1`) forbidding export and replay |
| `maxMetadataBytes` | `65536` | UTF-8 byte ceiling for grant, revocation, and evidence JSON files |

Configuration is validated with strict Zod schemas at plugin load; unknown fields or invalid limits fail boot immediately.

<a id="dev-note"></a>
## Dev Note

No invariant companion is published: the service is stateless between calls and serializes disk mutations under `<evidenceRoot>/store.lock` with atomic replacement, leaving no mutable in-memory projection that can diverge from storage.

## Model Experience

None, as the service exports redacted post-task artifacts after turn settlement and writes nothing into model prompts, tools, or session context.

#### KV Cache effect

None; the plugin adds no system or user messages and never modifies model request prefixes across turns.

## Known Limitations and Deferred Work

- Stage-2 export targets Native Headless and SDK tasks first; Desktop and TUI evidence workflows belong to P4.
- Exported `TaskEvidence.v1` artifacts and offline `ReplayReceipt.v1` checks remain strictly separate from `ScoreReceipt` and grant no production promotion or `stable` pointer authority.
