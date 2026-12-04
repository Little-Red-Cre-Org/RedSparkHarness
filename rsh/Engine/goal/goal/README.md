---
description: "The persisted same-session goal service for users and maintainers choosing, configuring, or debugging one durable completion objective per session."
kind: "package-reference"
---

# @redspark/rsh-goal

English | [中文](README.zh.md)

## Summary

`dsh-goal` lets one long-running completion objective persist across turns, session resume, fork, and process restarts. Users and agents can create, edit, pause, resume, complete, block, or clear it; compare-and-set updates reject stale views. A configurable round cap (256 by default) bounds automatic continuation, and blocked goals retain a stable policy code with a human-readable explanation. The package stores goal state but does not schedule work, and continuation permission remains process-local rather than durable. Choose it for one objective spanning many turns; skip it for routine single-turn work or parallel objectives.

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

Mount `dsh-goal` whenever a session should remember one long-running completion objective across many turns and restarts. The package is a service: the model tools, the `/goal` command, and the continuation driver are separate packages that consume the same goal state, so mounting only this package stores and serves the goal without starting any work.

`./projection` exports browser-safe `foldGoal(events)` for complete, ordered Session history. It returns the durable Goal phase, revision, round count and blocker without activation or mutation authority; invalid replay fails instead of producing a guessed UI state. Host and Client compiler faces share this pure fold.

### When to use it

A goal suits one long-running completion objective that should continue across autonomous goal rounds — for example shipping a migration or fixing every failing documentation gate. Routine single-turn work should not create a goal. The service keeps at most one current goal per session: an unfinished goal must be edited, paused, resumed, blocked, or cleared before another takes its place, while a completed goal can be replaced directly.

A create request may include `expectedRef`: `null` requires that no current Goal exists; an id/revision reference requires that exact completed Goal before replacement. Creation checks the observed reference inside the serialized mutation. Omitting the field preserves ordinary creation behavior.

<a id="set-up-the-service"></a>
### Set up the service

Load the package with a composition entry; the only deployment choice is the default round cap applied to creates that do not name their own.

```yaml
- id: goals
  scope: root
  plugin: '@redspark/rsh-goal'
  config:
    defaultMaxGoalRounds: 256
```

| Field | Default | Meaning |
|---|---|---|
| `defaultMaxGoalRounds` | `256` | Round cap applied when a create request omits its own |

`defaultMaxGoalRounds` must be a positive safe integer. A create request can override it with an explicit cap.

### Session projection

The Native service reads ordered history from the exact active owner and subscribes to committed events before exposing the current Goal. Invalid persisted events fail owner attachment.

### Drive the lifecycle

A goal moves through four durable phases — `active`, `paused`, `blocked`, `complete` — plus a process-local flag that says whether automatic continuation is armed. The verbs:

| Operation | What it does |
|---|---|
| `create` | Starts an active goal with an objective and round cap |
| `edit` | Changes the objective and/or round cap without changing the phase |
| `pause` | Stops automatic continuation and keeps the state |
| `resume` | Restarts continuation; also rearms an active goal after session resume or fork |
| `complete` | Marks the goal achieved and stops continuation |
| `block` | Records a stable blocker code and explanation |
| `clear` | Removes the current goal; its history stays in the session log |

Pause, completion, blocking, and clear all disarm continuation. Blocking is the one phase that keeps a policy-owned lower-kebab-case code and a free-form explanation, so provider limits, exhausted budgets, execution errors, and requests for human input share a single durable phase instead of multiplying lifecycle states. Resume accepts a stopped goal, or an active but disarmed one, only while the round cap has remaining capacity, and it clears any former blocker reason.

### What survives and what does not

Every accepted change is recorded durably in the session log — the only store of goal state — so goal state never depends on transient message delivery. After session resume or fork, the goal, its phase, its revisions, and its admitted-round count are all still there. Automatic continuation is the exception: an active goal is disarmed when an owner attaches, so the agent does not continue on its own until someone explicitly resumes it.

### Observing a goal

Consumers read the current goal with `goals.get(agent)` and receive a detached view: objective, phase, rounds started versus the cap, blocker reason when blocked, and whether continuation is armed. Mutations must carry the exact `{ id, revision }` from that view, so a consumer holding older state receives a clear stale-revision error instead of silently overwriting newer state:

