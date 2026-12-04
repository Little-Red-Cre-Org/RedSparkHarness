---
description: "The sandbox-consuming PowerShell executor for deployments and maintainers choosing, configuring, or debugging confined PowerShell command execution with denial facts."
kind: "package-reference"
---

# @redspark/rsh-pwsh-sandbox

English | [中文](README.zh.md)

## Summary

`dsh-pwsh-sandbox` is the sandbox-consuming PowerShell executor: every command runs as a fresh `pwsh -Command` process confined through the selected sandbox capability, with the mode, enforcement, and denial facts stamped on each settled result. Its `./native` entry composes native subprocess, runner, and policy Providers. On Windows the sandbox seam resolves to the ACL restricted-token runner chain; on Linux and macOS it uses bwrap, Landlock, or Seatbelt. When no runner can enforce a confined mode, the call fails closed with a structured `SANDBOX_UNAVAILABLE` error rather than running unconfined. It is the pwsh twin of `dsh-bash-sandbox`, mirroring it call-for-call.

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

Mount `@redspark/rsh-pwsh-sandbox` in a Native profile with `subprocess`, `sandbox` and `sandboxPolicy` to constrain PowerShell commands. Set the process working directory and time budgets on this installation. The selected sandbox policy supplies the default mode and workspace.

<a id="adjusting-budgets-at-runtime"></a>

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The Provider wraps the exact local command arguments with the selected sandbox runner. Confined modes fail when a runner is unavailable. Settled background results distinguish runner failures from file-access denials. Each call uses the selected policy and its per-call override.

No runtime invariant companion is published because the subprocess and sandbox Providers own the process-lifetime and grant relationships.

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the executor contract is not enough. They move from the seam to the confinement backends and the pwsh tool.

- [shell seam](../shell/README.md) — the executor contract this provider implements, including the request/spec split.
- [bash-sandbox](../bash-sandbox/README.md) — the bash twin of this executor, with the shared denial and escalation surface.
- [pwsh-local](../pwsh-local/README.md) — the process mechanics this executor inherits.
- [sandbox-windows-acl](../../sandbox/sandbox-windows-acl/README.md) — the Windows restricted-token runner chain.
- [Bash executor subsystem](../../../../Docs/subsystems/shell.md) — request/spec vocabulary, results, and the service contract in full.
- [pwsh executor and tool note](../../../../../.agents/notes/archived/feature/2026-08-01-pwsh-tool-and-executor.md) — the decision behind the pwsh executor and tool pair.

-----

<a id="model-experience"></a>
## Model Experience

### Confinement works, denial surfaces as command failure

#### What the model sees

The confined command's own stderr — for example `Access to the path '...' is denied.` under the Windows ACL runner; the tool layer converts classified denials into the standard permission-denied surface exactly as it does for the bash tool.

#### Token effect

No model-visible text beyond the command's stderr and the tool layer's standard denial surface.

#### KV Cache effect

None directly; the denial surface belongs to the tool layer.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this executor is only a partial boundary on Windows. They are current package constraints, not a roadmap.

- **Reads are unrestricted on Windows** — the ACL runner restricts writes only; the read boundary is documented in `@redspark/rsh-sandbox-windows-acl`.
- **Windows workspace-write temp authority is private** — per live session/workspace pair; agentless calls receive a fresh private directory per invocation; the ambient temp root is never granted, and the runner rewrites `TMP`/`TEMP` to the private directory before spawning.
- **Windows read-only grants no explicit writable root but remains partial** — the restricted token must retain Everyone; objects whose DACL grants Everyone write access — including compatible opens of the NUL device — remain ambient authority, while PowerShell's `> $null` redirection still works without opening NUL.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
