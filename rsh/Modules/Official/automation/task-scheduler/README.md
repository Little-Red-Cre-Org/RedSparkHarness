---
description: "Create persistent reminders, recurring tasks, and goal tasks."
kind: "package-reference"
---
# @redspark/rsh-task-scheduler

English | [中文](README.zh.md)

## Summary

Create one-shot reminders, recurring tasks, or goal tasks with completion criteria. Plans survive restarts and execution conversations preserve results. Personal reminders append to the creating interactive Session. Goals continue in their scheduled root Session through the selected Goal Provider and driver. The application must stay running, and delivery is not guaranteed during device sleep.

## Table of Contents

- [Goal tasks](#goal-tasks)
- [Dev Note](#dev-note)
- [Use this package](#use-this-package)
- [Graphical management](#graphical-management)
- [Reminders](#reminders)
- [Schedule window and workspace](#schedule-window-and-workspace)
- [Configuration](#configuration)
- [Architecture](#architecture)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

The shipped `native-web` and `native-tui` profiles install the native scheduler on first use. Each profile keeps a separate SQLite database under its profile directory. A root Agent can use `task_schedule` to create, list, pause, resume, delete, and inspect scheduled Agent work, Goal work, and personal reminders. Agent and Goal runs use that Program's root Session authority and persist independent Session results; Goal rounds continue on the same scheduled root. Native personal reminders append one deterministic notice to the creating interactive Session through its sole writer and never start a model turn. The Program persists scheduled origin before publishing the maintenance owner, so Provider replacement and cold restore keep scheduled roots ineligible for interactive task management. Reloading the native profile reattaches management to the same live interactive root Session; delegated and scheduled execution Agents remain unable to manage tasks. When `promptToolPreparation` is visible, or the selected `rootExecution` carries that port, the scheduler binds `prepare`, which installs `task_schedule` for an eligible interactive root before the resume or fork comparison and leaves scheduled and delegated admissions without it. A rejected comparison removes only the registration that attempt created; releasing the owner does not. Stored plans survive process restart, while interrupted receipts are not replayed or rearmed. Goal tasks require the Goal Provider and driver; the shipped native-web profile installs them. The native entry rejects compatibility preset records. Existing profile files are user-owned and are not rewritten when the template changes.

The `taskScheduler.listSchedules()` view returns active, paused, and failed plans without prompts or captured execution configuration. `onSchedulesChanged()` notifies observers after plan and run transactions commit.

Install the `./native` entry into a Host profile with `rootExecution`, `activeSessions`, `agents`, and `tools`. Goal scheduling also requires the Goal Provider and continuation driver. Use an absolute path to a dedicated local SQLite file. Loading the plugin starts scheduling.

Desktop enables this plugin by default through the Native assembly, using `task-scheduler.sqlite` in the Harness home. From a built source checkout, `pnpm dsh --profile native-web` boots the same composition. The [Native schedule controller](../../../../Programs/Web/host/native-schedule-controller/README.md) exposes scheduling through the Native Web connection. A profile patch can override the `task-scheduler` row or disable it explicitly.

In a normal conversation, ask the Agent to use `task_schedule` to create a task with a title, prompt, future RFC 3339 `at` timestamp including its UTC offset, and optional `every_seconds`. A recurring schedule uses a fixed elapsed-time interval, not a calendar rule. Set `kind: "goal"` with `completion_criteria` to create Goal work; `max_goal_rounds` sets its initial round limit. A direct personal reminder is appended to the creating Native Session without a model turn. The schedule captures the workspace and model from the creating Session. No API key or access token is copied to the task database. Existing permission and approval checks remain in force for every execution.

The same tool accepts `list`, `pause`, `resume`, `delete`, and `history`. Management is scoped to the exact creating session; forks cannot manage the parent's tasks. Scheduled execution sessions cannot create further schedules. For Agent work, pause and delete prevent future claims but do not cancel work already started. Pausing a live Goal also pauses its active continuation. A stopped Goal can resume only through an explicit task resume in a direct human turn; cold restore alone does not rearm it. A deleted task's retained history is still readable by its owner. A finished one-shot cannot be resumed.

Overdue one-shot tasks run once after startup. Missed recurring periods coalesce to the latest due occurrence and retain the original interval alignment. A task cannot claim another occurrence while it has a running receipt. An expired execution receipt becomes `interrupted` and its task is paused for inspection, because external effects may have occurred. Interrupted occurrences are never automatically replayed. Completion receipts use durable Agent `turn/end` events: `completed` certifies turn completion, not successful code verification. The execution session contains the actual model response and tool results.

<a id="goal-tasks"></a>
## Goal tasks

Goal tasks take an objective and completion criteria, start once at a future time, and use the existing Goals service and Goal round driver in one scheduled root Session. They cannot repeat on a timer. An attempt defaults to ten goal rounds and shares the execution timeout. Only a durably complete Goal phase after the complete root settles records success; an ordinary completed reply is insufficient. The Agent assesses the criteria and records evidence; this is not independent correctness certification. Paused, blocked, timed-out and interrupted attempts retain their Session. An explicit resume from a direct human turn resumes that same Session and grants another configured round allowance when exhausted. Restart alone does not replay uncertain work or rearm a Goal. The profile must install Goal tools and the Host must mount the Goal Provider and driver.

<a id="graphical-management"></a>
## Graphical management

Open Scheduled tasks in Native Web or Desktop to search and filter plans, review upcoming runs and retained receipts, and create, edit, pause, resume, or delete regular tasks. Each plan belongs to a workspace conversation and can be managed while that conversation is idle. The [Native schedule controller](../../../../Programs/Web/host/native-schedule-controller/README.md) uses the same store as `task_schedule`.

The editor offers one-shot, daily, Monday–Friday, weekly, and fixed-interval schedules with an optional cutoff. Calendar schedules keep the selected UTC+8 clock after a pause. Fixed intervals preserve the remaining wait. Agent occurrences open independent execution Sessions and can use an explicit model and supported reasoning effort. Personal reminders appear in the owning Session without an Agent turn. A plan with retained runs keeps its execution type so each receipt still points to its original Session.

<a id="reminders"></a>
## Reminders

A Native personal reminder appends a notice to its creating Session. This delivery uses the Session writer even when the conversation view is closed. The recorded notice provides reminder history.

<a id="schedule-window-and-workspace"></a>
## Schedule window and workspace

The settings workspace separates **New task**, **Tasks** and **Run history**, with owner-scoped counters. Creation groups task information and timing, groups start and end fields in the timing section, and previews the saved window. An optional **No end time** choice preserves unbounded schedules. Start/end inputs use Beijing time (UTC+8) and are persisted as RFC 3339 instants. `endAt` (tool parameter `end_at`) must be strictly later than `at`; it is an exclusive admission cutoff. No run starts at or after the cutoff, including restart catch-up and queued plans. Already admitted work continues under its ordinary execution timeout. When no further occurrence fits, `nextAt` becomes null. A recurring plan remains active until its end time, even after its last reminder. The UI omits the next-time field when none remains and never substitutes the first occurrence time. Legacy plans without an end remain unbounded. Task cards show planned start/end; history shows actual run start/finish and keeps unfinished runs explicit. Saving successfully switches to the task list.

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `path` | required | Dedicated absolute SQLite path |
| `pollMs` | 250 | Due-time polling interval, 100–60000 ms |
| `runTimeoutMs` | 600000 | Per-run deadline, 1000–86400000 ms |
| `maxConcurrent` | 1 | Maximum running claims, 1–16 |
| `historyLimit` | 50 | Retained finished receipts per task and maximum history response, 1–1000 |
| `minEverySeconds` | 300 | Minimum accepted recurring interval, 60–86400 seconds |

All numeric options require integers. Unloading removes management tools, stops polling, cancels owned executions, drains their disposal, and closes the database without deleting plans.

<a id="architecture"></a>
## Architecture

```mermaid
flowchart LR
  User[Conversation] --> Tool[Scoped task_schedule tool]
  Tool --> Store[SQLite plans and receipts]
  Timer[Disposable timer] --> Store
  Store --> Adapter[Agent execution adapter]
  Adapter --> Runtime[Existing Agent runtime and permission checks]
  Runtime --> Session[Independent persisted session]
  Session --> Receipt[Durable turn settlement]
  Receipt --> Store
  Store --> Root[Native root execution authority]
  Root --> Goal[Goal driver and Goal-source rounds]
  Root --> Reminder[Original interactive Session writer]
  Goal --> Receipt
  Reminder --> Receipt
```

`store.ts` owns validation and transactional claims. `engine.ts` owns polling and cancellation. `native-registry.ts` routes execution through the selected Program and `native.ts` registers the management tool. Reminders use the existing root maintenance owner and flush before their receipt settles. Goals require the durable task claim, exact scheduled root owner and Goal driver admission. SQLite owns task plans and the Session log owns reminder and Goal history. No invariant companion is published because the owning database transaction serializes cross-process claims and tests exercise the lifecycle directly.

<a id="model-experience"></a>
## Model Experience

### Task management and execution

#### What the model sees

One scoped `task_schedule` management tool and JSON text results, plus the scheduled prompt in each execution session. Tool descriptions are snapshot-tested through a real Loader composition. Status does not claim that generated code is correct.

#### Token effect

The tool schema adds a fixed prompt cost. Listing and history add data-dependent output. Agent work consumes the configured provider's normal allowance; personal reminders do not invoke a model.

#### KV Cache effect

The management schema stays stable while configuration is unchanged. Separate execution sessions do not reuse the creating conversation's history; provider-side reuse is not guaranteed.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- No OS wakeup, execution while the application is closed, calendar cron, or external messaging integrations.
- A process crash between claim and model submission can leave an occurrence unexecuted. It is deliberately not replayed, avoiding duplicate external actions. Inspect an interrupted run before creating a replacement.
- Retention bounds run receipts, not execution sessions or total task count. Normal session management owns transcript deletion.
- Preset identifiers refer to current definitions at execution time. Removing a provider, workspace, or preset can make a saved task fail. Credentials stay in the ordinary provider service.

The [decision record](../../../../../.agents/notes/implemented/feature/2026-09-15-agent-task-scheduler.md) records lifecycle and persistence tradeoffs.

Run history exposes details, execution-conversation navigation, and confirmed record deletion. Deleting a finished record archives its execution conversation and removes its reminder. Archiving an execution conversation hides its history and reminders. Recurring plans remain until explicitly deleted. Background reminder polling refreshes newly created execution conversations even while Settings is closed.

Recurring reminders start counting at creation and first fire after one complete interval. Further occurrences use a fixed time grid and never start at the exclusive cutoff. Explicit personal reminders persist directly without queueing model work; goals and other work use the Agent. The default Host poll is 250 milliseconds and the client reminder poll is 500 milliseconds. Sleep, closure and event-loop blocking can delay delivery. Recovery coalesces missed occurrences and records actual dispatch times. Reminder cards omit the next execution time and use Beijing dates with colon-separated clocks.

The inbox shows one card per recurring plan with its latest reminder and retained occurrence count. Each occurrence keeps its receipt and acknowledgement state. New occurrences still notify; after restart only the latest occurrence per plan is displayed. Personal reminders do not invoke a model.

Direct reminders append through the sole Program writer for the interactive Session that created them. The writer flushes before the receipt succeeds. Deleting the Session stops future delivery to it.

Task descriptions can specify relative waits, Beijing clocks, repeat intervals, durations and manual stopping. Timing controls are folded under Adjust time. Explicit description rules must agree with manual settings. Missing timing does not imply immediate execution. Interval-only recurring tasks count from successful creation, have no start-time field, and first execute after one full interval.

Natural-language timing accepts Chinese numeric and written durations, compound waits, Beijing dates and clocks, half-hours and quarter-hours, weekdays, daily or weekly clocks, and explicit clock cutoffs. Undated one-shot clocks mean today and never roll forward when expired. Daily and weekly clocks select their next occurrence and persist fixed UTC+8 intervals. Quoted text is excluded from timing recognition. Multiple clocks, unsupported calendar rules (monthly, yearly, workdays, holidays), and count-based endings require clarification instead of approximation. Reminder intent is separate from work such as checking code before reporting results.

<a id="dev-note"></a>
### Dev Note

None.
