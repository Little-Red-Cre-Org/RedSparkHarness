---
description: "The default POSIX Bash executor for deployments and maintainers choosing, configuring, or debugging unconfined command execution over the shell seam."
kind: "package-reference"
---

# @redspark/rsh-bash-local

English | [中文](README.zh.md)

## Summary

Run fresh non-login `bash -c` commands on POSIX with configured working directory, timeout, and output caps. Foreground runs classify timeout and cancellation; background handles expose incremental output and managed termination. Select `./native` to use the same controller with a native `subprocess` Provider. Both entries run with harness process authority and do not confine commands; use a confining executor and approval-aware tool before allowing model-authored commands under a restricted policy. Output overflow offers spill-file recovery.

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

Mount `@redspark/rsh-bash-local` in a Native profile with `subprocess` when the deployment permits unconfined local Bash commands. The installation config accepts `cwd`, `timeoutMs`, `maxTimeoutMs`, output and spill budgets, and termination grace. Set `bashPath` to choose the executable.

<a id="adjusting-budgets-at-runtime"></a>

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

Callers resolve each command with the installation defaults before invoking `run()` or `start()`. Foreground results preserve exit, timeout and cancellation outcomes. Background handles use no command timeout and remain managed by the subprocess Provider until cleanup completes.

No runtime invariant companion is published because the subprocess Provider owns the relationship between command execution and settlement.

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the executor contract is not enough. They move from the seam to the confining sibling and the mechanics underneath.

- [shell seam](../shell/README.md) — the executor contract this provider implements, including the request/spec split.
- [bash-sandbox](../bash-sandbox/README.md) — the confining executor to compose instead when commands need the sandbox capability.
- [tool-bash](../tool-bash/README.md) — the model-facing `bash` tool over this executor.
- [Bash executor subsystem](../../../../Docs/subsystems/shell.md) — request/spec vocabulary, results, and the service contract in full.
- [subprocess-local](../../../../Core/subprocess/subprocess-local/README.md) — the managed-range mechanics behind this executor.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-bash`, which renders this executor's bounded stdout/stderr tails, background-process deltas, spill-file paths, and infrastructure failures.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this executor is a poor fit. They are current package constraints, not a roadmap.

- **Unconfined by itself** — commands run with the harness process's authority; deployments needing confinement compose `dsh-bash-sandbox`, while per-call allow/deny/ask policy belongs on the tools' `pre-execute` waterfall.
- **No persistent shell or PTY** — every call starts a fresh non-login `bash -c`; cwd-only persistence and interactive terminal sessions remain deferred until a real workflow requires them.
- **POSIX-only** — the `bash` binary is hardcoded and the underlying service's group semantics are POSIX; Windows is unsupported.
- **A background provider-failure note is single-delivery** — `SubprocessHandle.done` can reject before or after target execution begins, so the executor injects the stage-neutral `subprocess failed before reporting an outcome: …` into exactly one `readOutput()` delta; a reader that discards that delta cannot recover it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

Native and compatibility configuration accept `bashPath`. The owning resolver explicitly selects `bash` when omitted and rejects empty executable values; an explicit private runtime path is passed directly as argv, without modifying global PATH or replacing a system installation. Shell selection does not authorize filesystem access or change sandbox policy.
