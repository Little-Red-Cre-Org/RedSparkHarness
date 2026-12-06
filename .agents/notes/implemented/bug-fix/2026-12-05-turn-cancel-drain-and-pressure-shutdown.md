# Agent Note: Record finished tool bodies before abort and stop an in-flight pressure summary on Provider replacement

Status: implemented

English | [中文](2026-12-05-turn-cancel-drain-and-pressure-shutdown.zh.md)

## Problem

A cancelled parallel dispatch reported settlement to the Rust controller without writing tool bodies that had already finished. Crash repair then marked those calls `TOOL_OUTCOME_UNKNOWN`, so a later model request could not see the completed read. Separately, replacing the compaction Provider while `stepPressure` was summarizing returned before that summary was aborted, and the old summary could still commit into the live Session.

## Decision

Drain walks the dispatched calls in order. A tool body that already resolved is appended with `recordResult` before the controller accepts abort. A call that is still unknown is left for the existing owner repair, and a call that was not started is not dispatched. `NativeBasicCompaction` tracks each direct `stepPressure` call and aborts it from the same disposer that drains hooks and overflow recovery. The summarizer stops waiting on the model stream when that signal aborts, so the in-flight summary is not committed. The Session owner is unchanged.

`dsh --profile headless --preset <id>` selects a standing preset for one fresh Session and does not write the saved default. `--resume` rejects `--preset`.

## Verification

The mixed parallel cancellation is the reviewer script that starts reads `a` and `b`, lets `b` finish, then sends SIGINT before exclusive `c`. After the fix, `b` keeps its finished text and `c` has no `tool/call`. The pressure probe replaces `auto: true` with `auto: false` while the summary stream is blocked. Replacement aborts that stream, the same owner remains, and the next model request does not contain the old summary.

## Alternatives considered

### Why not invent an unknown result for every started call?

A finished body is already known. Replacing it with `TOOL_OUTCOME_UNKNOWN` hides a completed read and invites the model to repeat it.

### Why not let the old summary finish after replacement?

The replacement selected `auto: false`. Committing the previous Provider's summary applies a policy the Host has already removed.

### Why not change the saved default when `--preset` is set?

The flag is one fresh Session's explicit choice. The saved default still governs later Sessions that do not pass it.

## Consequences

- Cancelled parallel batches keep finished tool results in call order and repair only unknown calls.
- Provider replacement waits until the direct pressure summary has stopped, and that summary does not land.
- Headless can verify a candidate preset id without restarting another Host or rewriting the saved default.
