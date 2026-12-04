---
description: "Human slash-command registry for interactive UIs: plugin-owned commands that run directly against an agent without creating a model message, for users and maintainers composing or extending command surfaces."
kind: "package-reference"
---

# @redspark/rsh-commands

English | [中文](README.zh.md)

## Summary

`dsh-commands` lets users run `/command [input]` actions in interactive Harness UIs without turning the command or its result into a model message. Commands can advertise input hints, accept attachments, and target one agent while preserving a global command with the same name for other agents. Every admitted run is recorded in the receiving agent's session log, while the UI renders the settled result outside model history. Use it for direct human controls in the `dsh` CLI or Web client; UI-less demos and ACP automation do not provide this command surface.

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

Compose this service when an interactive UI should let users drive agent-side behavior with slash commands instead of model prompts. UI-less demo spines and ACP automation provide no command adapter and do not need it.

### Register and dispatch

Native plugins require `commands`, register with `context.require('commands').register(definition, context.scope)`, and own the disposer with `context.effect`. Names are unique within a scope. A descendant can shadow a parent definition. Use `list(scope)` to obtain discovery metadata without handlers. Import the service types and branded identifiers from `./native-types`.

Interactive Programs call `dispatch({ agent, session, line, attachments, signal })`. The Program admits image and file references in selection order before dispatch. A handler declaring `input.attachments` receives the frozen admitted array. Dispatch requires the current root Session and the exact Agent. Unrecognized syntax or names return `undefined`. The [commands subsystem](../../../../Docs/subsystems/commands.md) defines the public types.

### Cancellation and persistence

Releasing a registration or Session owner cancels its accepted invocations and waits for handlers to settle. The registry persists `command/run` before the handler starts and writes the paired `command/done` after settlement. The resulting text is direct UI feedback. A handler can explicitly submit further Agent work.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`src/native.ts`](src/native.ts) owns scoped registrations and accepted invocations. [`src/facts.ts`](src/facts.ts) defines shared Session events and client descriptors. Hosts that compose `invariants` check command pairing and earlier domain-event references through [`src/invariant.ts`](src/invariant.ts).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shared command vocabulary to the design evidence and adjacent surfaces.

- [Commands subsystem reference](../../../../Docs/subsystems/commands.md) — registry semantics, input metadata, and the Native service API.
- [Command registration Agent Note](../../../../../.agents/notes/implemented/feature/2026-07-19-plugin-command-registration.md) — the boundary and dispatch contract behind this service.
- [Interaction group map](../README.md) — adjacent approval, permission, and question packages.
- [Plan mode package](../../plan/plan-mode/README.md) — a shipped command producer that drives model-visible work.

-----

<a id="model-experience"></a>
## Model Experience

### Direct human commands

#### What the model sees

The registry itself submits nothing. Known slash commands execute in the UI command plane, and their `CommandResult` text is not submitted as a user message. Unknown slash-command input is rejected by shipped adapters instead of becoming a model prompt. A command producer may explicitly use the receiving `Agent`; for example, [`dsh-plan-mode`](../../plan/plan-mode/README.md#model-and-human-interactions) submits the optional message and ordered attachments in `/plan [message]` after selecting plan mode. The executor only admits attachments into durable objects; the declaring producer decides whether and how they become model-visible message content.

#### Token effect

Command discovery, execution, and UI output add no model tokens. Explicit agent work scheduled by a command producer has the same token effect as the corresponding agent input.

#### KV Cache effect

Registry metadata, command input, and direct output never enter a model request and do not affect its cache. A mutated domain owns any later cache effect.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what the registry does not offer. They are current package constraints, not a UI backlog.

- **Only unstructured text input** — forms, completion schemas, and typed arguments remain command-owned parsing concerns.
- **Cooperative side-effect cancellation** — handlers must honor their abort signal. Teardown waits for an accepted handler to finish its cleanup.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
