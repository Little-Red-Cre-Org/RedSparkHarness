---
description: "Global send_message, interrupt_agent, and list_agents tools for users and maintainers composing or debugging continuable-child control."
kind: "package-reference"
---

# @redspark/rsh-tool-subagent-control

English | [中文](README.zh.md)

## Summary

Use `send_message` to deliver follow-ups to an authorized adjacent Agent and `interrupt_agent` to request cancellation of a live descendant’s current turn.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Install this package in the scope of the Native Subagent Provider. Both select the same Tools registry. Install the separate [list_agents tool](../native-tool-subagent-list-agents/README.md) to discover continuable children.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details</summary>

The installation owns both registrations. The Subagent Provider checks lineage, chooses whether to steer or resume the target and authorizes interruption.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Subagent lifecycle](../../../Docs/subsystems/subagent.md) — publication, inheritance and continuation.

<a id="model-experience"></a>
## Model Experience

### Delegation controls

#### What the model sees

The [tool schemas](../../../Docs/generated/tool-catalog.md#redsparkrsh-tool-subagent-control) expose both operations. Sending returns delivery confirmation and interruption returns acceptance.

#### Token effect

Each visible schema has a fixed request cost.

#### KV Cache effect

Registrations stay stable within a scope. Each invocation appends its confirmation to caller history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Delivery confirms inbox acceptance. Any later answer belongs to the child’s Session.
- Messages travel between direct parents and continuable children where lineage authorizes delivery.

No invariant companion is published because the Subagent Provider owns continued input and cancellation, including the durable facts those operations produce.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
