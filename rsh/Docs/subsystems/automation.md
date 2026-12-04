# Agent automation

English | [中文](automation.zh.md)

The [task scheduler](../../Modules/Official/automation/task-scheduler/README.md) composes independent Agent executions from persisted plans. Its [decision record](../../../.agents/notes/implemented/feature/2026-09-15-agent-task-scheduler.md) owns restart and duplicate-execution tradeoffs. Existing [session-local reminders](schedule.md) have a separate owner and delivery contract.

## Records and authority

[TaskInput and Task](../../Modules/Official/automation/task-scheduler/src/types.ts) capture the title, prompt, absolute workspace, provider and model identifiers, first target and optional fixed interval. A compatibility plan carries Agent and permission presets; a native plan instead carries an immutable Program route and resolved execution configuration. A plan belongs to its creating session. Its state controls future admission; a null next target means a one-shot occurrence has already been claimed. Credentials remain in the provider's credential service.

[Run](../../Modules/Official/automation/task-scheduler/src/types.ts) identifies one occurrence and records its scheduled time, start, deadline, settlement, execution-session link and outcome. All numeric times are Unix milliseconds. SQLite owns plans and receipts; the execution session owns model messages and tool results. A completed receipt means the durable Agent turn ended, not that generated code passed verification.

## Admission window

The optional RFC 3339 `TaskInput.endAt` is exclusive and later than `at`. Plan expiry clears future admission without cancelling a running receipt. Startup does not catch up plans whose end has passed. A null `Task.nextAt` also represents an exhausted bounded interval plan, not only a claimed one-shot. The `CreateTaskRequest` and `task_schedule.end_at` inputs share this storage validation.

## Admission and lifecycle

[TaskStore](../../Modules/Official/automation/task-scheduler/src/store.ts) creates a running receipt and advances the next target in one immediate SQLite transaction. A unique task/target pair and the running-claim check prevent duplicate admission of the same occurrence and overlapping claims for one task. Missed recurring periods coalesce to the latest due target. Expired claims become interrupted and pause their task; their external effects are uncertain.

[SchedulerEngine](../../Modules/Official/automation/task-scheduler/src/engine.ts) owns polling and cancellation. The [Native Provider](../../Modules/Official/automation/task-scheduler/src/native-registry.ts) executes through the selected Program’s root Session authority, refuses stored route drift, and reads durable turn settlement. Plugin unload stops admission and drains cancellation before closing the connection. Stored plans remain available after restart.

## Notification records

`TaskNotice` describes one application-scoped occurrence card that transitions from due to its actual outcome: stable occurrence/phase identity, title, bounded body, timestamp, optional execution-session identifier and read flag. Committed plans and run receipts are its authority; queued and admitted due notices share the task/target identity. The additive SQLite version 2 `notice_reads` table owns explicit acknowledgement only; pruning a receipt prunes its acknowledgement rows. A due notice does not assert execution success. Native notifications are best-effort projections of unread notices.

## Migration boundary

The GUI contracts are `CreateTaskRequest` (human scheduling fields), `SchedulerOwner` (an eligible open root session) and `SchedulerSnapshot` (owner-scoped plans, receipts and interval limits). Their declarations live in [gui-types.ts](../../Modules/Official/automation/task-scheduler/src/gui-types.ts).

[Plugin composition and the scoped management tool](../../Modules/Official/automation/task-scheduler/src/native.ts) connect these components. The authenticated settings panel manages schedules owned by its selected root Session through the [schedule controller](../../Programs/Web/host/native-schedule-controller/README.md).

## Native API

[Task schedule requests and snapshots](../../Modules/Official/automation/task-scheduler/src/native-types.ts) define the management data.
