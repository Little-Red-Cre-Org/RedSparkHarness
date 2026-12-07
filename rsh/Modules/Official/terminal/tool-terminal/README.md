---
description: "Six model-facing persistent terminal tools with owner isolation, bounded results, and optional background sends for agents that need cross-call terminal state."
kind: "package-reference"
---

# @redspark/rsh-tool-terminal

English | [中文](README.zh.md)

## Summary

Use `dsh-tool-terminal` when an agent needs persistent terminal state or interactive input across calls. It can open, send to, read, signal, close, and list terminal sessions while preventing one agent from operating another agent's sessions. Sends may wait for bounded foreground output or return a background job id for later collection or interruption. `maxResultBytes` caps each result, which remains in session history until compaction. The model is guided to prefer one-shot tools for bounded work.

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

The native `./native` entry requires `type` matching the selected backend and registers all six terminal tools. `maxResultBytes` bounds rendered output; `enableRunInBackground` defaults to true and requires a native Jobs Provider at installation. Set it false for a foreground-only composition. Foreground cancellation interrupts the send, while background work remains owned by the exact Agent and settles through NativeJobs. NativeJobs receives sanitized send output directly; `job_output` reads the retained live text without consuming the send viewport. Final formatted output replaces that text and preserves truncation metadata. Returned text and send presentation metadata enter the application-owned Session result.

A Native profile registers the tools through this package’s `./native` entry.

Enable these tools when the composition mounts a terminal backend and the model should be able to use terminal state across calls — stepping a debugger, exploring in a REPL, or returning to a shell after interrupting a foreground command. The guidance section steers the model toward the one-shot bash, read, write, and edit tools for bounded operations.

### The six tools

| Tool | What it does | Result |
|---|---|---|
| `terminal_open` | Creates an owner-scoped session from a backend type | Session id, name, type, pid, status, and bounded startup output |
| `terminal_send` | Writes text, optionally submitting Enter, and waits for readiness — or starts a background job | Bounded output plus wait and session status, or a job id |
| `terminal_read` | Reads a bounded page of retained output without sending input | Text with line pagination metadata |
| `terminal_signal` | Delivers one allowed signal to the foreground process group | `delivered` plus the target process group id |
| `terminal_close` | Closes a session and waits for its process tree to end | Closed or already-closing outcome |
| `terminal_list` | Lists the caller's live sessions | Owner-scoped session summaries |

### Composition

```yaml
installations:
  - id: terminal
    plugin: '@redspark/rsh-terminal'
    scope: root
  - id: terminal-backend
    plugin: '@redspark/rsh-terminal-bash'
    scope: root
    config:
      type: shell
  - id: terminal-tools
    plugin: '@redspark/rsh-tool-terminal'
    scope: root
    config:
      type: shell
```

Add these rows to a Host profile with Native `agents`, `tools`, `subprocess`, and `sandboxPolicy`. Enabling background sends also requires `jobs`. The tools register guidance when `promptSections` is available.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `type` | Required | Registered backend type accepted by `terminal_open` |
| `enableRunInBackground` | `true` | Expose and accept `run_in_background`; `false` removes the schema field and rejects the argument |
| `maxResultBytes` | `262144` | UTF-8 cap (minimum `64`) for each complete terminal result after wait, session, pagination, truncation, and job-status metadata |

The [tool catalog](../../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-terminal) lists the actual model-facing schemas.

### Background sends

`terminal_send(run_in_background: true)` returns a job ID immediately. The Native Jobs Provider publishes incremental output and completion. Cancelling the job interrupts the active send. With background sends disabled, the tool rejects the argument before writing.

### Observable outcomes and failures

A foreground send returns the terminal's new output plus `wait: <reason>` and the session status; `session_exit` means the top-level shell exited, while `inferred_idle` or `timeout` never proves the foreground command exited. Opening a session with an unregistered backend type fails. Results larger than `maxResultBytes` are truncated at a UTF-8 boundary with a marker.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design behind the tools and points at the code that realizes it; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

Each tool attributes the PTY session to the executing Agent. The registry checks that Agent’s ownership for reads, sends, signals, and closure.

### Source map

| File | Role |
|---|---|
| [`src/native.ts`](src/native.ts) | Tool registration, session operations, and background jobs |
| [`src/config.ts`](src/config.ts) | Native profile configuration fields |
| [`src/render.ts`](src/render.ts) | Result rendering and the complete-result UTF-8 cap |

### Result bounding

The tools truncate their text at UTF-8 boundaries and retain wait, session, or pagination markers when they fit. Creation acknowledgements retain the allocated ID.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the generated schemas to the service contract, the backend, and the background-job surface.

- [Tool catalog](../../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-terminal) — the six generated schemas and result shapes.
- [Terminal subsystem reference](../../../../Docs/subsystems/terminal.md) — the service contract and shared types behind the tools.
- [terminal service](../terminal/README.md) — session operations, owner fencing, and cleanup semantics.
- [terminal-bash backend](../terminal-bash/README.md) — the shipped shell backend that provides sessions.
- [jobs package map](../../../../Engine/jobs/README.md) — the background-job surface that collects and kills background sends.
- [Persistent PTY Agent Note](../../../../../.agents/notes/implemented/feature/2026-07-16-persistent-pty-sessions.md) — the capability design and deferred boundaries.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

#### What the model sees

The plugin contributes this guidance when `promptSections` is available.

##### Terminal guidance

```markdown
Use a terminal only for persistent state or interactive stdin. Close unused sessions. An inferred_idle or timeout result does not prove the foreground command exited.
```

#### Token effect

Small fixed input cost on every request while the plugin is active.

#### KV Cache effect

Prefix-stable while the registration scope and guidance text are unchanged.

### Tool schemas

#### What the model sees

The six generated schemas are listed in the [`dsh-tool-terminal` catalog section](../../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-terminal). Their fixed schema tokens are present whenever this plugin is active; agent-scoped tool filtering may hide them.

#### Token effect

Fixed schema cost on requests where the tools are visible.

#### KV Cache effect

Prefix-stable while tool visibility and definitions are unchanged.

### Tool results and task context

#### What the model sees

Spawn returns the id and bounded startup output. Send and read return bounded terminal text plus readiness and history markers. Background mode returns a generic job id. Every terminal-owned single-text result is capped by `maxResultBytes`; results remain in session history until compaction, and incremental task reads do not repeat consumed output.

#### Token effect

Terminal-owned results are data-dependent and bounded by `maxResultBytes`; each returned result stays in history until compaction.

#### KV Cache effect

Append-only; new results follow the reusable request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define the model-facing surface that is absent. They are current package constraints, not a task backlog.

- **No TUI or key-sequence surface** — named key sequences, full-screen TUI interaction, BEL, resize, and auto-start are not exposed in any schema.
- **Background sends require the Native Jobs Provider.** The tool rejects `run_in_background` when background sends are disabled.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. This stateless adapter contributes tools and prompt guidance, while PTY lifecycle and background-job relationships remain owned by the services it composes.
