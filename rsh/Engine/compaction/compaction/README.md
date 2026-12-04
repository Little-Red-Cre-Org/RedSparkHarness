---
description: "Shared compaction contract for backend implementers and deployers: what conversation condensation does, when to use it, and how to build a backend."
kind: "package-reference"
---

# @redspark/rsh-compaction

English | [中文](README.zh.md)

## Summary

The compaction service definition gives Native Hosts a common API for automatic pressure, provider context overflow and the human `/compact` command. Providers write through the Program's active Session owner. The Session log retains the replaced history and the summary that future requests read.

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

Mount [compaction-basic](../compaction-basic/README.md) for pressure and overflow recovery, and [command-compact](../command-compact/README.md) for interactive idle compaction. A different Provider implements `NativeCompactionOperations` and provides `compaction` in the Host scope. Import the service types from `@redspark/rsh-compaction` or `@redspark/rsh-compaction/native`. Client and wire code can import the checkpoint source and type from `@redspark/rsh-compaction/checkpoint`.

<a id="understand-the-implementation"></a>
## Understand the implementation

`compactIfNeeded(owner, trigger, signal)` acts inside an open turn. `compactNow(owner, signal, sourceCommandId?)` uses the owner's idle Session operation and flushes the closed attempt. `exempt(scope)` disables both paths for a scope and its descendants. A replacement user message carries the same compaction identity as its transaction events. See the [compaction subsystem](../../../Docs/subsystems/compaction.md) for event fields, durability and error codes.

<a id="tool-pairing-boundaries"></a>
### Tool-pairing boundaries

`toolPairingBalancedBefore(session, seq)` and `toolPairingBalancedAfter(session, seq)` require a current surface node and reject orphan tool results. The cut balance is cached per Session in surface order and rebuilt on replacement. An eligible cut keeps each assistant tool call with its result.

<a id="runtime-invariants"></a>
### Runtime invariants

A diagnostic Native Host calls `registerInvariant(invariants, activeSessions)` from `@redspark/rsh-compaction/invariant`. It checks transaction and command identity, turn ownership, checkpoint provenance and the ordered earlier nodes reported by summary and prune events. Existing owners are replayed when diagnostics attach. The check uses `session/end-seed` to recognize inherited orphan transactions and releases its append guard when the owner detaches.

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough; they move from the shared vocabulary to the shipped backend and the decision evidence.

- [Compaction subsystem reference](../../../Docs/subsystems/compaction.md) — the condensation vocabulary, results, and generated service API.
- [Compaction basic backend](../compaction-basic/README.md) — the shipped backend that condenses automatically and on demand.
- [Tool-result pruner](../compaction-tool-result-pruner/README.md) — the optional companion that trims oversized tool outputs first.
- [Human /compact command](../command-compact/README.md) — the on-demand trigger for condensation.
- [Token meter](../../llm/token-meter/README.md) — the measurement service that decides when to condense.
- [Compaction capability-seam Agent Note](../../../../.agents/notes/implemented/feature/2026-06-18-compaction-capability-seam.md) — the split and the session/llm dependency rationale.

-----

<a id="model-experience"></a>
## Model Experience

### Conversation history, when a backend is invoked

#### What the model sees

A successful backend replaces an older surface range with one user-role summary checkpoint — a `user/message` carrying `surfaceOp: { op: 'replace', startSeq, endSeq }`. The raw events stay logged but stop appearing in derived model messages; the seam itself performs no rewrite.

#### Token effect

Zero direct tokens from this Service Definition. A backend trades many retained history tokens for one summary and leaves the recent tail unchanged.

#### KV Cache effect

A successful backend replacement invalidates reuse from the first shadowed history token; the seam itself does not alter a request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what condensation cannot do, regardless of which backend is loaded; they are the current package constraints.

- **Human command, not a model tool** — condensation is triggered by the `/compact` command and by automatic pressure; no model-facing compaction tool is registered.
- **Some single-unit overflow is out of contract** — balanced summary compaction cannot split one indivisible unit. The optional pruning companion can still repair a closed tool pair when text-bearing tool-result bulk is removable; a large non-tool node or a tool unit whose non-prunable remainder is oversized cannot be compacted.
- **An envelope that alone approaches the window is not surface-compaction work** — compaction shrinks derived history, never the system prompt, tools, or session prefix.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above, the package code, and the linked Agent Notes.

- **Model-facing tool, undecided** — compaction is human-command only. A model-facing compaction tool remains an open question; it would need its own schema and interaction with the existing command path.
- **Template and remote backends, undecided** — the `SummaryResult` contract already carries an unmarked `rawOutput` variant for summarizers that do not identify a call through the selected model stream, but no such backend ships.
- **Range arguments for `/compact`, undecided** — the argument-free form keeps behavior stable across command adapters.

</details>
