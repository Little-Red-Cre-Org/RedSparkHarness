---
description: "The model-facing bash tool for users and maintainers choosing, configuring, or debugging one-shot command execution, background jobs, and sandbox escalation."
kind: "package-reference"
---

# @redspark/rsh-tool-bash

English | [中文](README.zh.md)

## Summary

`dsh-tool-bash` lets an agent run one-shot `bash` commands and inspect stdout, stderr, and exit status. Each call uses a fresh shell and receives managed `RSH_*` facts. Sandbox escalation requires a wider policy, justification, and user approval.

The `./native` entry supports foreground commands and Agent-owned background jobs when native job services are installed. It requests application approval before applying a wider policy to one call.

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

A Native profile mounts `@redspark/rsh-tool-bash` with the selected `shell` Provider, `tools` registry and `shellEnv`. The tool runs a fresh Bash process for each call. Use `workdir` to choose a directory and `timeoutMs` to request a shorter foreground deadline.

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

Read these pages when the package-level contract is not enough. They move from the shell family to the executor seam, the job runtime, and the decision notes behind the behavior.

- [shell package map](../README.md) — the bash capability family and its roles.
- [Bash executor subsystem](../../../../Docs/subsystems/shell.md) — request/spec vocabulary, results, and background processes.
- [shell-env](../shell-env/README.md) — the managed `RSH_*` environment every call receives.
- [native-tool-jobs](../../../../Engine/jobs/native-tool-jobs/README.md) — `job_output`, `job_list`, and `job_kill` controls for background runs.
- [sandbox Agent Note](../../../../../.agents/notes/implemented/feature/2026-07-06-sandbox.md) — escalation and mode-switching rationale.
- [Generated tool catalog](../../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-bash) — the exact `bash` argument schema.

-----

<a id="model-experience"></a>

Native background jobs publish live stdout and tagged stderr to `job_output`; settled output replaces the live tail with the existing loss, spill, and sandbox notices.

In [one-shot Headless delivery](../../../../Engine/core/native-headless/README.md#configuration), this tool verifies its selected shell and rejects background starts and sandbox escalation when the Session carries additional writable roots.

## Model Experience

### Tool schemas

#### What the model sees

The model sees the generated [`bash` schema](../../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-bash). In native profiles, `run_in_background` appears only when the job registry and its control tools are selected; `sandbox_permissions` and `justification` appear when the selected shell confines commands and native approval policy is `ask`. Agent-scoped tool restrictions can remove the definition for that agent.

#### Token effect

Fixed schema cost on every request where the tools are visible; sandbox support adds the escalation fields and its conditional description paragraph.

#### KV Cache effect

Prefix-stable while visibility, background support, and executor sandbox capabilities are unchanged. A restriction, config change, or executor change may invalidate reuse from the first changed tool definition.

### Foreground result

#### What the model sees

The renderer emits the data-dependent stdout tail, then optional `[stderr]` and the stderr tail. With no output it emits exactly `(no output)`. Conditional lines are exactly `[output truncated; full output: <path-or-(unavailable)>]`, `[sandbox: file access denied under <mode> mode]`, `[timed out after <timeoutMs>ms]`, `[killed by signal: <signal>]`, and `[exit code: <exitCode>]`; the sandbox escalation and runner-failure lines are quoted in [`dsh-bash-sandbox`](../bash-sandbox/README.md). When an attachment store is installed, the canonical foreground result names a collector spill, and the selected text is still this render, settlement streams that output. The preview includes the exit marker and uses the spill-policy named cap, or 8192 bytes when that policy is absent. A truncated stream without a spill keeps this render.

#### Token effect

Zero result tokens before a call. Output is bounded per stream, while each emitted line remains in history until compaction.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Background job context and results

#### What the model sees

Start returns exactly `started background job <jobId>`. This producer supplies incremental process output, optional `[some output was dropped from memory; full output: <paths-or-(unavailable)>]`, sandbox facts, and terminal detail such as `exit code: <exitCode>` or `signal: <signal>` to the generic job runtime. [`rsh-native-tool-jobs`](../../../../Engine/jobs/native-tool-jobs/README.md) owns the visible status line, listing, and cancellation response.

#### Token effect

The start acknowledgement is small and retained; collected output is data-dependent and bounded by the executor's stream buffers. Consuming reads do not repeat prior output.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Tool errors

#### What the model sees

Validation and policy failures are normalized as `Error: <message>`. This package's stable messages are `invalid command: expected a non-empty string`, `invalid description: expected a non-empty string`, `invalid timeoutMs: expected a positive number, got <value>`, the escalation pairing failures, `run_in_background is disabled for this deployment (enableRunInBackground: false)`, `sandbox_permissions is not available in this composition (no sandboxing executor to escalate)`, the approval availability/rejection/cancellation variants, and `tool call aborted`.

#### Token effect

Only the failing call adds these retained tokens; a rejected escalation does not add command output because the command does not run.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the tool is a poor fit or needs special care. They are current package constraints, not a task backlog.

- **Replay exit pills parse from result text** — output whose final line happens to be exactly `[exit code: N]` / `[killed by signal: …]` shows a wrong pill on session replay and loses that line from the card body, because the parse treats it as the marker it consumes; a display-only known residual.
- **The `bash` tool opts out of `timeout-policy` budgets** — it keeps the executor-owned `BASH_TIMEOUT` path, per [the tool-call timeout-policy Agent Note](../../../../../.agents/notes/implemented/architecture/2026-07-07-tool-call-timeout-policy.md).
- **Background processes have no executor timeout** — callers must use `job_kill`, or rely on owner/service disposal, when work no longer matters.
- **Native background output is retained at settlement** — `job_output` reports no process output while the job is running; completed output, status, and cancellation are owned by the native job registry.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
