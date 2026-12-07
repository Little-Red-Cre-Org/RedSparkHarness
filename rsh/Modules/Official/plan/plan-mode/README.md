---
description: "Session plan state, /plan, and a human-reviewed exit through Native applications."
kind: "package-reference"
---

# @redspark/rsh-plan-mode

English | [中文](README.zh.md)

## Summary

Plan mode gives the model deployment-configured planning guidance and a human review step before it leaves that mode. The Native plugin registers `/plan` and `exit_plan_mode`, and owns each active Session's logged and pending mode. Sandbox mode and approval policy govern tool permissions independently.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Install the plugin with `tools` and `activeSessions`, and supply a nonblank `section` with the planning guidance. Install `commands` for `/plan` and `userQuestions` for human review. See the [configuration reference](../../../../Docs/subsystems/plan.md#configuration).

<a id="model-and-human-interactions"></a>
### Entering and leaving plan mode

Use `/plan` to enter, `/plan off` to leave, or `/plan <message>` to enter and submit a user message for the next step. The Web mode control uses the same selection rules. Between turns the change commits immediately. During a turn it takes effect at an accepted step. The [plan mode reference](../../../../Docs/subsystems/plan.md) describes the durable state and replay.

<a id="model-experience"></a>
## Model Experience

### Guidance and reviewed exit

#### What the model sees

The [stable exit tool schema](../../../../Docs/generated/tool-catalog.md#redsparkrsh-plan-mode) accepts a complete Markdown plan with a level-one heading. When plan mode is active, the tool sends the plan for review. Approval returns `{ approved: true }` and schedules a silent exit. Rejection returns the human's feedback to the model. If a person dismisses the review, the tool reports that they took the turn back. A missing review channel directs the user to the manual exit.

#### Token effect

The entry adds the supplied guidance to Session history. Review arguments and tool outcomes use ordinary tool-call and result tokens.

#### KV Cache effect

The logged guidance notice enters the next applicable request as a user message. The immutable system prompt and the exit tool schema stay stable across selections.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A selection waiting for an accepted step is process-local. Session replay restores the last committed mode.
- The selected application must supply a human answerer to use the review tool.

No invariant companion is published because the execution owner derives authorization from the accepted policy facts in the Session log.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The [Native implementation note](../../../../../.agents/notes/implemented/architecture/2026-10-08-native-session-title-and-plan-mode.md) describes how the Session writer and step admission coordinate.

</details>

**Runtime invariant:** The plan fold validates `plan/mode.active` when reading durable events. It has no separate state authority requiring a companion.
