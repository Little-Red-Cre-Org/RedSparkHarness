---
description: "The model-facing pwsh tool for users and maintainers choosing, configuring, or debugging one-shot PowerShell execution, background jobs, and sandbox escalation on Windows."
kind: "package-reference"
---

# @redspark/rsh-tool-pwsh

English | [中文](README.zh.md)

## Summary

`dsh-tool-pwsh` runs PowerShell commands through the mounted shell executor. Its `./native` entry registers the same tool over native shell, job, approval, and environment services. Each call starts a fresh pwsh process; `run_in_background` creates a managed job. Commands use native `C:\...` paths and `$env:NAME` variables. Every call receives the managed `RSH_*` environment. Under a sandboxing executor, the tool describes Windows language-mode and named-pipe restrictions. Mount it with a PowerShell executor and `dsh-shell-env`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

A Native profile mounts `@redspark/rsh-tool-pwsh` with the selected `shell` Provider, `tools` registry and `shellEnv`. The tool runs a fresh PowerShell process for each call. Use `workdir` to choose a directory and `timeoutMs` to request a shorter foreground deadline.

For background execution, mount `@redspark/rsh-native-jobs` with the matching controls from `@redspark/rsh-native-tool-jobs`. Set `enableRunInBackground: false` on the tool to omit the parameter. Read live or settled output through `job_output` and stop work through `job_kill`.

A confining shell requires `sandboxPolicy`. An installation with approval policy `ask` exposes `sandbox_permissions` and `justification`. The selected Program must grant access before a widened command starts.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The tool resolves relative working directories against the Session workspace and collects the managed environment through `shellEnv`. Foreground results carry bounded stdout and stderr, exit and timeout facts and any sandbox outcome. Nonzero command exits remain tool results. Background calls return the Native job ID, and the Jobs registry owns cancellation and cleanup. The selected Program persists the calls and their responses.

No runtime invariant companion is published because the Shell Provider and Jobs registry own the execution and settlement relationships.

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shell family to the executor seam and the design notes behind the Windows behavior.

- [shell package map](../README.md) — the bash capability family and its roles.
- [Bash executor subsystem](../../../../Docs/subsystems/shell.md) — request/spec vocabulary, results, and background processes.
- [shell-env](../shell-env/README.md) — the managed `RSH_*` environment every call receives.
- [native-tool-jobs](../../../../Engine/jobs/native-tool-jobs/README.md) — `job_output`, `job_list`, and `job_kill` controls for background runs.
- [pwsh tool bash parity Agent Note](../../../../../.agents/notes/implemented/feature/2026-08-02-pwsh-tool-bash-parity.md) — why the tool mirrors the bash tool.
- [Windows ACL restricted-token sandbox Agent Note](../../../../../.agents/notes/implemented/feature/2026-08-08-windows-acl-restricted-token-sandbox.md) — the language-mode and named-pipe contracts.
- [Generated tool catalog](../../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-pwsh) — the exact `pwsh` argument schema.

-----

<a id="model-experience"></a>

Native background jobs publish live stdout and tagged stderr to `job_output`; settled output replaces the live tail with the existing loss, spill, and sandbox notices.

In [one-shot Headless delivery](../../../../Engine/core/native-headless/README.md#configuration), this tool verifies its selected shell and rejects background starts and sandbox escalation when the Session carries additional writable roots.

## Model Experience

### Tool schemas

#### What the model sees

The model sees the generated [`pwsh` schema](../../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-pwsh). Agent-scoped tool restrictions can remove the definition for that agent.

#### Token effect

Fixed schema cost on every request where the tool is visible.

#### KV Cache effect

Prefix-stable while visibility and the tool definition are unchanged. A restriction or config change may invalidate reuse from the first changed token.

### Foreground result

#### What the model sees

The renderer emits the data-dependent stdout tail, then optional `[stderr]` and the stderr tail. Conditional lines are exactly `[output truncated; full output: <path-or-(unavailable)>]`, `[sandbox: file access denied under <mode> mode]` plus the escalation hint `[sandbox: escalation available — …]` (only when the composition advertises escalation), `[timed out after <timeoutMs>ms]`, `[killed by signal: <signal>]`, and `[exit code: <exitCode>]` (nonzero exits only); an empty body renders as `(no output)`. When an attachment store is installed, the canonical foreground result names a collector spill, and the selected text is still this render, settlement streams that output. The preview includes the exit marker and uses the spill-policy named cap, or 8192 bytes when that policy is absent. A truncated stream without a spill keeps this render.

#### Token effect

Zero result tokens before a call. Output is bounded per stream, while each emitted line remains in history until compaction.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Background result

#### What the model sees

A background start renders exactly `started background job <id>`; subsequent reads and status flow through the generic `job_output`/`job_kill` tools, including the lossy-read spill notice when in-memory truncation dropped unread bytes.

#### Token effect

The ack is a fixed short line; job output is bounded per read.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Tool errors

#### What the model sees

Validation and infrastructure failures are normalized as `Error: <message>`. This package's stable messages are `invalid command: expected a non-empty string`, `invalid description: expected a non-empty string`, `invalid timeoutMs: expected a positive number, got <value>`, the escalation pairing failures, `sandbox_permissions is not available in this composition (no sandboxing executor to escalate)`, the shared escalation failures (not strictly wider / no approval service / no agent to route / no approval channel / user rejected / was cancelled), `run_in_background is disabled for this deployment (enableRunInBackground: false)`, and `tool call aborted`.

#### Token effect

Only the failing call adds these retained tokens; an aborted call adds no command output.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the tool is a poor fit or needs special care. They are current package constraints, not a task backlog.

- **Language mode and named-pipe capture under the Windows sandbox** — under the [Windows ACL sandbox](../../sandbox/sandbox-windows-acl/README.md), read-only pwsh starts in ConstrainedLanguage because its temp write denial makes PowerShell's AppLocker probe fail closed: `Add-Type`, non-core .NET statics (`[System.IO.*]::`, `[math]::`), COM objects, and reflection fail with "only core types" errors, and the mode cannot be lifted from inside. Workspace-write's private temp lets the probe complete, so it stays in FullLanguage unless host policy says otherwise. Both confined modes deny named-pipe opens, so a piped-stdio spawn inside a confined command fails with EPERM. The tool description teaches both contracts to the model; the backend README owns the full limitations.
- **No persistent shell** — every call starts a fresh `pwsh -Command`; the persistent-shell counterpart is [`@redspark/rsh-tool-pwsh-persistent`](../tool-pwsh-persistent/README.md), which keeps one owner-scoped pwsh alive across calls.
- **PowerShell-dialect contract** — the model must write PowerShell (native paths, `$env:` variables), not bash; there is no dialect translation.
- **Session-cwd identity is not canonicalized** — the workdir base is the session header cwd as-is, unlike the bash tool's sandbox-root-canonicalized identity. Under a confining executor the policy's workspace root IS canonicalized (by the shared policy service), so the workdir and the confinement root can diverge when the raw session cwd differs from its canonical form — a parity gap deferred to the shared shell-tool base extraction.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
