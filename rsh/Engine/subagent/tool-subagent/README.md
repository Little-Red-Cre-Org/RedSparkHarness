---
description: "Model-facing subagent delegation tool for users and maintainers configuring, composing, or debugging delegation over a subagent provider."
kind: "package-reference"
---

# @redspark/rsh-tool-subagent

English | [中文](README.zh.md)

## Summary

`subagent` delegates to a fresh child. A `subagent_fork` installation can seed its child with the caller’s completed turns.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The tool requires the Native Subagent Provider and Tools registry. Set the instance’s `toolName`, `maxDepth` and optional `backgroundMode`. The deployment chooses foreground one-shot work, an Agent-owned background job or a continuable child.

`inheritCompletedTurns: true` seeds the child from completed turns. `allowedModels` admits explicit child routes. A route override supplies both `provider` and `model`.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details</summary>

The tool dispatches the exact admitted invocation to its selected Subagent Provider. One-shot background execution uses the matching Jobs registry. Continuable work uses controls bound to the same Tools registry.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Subagent subsystem](../../../Docs/subsystems/subagent.md) — initiation, execution and durable records.

<a id="model-experience"></a>
## Model Experience

### Delegation requests

#### What the model sees

The [tool schemas](../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-subagent) expose the task description, prompt and configured options. A foreground call returns visible child output. A background call returns a job or child identity.

#### Token effect

Visible schemas contribute a fixed cost. Intermediate work stays in the child’s Session.

#### KV Cache effect

A child seeded with completed turns can reuse an eligible parent prefix. Tool results append to the caller’s history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Completed-turn inheritance requires the in-process Provider and a one-shot execution.
- Jobs controls collect one-shot background results. Adjacent messages continue a continuable child.

No invariant companion is published because the selected Subagent Provider owns child lifetimes and durable delegation records.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
