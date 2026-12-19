# Agent Note: 将 Web session/submissions 纳入控制请求准入

Status: implemented

[English](2026-12-19-web-submissions-control-admission.md) | 中文

## Problem

在 `NativeWebSessionService` 中，活动根轮次执行会占用 `this.requests` 上的一个配额，而 `this.controls` 承担控制与只读状态/预设操作（`session/cancel`、`session/status`、`session/answer-human`、`session/mode-controls` 与 `session/permission-controls`），两者分别受 `maxPendingRequests` 限制。当 `NativeConversationController` 在活动轮次期间通过实时 SSE 收到 `user/message` 或 `submission-update` 帧时，会在后台立即调用 `client.submissions`。由于 `session/submissions` 此前落入 `this.requests`，在 `maxPendingRequests` 为 `2` 时，后台 `session/submissions` 读取会与 `session/submission/edit`、`session/queue` 或活动执行争用仅剩的配额，导致 `session/submission/edit` 或 `session/submissions` 以 `NativeConnectionRequestAdmissionError: native-request-owner: capacity` 失败（即 PR #416 与 PR #417 在 macOS Seatbelt 调度下于 `native.host.spec.ts:1216` 暴露的问题）。

## Decision

在 `NativeWebSessionService.handle` 中将 `session/submissions` 与 `session/mode-controls`、`session/permission-controls` 一并路由到 `this.controls`。此举将只读待处理消息投影与 `this.requests` 上的活动轮次执行及队列写入端点（`session/queue`、`session/steer`、`session/dequeue`、`session/submission/edit`、`session/submission/promote`）隔离，无需调高 `maxPendingRequests`、关闭控制器的并发 SSE 刷新或放宽请求配额限制。

## Verification

`rsh/Programs/Web/api/native-web-session-controller/tests/submissions-read-admission.host.spec.ts` 在 `maxPendingRequests: 2` 与活动根轮次下通过 `owner.readEvents` 挂起由 SSE 触发的 `session/submissions` 读取，验证 `client.editSubmission` 与 `client.promoteSubmission` 不再出现 `native-request-owner: capacity` 且 `conversation.getSnapshot().submissionError` 保持为 `undefined`，并验证当 `this.controls` 或 `this.requests` 各自达到 `maxPendingRequests: 2` 并发上限时第 3 个请求仍被拒绝。`rsh/Programs/Web/api/native-web-session-controller/tests/native.host.spec.ts` 在不改动原断言的前提下通过。

## Alternatives considered

### 在 `NativeConversationController` 中抑制或串行化并发 SSE 刷新

推迟或合并刷新会破坏 `native-controller-follow.spec.ts` 已验证的客户端行为；该测试明确要求连续的 `submission-update` 帧发出重叠的 `submissions()` 读取并按 `throughSeq` 处理乱序返回。

### 将活动根轮次移出 `this.requests` 或调高 `maxPendingRequests`

将轮次执行移出 `this.requests` 或调高 `native.host.spec.ts` 中的 `maxPendingRequests` 会改变配额限制语义，而非修正只读端点所在的准入通道。

## Consequences

- 只读的 `session/submissions` 调用不再与 `this.requests` 上的活动根轮次及队列变更争用配额。
- `this.requests` 与 `this.controls` 均保留原有的 `maxPendingRequests` 上限语义与错误码。
- `session/submissions` 与 `session/mode-controls`、`session/permission-controls`、`session/status`、`session/cancel` 及 `session/answer-human` 共用控制通道配额。
