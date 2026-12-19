# Agent Note: Admit session/submissions on the Web control request owner

Status: implemented

English | [中文](2026-12-19-web-submissions-control-admission.zh.md)

## Problem

In `NativeWebSessionService`, an active root turn execution holds one slot on `this.requests`, while `this.controls` holds control and read-only status/preset operations (`session/cancel`, `session/status`, `session/answer-human`, `session/mode-controls`, and `session/permission-controls`), each bounded separately by `maxPendingRequests`. When `NativeConversationController` observes a live SSE `user/message` or `submission-update` frame during an active turn, it immediately calls `client.submissions` in the background. Because `session/submissions` fell through to `this.requests`, a background `session/submissions` read overlapped `session/submission/edit`, `session/queue`, or active execution when `maxPendingRequests` was `2`, failing either `session/submission/edit` or `session/submissions` with `NativeConnectionRequestAdmissionError: native-request-owner: capacity` (`native.host.spec.ts:1216` under macOS Seatbelt scheduling in PR #416 and PR #417).

## Decision

Route `session/submissions` through `this.controls` alongside `session/mode-controls` and `session/permission-controls` in `NativeWebSessionService.handle`. This keeps read-only inbox projection isolated from active-turn execution and inbox write endpoints (`session/queue`, `session/steer`, `session/dequeue`, `session/submission/edit`, `session/submission/promote`) on `this.requests` without raising `maxPendingRequests`, removing controller SSE refresh concurrency, or weakening request-owner admission bounds.

## Verification

`rsh/Programs/Web/api/native-web-session-controller/tests/submissions-read-admission.host.spec.ts` holds an SSE-triggered `session/submissions` read open inside `owner.readEvents` under `maxPendingRequests: 2` while a root turn is active, verifies `client.editSubmission` and `client.promoteSubmission` succeed without `native-request-owner: capacity`, confirms `conversation.getSnapshot().submissionError` remains `undefined`, and verifies `maxPendingRequests: 2` still rejects a third concurrent operation on both `this.controls` and `this.requests`. `rsh/Programs/Web/api/native-web-session-controller/tests/native.host.spec.ts` runs unchanged and passes.

## Alternatives considered

### Suppress or serialize concurrent SSE submission refreshes in `NativeConversationController`

Deferred refreshes break existing client behavior verified by `native-controller-follow.spec.ts`, which expects back-to-back `submission-update` frames to issue overlapping `submissions()` reads and resolve out-of-order responses by `throughSeq`.

### Exclude active root turns from `this.requests` or raise `maxPendingRequests`

Excluding turn execution from `this.requests` or bumping `maxPendingRequests` in `native.host.spec.ts` would alter `maxPendingRequests` admission capacity semantics instead of fixing the misrouted read endpoint.

## Consequences

- Read-only `session/submissions` calls no longer compete with active root turns and inbox mutations on `this.requests`.
- Both `this.requests` and `this.controls` retain their exact configured `maxPendingRequests` capacity bounds and failure codes.
- `session/submissions` shares control-lane capacity with `session/mode-controls`, `session/permission-controls`, `session/status`, `session/cancel`, and `session/answer-human`.
