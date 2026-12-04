# Agent Note: Native scheduled task management

Status: implemented

English | [中文](2026-12-04-native-task-management.zh.md)

## Problem

The scheduler already persisted plans and execution receipts. The global browser panel could show plan metadata and change admission state. Creating a plan required a conversation with the Agent, and the panel could neither edit instructions nor show the receipts.

## Decision

The [Native schedule controller](../../../../rsh/Programs/Web/host/native-schedule-controller/README.md) uses the owning Session’s workspace route to edit plans and read receipts while the conversation is idle or running. A plan revision rejects stale edits while the scheduler’s transaction preserves earlier receipts. Calendar rules use the existing Beijing clock and stay aligned after pauses. An optional model override is saved as a Session model selection on each independent Agent execution before its first turn.

## Alternatives considered

- **Keep a browser-owned plan catalog.** Browser mutations and Agent-created plans would need reconciliation after each update and after reconnecting.
- **Reuse the paused interval for calendar rules.** Adding the remaining wait to the resume time changes the chosen weekday or clock time.

## Consequences

The [scheduler](../../../../rsh/Modules/Official/automation/task-scheduler/README.md) remains the execution and receipt authority. Older plans retain their original timing semantics. The global list retains completed plans so users can open their runs.
