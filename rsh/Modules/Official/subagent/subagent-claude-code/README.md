---
description: "Native Claude Code external subagent provider with one-shot text tasks and managed process ownership."
kind: "package-reference"
---

# @redspark/rsh-subagent-claude-code

English | [中文](README.zh.md)

## Summary

Use this Native provider for a standalone Claude Code task in the parent Session’s workspace. The provider starts the pinned CLI on demand with an explicit model and a Host-resolved credential. It returns final text and constrains Claude’s `Read` to the parent workspace.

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

Install the provider in the Profile and add a scoped delegation tool for the named Claude driver.

### Installing the provider

Install the package into the target Profile directory with pnpm, add an installation row that names the package to `rsh.profile.json`, then restart that Profile. The installation brings the pinned Agent SDK and one compatible platform CLI payload into the Profile; the row registers only the dormant Native provider and starts no Claude process.

```sh
cd "$RSH_HOME/profiles/<name>"
pnpm add @redspark/rsh-subagent-claude-code
dsh --profile <name>
```

Removing the row and the package withdraws the provider and its private runtime closure on the next Profile start. Installation controls Host availability, not model permission: the model can only reach the provider through a delegation tool row you compose.

### Configuration

The `./native` entry accepts `name` (default `claude-code`), requires an explicit product `model`, and accepts `apiKeyEnv` (default `ANTHROPIC_API_KEY`) for a credential resolved through the Host credentials service. Optional `baseUrl` selects an HTTP(S) Anthropic endpoint, and `disposeGraceMs` defaults to `3000`. Claude Code owns the model protocol; Native returns only final text and enables Claude's `Read` only when the parent grants the built-in `read_file` tool. The provider runs with fixed `dontAsk`, maps parent `maxSteps` to SDK `maxTurns`, and rejects `maxTokens`, route overrides, persona, tool filtering, output schema, and parent approval before process startup. A private `CLAUDE_CONFIG_DIR` contains only generated user settings; managed settings may still apply, so those settings are not the read authority. A `PreToolUse` hook resolves each requested path and denies `Read` outside the canonical parent workspace, including when SDK settings add a wider readable directory. Child confinement uses the selected backend's reported enforcement; Windows ACL and older-kernel Landlock may report `partial`, so this entry does not claim full OS isolation. It fails before startup when no selected backend can apply the parent sandbox policy.

### Exposing the tool

Give the delegation tool a unique `toolName` and select the configured provider name. The composition supplies the Native Subagent services and Job controls.

```json
[
  { "id": "claude-code-driver", "plugin": "@redspark/rsh-subagent-claude-code", "scope": "root",
    "config": { "name": "claude-code", "model": "<claude-model-id>" } },
  { "id": "tool-subagent-claude", "plugin": "@redspark/rsh-tool-subagent", "scope": "root",
    "config": { "provider": "claude-code", "toolName": "subagent_claude_code", "backgroundMode": "one-shot", "maxDepth": 1 } }
]
```

The `one-shot` policy keeps omitted or `false` `run_in_background` calls in the foreground, while explicit `true` returns a parent-owned job id for `job_output` or `job_kill`; the base host and full presets already provide the generic Job registry and controls.

### What you get

A foreground call gives the model the strict final Claude Code answer, or an error with the stop reason and optional safe diagnostic for a failed run. A background call first returns a job id; the generic job controls later deliver a completion notice and expose the same final answer or failed status through `job_output`. Claude Code reasoning, tool activity, intermediate messages, stderr, and workspace diffs never enter the parent session.

### Failure and recovery

An install that omits optional dependencies, uses an unsupported platform, or loses the selected payload leaves the provider dormant and fails the first delegation at the SDK startup boundary with a safe `query-start` / `unknown` failure fact; there is no host-CLI fallback. The original product error stays on the internal cause chain and in the provider's Host log. A cancelled run settles as `aborted`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the provider drives a real Claude Code CLI and where the observable behavior comes from; the full contract lives in [Use this package](#use-this-package).

### Design concept

- **One fresh query per run.** Every run has an independent SDK query, cancellation controller, CLI process, and non-persisted product session; there is no continuation, resume, or pooling.
- **Unattended queries.** Permission prompts and `AskUserQuestion` are declined.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Native package export |
| [`src/controller.ts`](src/controller.ts) | Shared SDK query, process lifecycle, and result acceptance |
| [`src/native.ts`](src/native.ts) | Bounded Native external-subagent driver |
| [`src/process.ts`](src/process.ts) | Managed-range termination escalation on disposal |

### Run flow

