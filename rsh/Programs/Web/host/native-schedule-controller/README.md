---
description: "Expose Native scheduled task metadata to the browser through authenticated RPC and live schedule updates."
kind: "package-reference"
---

# Native schedule controller

English | [中文](README.zh.md)

## Summary

The Native Web application can list scheduled, paused, completed, and failed work and follow committed changes. Schedule rows omit prompts and captured execution configuration. The application must install the task scheduler and this controller.

## Table of Contents

- [Reference](#reference)
- [Invariants](#invariants)
- [Dev Note](#dev-note)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="reference"></a>
## Reference

The Native Web profile installs this controller after `task-scheduler`. It requires the Host Connection, the Native scheduler, and the Web Session controller.

`schedules/list` returns non-deleted plans. `schedules/follow` is an authenticated POST Fetch route that sends an SSE baseline followed by changed rows and removals. The stream reads committed scheduler state; it carries no task prompts or execution configuration.

`schedule` contains the stored RFC 3339 start time and, for repeating work, its fixed elapsed-time interval. `timeZone` preserves that timestamp's explicit UTC offset as `UTC±HH:mm`, or `UTC` for `Z` and `+00:00`. Completed one-shot plans stay in the list so users can reach their receipts.

`schedules/options` lists eligible workspace conversations and editor capabilities. `schedules/detail` loads each plan and its retained receipts through its owning Session’s workspace route. `schedules/create`, `schedules/edit`, `schedules/pause`, `schedules/resume`, and `schedules/delete` use that route and the scheduler’s owner policy. An edit supplies the last loaded revision. `schedules/open-run` verifies a finished receipt before associating its execution Session with the plan’s Workspace for navigation. The Client Consumer is `clientNativeSchedule` from [Native Session](../../client/native-session/README.md).

<a id="invariants"></a>
## Invariants

No runtime invariant companion is published because all reads and writes use the scheduler’s committed plan and receipt state.

<a id="dev-note"></a>
## Dev Note

The task scheduler owns persistence and schedule execution. This package owns the authenticated browser projection.

<a id="model-experience"></a>
## Model Experience

### Native Host

#### What the model sees

The `schedules/create` RPC stores instructions for future execution. Scheduled Agent prompts reach the model through the scheduler’s normal Session execution.

#### Token effect

No model request content is created here.

#### KV Cache effect

No model request content is created here.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The existing Goal lifecycle owns Goal instructions and continuation. The editor changes reminder and scheduled Agent plans.