```text
const view = goals.get(agent)      // undefined when no goal is current
view.phase                             // 'active' | 'paused' | 'blocked' | 'complete'
view.roundsStarted, view.maxGoalRounds // continuation progress
view.activation                        // 'armed' | 'disarmed' — not persisted
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the service realizes the behavior above; the observable contract is covered in [Use this package](#use-this-package).

### Design

- **Event-sourced state.** Every mutation appends a durable `goal/change` event (version 1) carrying the complete post-mutation snapshot; `clear` writes a revisioned tombstone. The session log is the only durable authority.
- **Compare-and-set mutations.** `goals` accepts only the exact live `Agent` registered under its id. `get()` returns a detached `GoalView`; mutations take a `GoalRef { id, revision }` and reject stale refs. Creation resolves the deployment default internally before committing.
- **Activation is process-local.** `armed` and `disarmed` live in a per-session cache and are never persisted. An attached owner starts disarmed even when replay finds an active durable phase; `disarm()` removes authority without writing a revision or emitting a mutation.
- **Strict replay.** The fold derives lifecycle mutations only from `goal/change` and rejects malformed shapes, discontinuous revisions, illegal phase transitions, non-monotonic per-goal timestamps, and non-sequential admitted rounds. Positive rounds advance only on admitted goal-sourced `user/message` events, and mutation timestamps clamp against the preceding update when wall time moves backward.

### Source map

| File | Role |
|---|---|
| [`src/native.ts`](src/native.ts) | Native Goal service, configuration, mutations and activation |
| [`src/types.ts`](src/types.ts) | Portable Goal identity, state and request types |
| [`src/fold.ts`](src/fold.ts) | Strict replay fold and decoder for durable goal changes |
| [`src/runtime.ts`](src/runtime.ts) | `GoalId` brand, `GoalError` codes, change-version constant |
| [`src/invariant.ts`](src/invariant.ts) | Invariant companion: independent incremental fold over every attached session |

### Events and attribution

Admitted continuation rounds carry `GoalMessageSource { goalId, revision, round }` on their `user/message` events. The fold checks the exact Goal revision and next round. A diagnostic Native Host calls `registerInvariant(invariants, activeSessions)` from `./invariant` to check existing and newly appended records.

### Native profile

Native profiles select `./native`, which provides `goals` through the exact Program-owned `activeSessions` service. The Provider restores strict durable Goal facts after subscribing to persisted events, rejects stale revisions after awaited flushes, and keeps arming only in a process-local root residency lease. Restoring an active Goal does not arm it. Closed or copied Agent/Session owners fail loud; the package adds no writer or model loop.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

The package-level contract is enough for most consumers; read these when you need the surrounding domain and the design rationale.

- [Goal subsystem](../../../Docs/subsystems/goal.md) — the goal types, durable change payloads, and Native service API.
- [Goal group map](../README.md) — the goal packages and how they compose.

- [Goal domain Agent Note](../../../../.agents/notes/implemented/feature/2026-07-19-persisted-same-session-goal-domain.md) — the domain design, alternatives, and decisions.

-----

<a id="model-experience"></a>
## Model Experience

### Goal-state mutations

#### What the model sees

Goal mutations do not inject model context. Tools such as `get_goal` return the current state, and a continuation consumer may render the objective and round state when it schedules model work.

#### Token effect

Goal mutation events add no model tokens by themselves. Tool results and scheduled continuation prompts account for their own visible state.

#### KV Cache effect

There is no KV-cache effect until another component exposes goal state in model-visible input.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the goal service is a poor fit or needs special care. They are current package constraints, not a task backlog.

- **State, not scheduling** — this package does not decide when an armed goal continues, retry abnormal failures, or cancel an active turn; those policies belong to consumer packages such as `dsh-goal-round-driver`.
- **Round-count budget only** — `maxGoalRounds` does not meter tokens, currency, wall time, or provider quotas.
- **No independent evaluator** — the caller that records completion or blocking is authoritative; evaluator-backed certification is deferred to a separate policy layer.
- **One current goal** — parallel objectives and a separate goal database are intentionally absent; history remains available in the session log after replacement or clear.
- **Trusted in-process producers** — a plugin with direct `Session` access can append counterfeit `goal/change` data. Strict replay detects malformed or inconsistent records and leaves goal access failed at that record until the log is repaired; this is integrity detection, not plugin isolation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers; it is explicitly non-authoritative. Open, undecided directions: an always-visible goal context plugin for deployments that want the objective in every model request, and evaluator-backed certification of completion and blocking claims.

</details>