The controller starts the official SDK against the parent workspace and owns the managed subprocess. The Native driver publishes the child after the SDK reports its real session identity. A successful result requires a terminal SDK result and normal completion of the message iterator.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from this provider to the seam it plugs into and the sibling product provider.

- [Subagent subsystem](../../../../Docs/subsystems/subagent.md) — the service contract, provider contract, and terminal result semantics.
- [dsh-subagent seam](../../../../Engine/subagent/native-subagent/README.md) — the registry and start API this provider registers on.
- [Codex app-server](../codex-app-server/README.md) — the Native Codex product adapter.
- [Official Codex app-server product](../codex-app-server/README.md) — the native app-server protocol and external-child driver owner.
- [Claude Code and Codex backends](../../../../../.agents/notes/implemented/feature/2026-08-04-claude-code-and-codex-subagent-backends.md) — the design record for the product providers.

-----

<a id="model-experience"></a>
## Model Experience

### Child request

#### What the model sees

The Claude Code child receives the standalone task in a fresh SDK query. The deployment selects an explicit model. Claude can use `Read` inside the parent workspace when the parent grants `read_file`.

#### Token effect

The child pays for an independent Claude Code context and query. Child tokens do not enter the parent's context.

#### KV Cache effect

Claude Code runs the bounded task through the selected model and permitted tools. The parent receives the final text.

### Parent scheduling and results, indirectly

#### What the model sees

Through `dsh-tool-subagent`, a foreground call gives the parent the strict final Claude Code answer or an error containing the stop reason and optional safe diagnostic for a non-completed result. That diagnostic can distinguish a coarse action category, lifecycle stage, and observed process outcome without copying raw product text or version-specific subtype names. A background call first returns a Job id; the generic job controls later deliver a completion notice, expose the same final answer or failed status detail through `job_output`, and let `job_kill` request cancellation. Claude Code reasoning, tool activity, intermediate messages, stderr, workspace diffs, usage, tool inputs, and raw protocol payloads stay product-local. The parent persists the SDK-returned session id only as the opaque `remoteId` on the parent `subagent/external-start` and matching `subagent/external-end` events, and in correlated parent `tool/result` metadata; they do not project Claude protocol data.

#### Token effect

Foreground input grows by the retained final answer or error. Background input also includes the start acknowledgement, completion notice, and any `job_output`, `job_kill`, or later status results; child tokens still do not enter the parent context. This provider adds no parent tool schema by itself.

#### KV Cache effect

Append-only: foreground adds one result after the reusable parent prefix, while background appends the Job acknowledgement, notice, and later control or collection results. Background scheduling can add a notice-driven turn, but none of these messages rewrites the earlier prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when this provider is a poor fit or needs special operational care. They are current package constraints, not a general Claude Code comparison or a task backlog.

- **One fresh query and process per run** — there is no continuation, resume, pooling, progress stream, or product-session persistence.
- **Static instance selection** — Profile rows fix provider names, models, and tool bindings; calls cannot choose or change either a provider or model dynamically, and every exposed tool needs a unique `toolName`.
- **Authentication and account state remain native** — the package supplies the CLI but does not create an account, log in, or rewrite Claude settings; configuration and authentication failures surface with their lifecycle stage and the safe `unknown` fallback rather than a separate public classification.
- **The SDK platform payload is required at delegation time** — installs that omit optional dependencies, unsupported platforms, and missing or damaged payloads fail at the first query; there is no host-CLI fallback.
- **No Native human interaction path** — Native fixes `dontAsk`, disables `AskUserQuestion`, MCP servers, and plugins, and denies permission requests instead of suspending.
- **Assistant payload is final text only** — a parent tool result may separately include a safe failure diagnostic, and shared Job controls own background status; reasoning, intermediate messages, tool traffic, usage, stderr, and workspace diffs remain product-local.
- **Bounded Native capabilities** — Native uses Claude's model protocol and permits the product `Read` tool only when the parent grants `read_file`; it rejects route overrides, output schemas, child personas, tool filtering, parent approval, and `maxTokens` because this provider cannot enforce them.
- **No wall-clock timeout or side-effect rollback** — the caller cancels long work, and files or external systems changed before cancellation are not restored.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open questions and undecided directions. It is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the package code.

- **Payload size disclosure** — the current darwin-arm64 platform payload packs to about 92 MB and unpacks to about 325 MB; these are disclosure numbers, not installation thresholds.
- **Version-pinned protocol** — the runtime dependency is pinned to Agent SDK 0.3.263; upgrading pins a new SDK version and requires re-running the real-product tests and Native replay.

</details>

**Runtime invariant:** No companion is published. Lifecycle pairing belongs to the shared subagent service, and managed-range ownership belongs to the subprocess service.
