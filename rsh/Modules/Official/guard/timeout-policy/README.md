---
description: "Cooperative time limit for cancellation-aware tool calls, mapping a settled timeout to a clear model error for users and maintainers choosing or debugging the plugin."
kind: "package-reference"
---

# @redspark/rsh-tool-call-timeout-policy

English | [中文](README.zh.md)

## Summary

Native profiles install this policy to enforce each tool's own cooperative deadline and report a structured timeout after the body settles. Tools opt in with `timeoutMs` on the Native contribution. Calls from a `run_code` program go through the same registry.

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

Custom profiles mount `@redspark/rsh-tool-call-timeout-policy` in the scope of the selected `tools` registry. The installer accepts empty configuration.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The policy receives the frozen tool declaration from `tools.aroundExecution` and gives the tool a derived deadline signal only when it declares a budget. Once the policy's deadline wins, a completed or rejected body yields `Error: tool call timed out after <ms>ms` with `{ name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' }`. A cancelled caller retains the registry's cancellation behavior. Earlier execution policies surround later ones.

No runtime invariant companion is published because the policy retains no package-owned Session events or mutable relationship beyond one tool invocation.

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the tool-call pipeline to the timeout-library split, the enforced limits, and the guard group map.

- [Timeout deadline library Agent Note](../../../../../.agents/notes/implemented/architecture/2026-07-06-timeout-deadline-library.md) — the timing/termination split and why the deadline only notifies.
- [Web tool configuration](../../web/tool-web/README.md#configuration) — `dsh-tool-web`'s `fetchTimeoutMs`/`searchTimeoutMs` budgets the policy enforces.
- [guard group map](../README.md) — the sibling guard packages and the loop-hygiene family.

-----

<a id="model-experience"></a>
## Model Experience

### Conditional tool result

#### What the model sees

This plugin adds no prompt or schema. If a declared deadline wins and downstream cancellation settles, it replaces the provider's outcome with `Error: tool call timed out after <ms>ms` plus the structured `TOOL_TIMEOUT` error; otherwise the original result passes through unchanged. A downstream call that never settles cannot produce a timeout result.

#### Token effect

Zero tokens on non-timeout calls. A timeout adds one small retained error result and can prevent a larger late provider result from entering context.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV Cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the policy is a poor fit. They are current package constraints, not a task backlog.

- **Cooperative, never a hard kill** — the deadline only notifies via the derived signal; a tool that ignores the signal does not stop on timeout, the registry awaits its settlement, and the model receives no timeout result until downstream settles.
- **No blanket budget** — only tools that declare `timeoutMs` on their `NativeToolContribution` get a deadline; undeclared tools (the shipped `bash`, `read`, `write`, and `edit` declare none) have no registry-wide default.
- **Native budgets are opt-in per tool** — a native tool that keeps an internal timer and declares no `timeoutMs` still reports its own error shape; `dsh-tool-fs-search` keeps its internal timer as a fallback behind the declared budget.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.


</details>
