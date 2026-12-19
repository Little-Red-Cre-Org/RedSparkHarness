# Agent Note: 将 Web session/submissions 准入与普通请求和控制操作隔离

Status: implemented

[English](2026-12-19-web-submissions-control-admission.md) | 中文

## Problem

在 `NativeWebSessionService` 中，活动根轮次执行会占用 `this.requests` 的一个配额，而 `this.controls` 承担控制与只读预设/人工操作（`session/cancel`、`session/status`、`session/answer-human`、`session/mode-controls` 与 `session/permission-controls`），两者分别受 `maxPendingRequests` 限制。当 `NativeConversationController` 在活动轮次期间通过实时 SSE 收到 `user/message` 或 `submission-update` 帧时，会在后台立即调用 `client.submissions`。此前 `session/submissions` 落入 `this.requests`，在 `maxPendingRequests` 为 `2` 时会与 `session/submission/edit`、`session/queue` 或活动执行争用仅剩配额，导致以 `NativeConnectionRequestAdmissionError: native-request-owner: capacity` 失败（即 PR #416 与 PR #417 在 macOS Seatbelt 调度下于 `native.host.spec.ts:1216` 暴露的问题）。若改为将 `session/submissions` 并入 `this.controls`，虽可避开 `this.requests` 争用，但重叠的后台 `session/submissions` 读取又会占满 `this.controls`，进而在轮次期间拒绝 `session/cancel` 或 `session/answer-human`。

## Decision

在 `NativeWebSessionService` 中为 `session/submissions` 新增独立的 `submissionReads` `NativeConnectionRequestOwner(lifetime, config.maxPendingRequests)`，并在 `close()` 中与 `requests`、`controls`、`settlements` 一同中止和排空。此举使只读待处理消息投影既不占用 `this.requests` 上的活动轮次与队列写入端点（`session/queue`、`session/steer`、`session/dequeue`、`session/submission/edit`、`session/submission/promote`），也不占用 `this.controls` 上的取消、状态与人工答复端点（`session/cancel`、`session/status`、`session/answer-human`），且不扩大 `maxPendingRequests`、不引入无界排队、也不改变控制器的 SSE 刷新行为。

## Verification

`rsh/Programs/Web/api/native-web-session-controller/tests/submissions-read-admission.host.spec.ts` 在 `maxPendingRequests: 2` 的活动轮次下通过四项确定性测试覆盖：挂起 SSE 触发的 `session/submissions` 读取时 `client.editSubmission` 与 `client.promoteSubmission` 成功且无 `submissionError`；用两次 `client.queue` 触发 SSE 占满 `submissionReads`（`2/2`）后，未等待读取释放即可立即完成 `conversation.cancel` 信号送达以及 `conversation.answerHuman` 驱动的受保护工具审批执行；读取错误及调用方中止后立即释放配额，且 `service.close()` 会中止并等待在途读取完成并在停机后拒绝 `native-request-owner: closed`。`rsh/Programs/Web/api/native-web-session-controller/tests/native.host.spec.ts` 在不改动原断言的前提下通过。

## Alternatives considered

### 将 `session/submissions` 路由到 `this.controls`

与 `session/cancel` 及 `session/answer-human` 共用 `this.controls` 时，两次较慢的后台 `session/submissions` 读取会在 `maxPendingRequests: 2` 下阻塞取消与人工答复。

### 在 `NativeConversationController` 中抑制并发 SSE 刷新或调高 `maxPendingRequests`

抑制并发刷新会破坏 `native-controller-follow.spec.ts` 对连续 `submission-update` 发出重叠 `submissions()` 读取并按 `throughSeq` 处理乱序返回的断言；调高限额则会改变准入配额语义。

## Consequences

- 只读 `session/submissions` 刷新不再挤压 `this.requests` 上的活动轮次变更，也不挤压 `this.controls` 上的取消和人工答复。
- `this.requests`、`this.controls`、`this.submissionReads` 与 `this.settlements` 各自独立强制执行 `config.maxPendingRequests` 上限（无无界排队），并在 `NativeWebSessionService.close()` 时统一清理。
- 并发的 `session/submissions` 调用仍受 `maxPendingRequests` 限制，超出上限时返回 `native-request-owner: capacity`。
