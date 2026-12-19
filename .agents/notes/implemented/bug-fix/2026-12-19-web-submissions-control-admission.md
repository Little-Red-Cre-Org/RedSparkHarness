# Agent Note: Isolate session/submissions admission from requests and controls

Status: implemented

English | [中文](2026-12-19-web-submissions-control-admission.zh.md)

## Problem

In `NativeWebSessionService`, an active root turn execution holds one slot on `this.requests`, while `this.controls` holds control and read-only preset/human operations (`session/cancel`, `session/status`, `session/answer-human`, `session/mode-controls`, and `session/permission-controls`), each bounded separately by `maxPendingRequests`. When `NativeConversationController` observes a live SSE `user/message` or `submission-update` frame during an active turn, it immediately calls `client.submissions` in the background. Because `session/submissions` previously fell through to `this.requests`, background reads contended with `session/submission/edit`, `session/queue`, or active execution when `maxPendingRequests` was `2`, failing with `NativeConnectionRequestAdmissionError: native-request-owner: capacity` (`native.host.spec.ts:1216` under macOS Seatbelt scheduling in PR #416 and PR #417). Routing `session/submissions` onto `this.controls` instead would avoid `this.requests` contention, but overlapping background `session/submissions` reads could then exhaust `this.controls` and reject `session/cancel` or `session/answer-human`.

## Decision

Give `session/submissions` its own `submissionReads` `NativeConnectionRequestOwner(lifetime, config.maxPendingRequests)` on `NativeWebSessionService`, drained alongside `requests`, `controls`, and `settlements` in `close()`. This keeps read-only inbox projection isolated from both active-turn and inbox-write endpoints (`session/queue`, `session/steer`, `session/dequeue`, `session/submission/edit`, `session/submission/promote`) on `this.requests` and cancellation, status, and human-answer endpoints (`session/cancel`, `session/status`, `session/answer-human`) on `this.controls`, without raising `maxPendingRequests`, introducing unbounded queuing, or changing controller SSE refresh behavior.

## Verification

`rsh/Programs/Web/api/native-web-session-controller/tests/submissions-read-admission.host.spec.ts` covers `maxPendingRequests: 2` active turns across four deterministic tests: holding an SSE-triggered `session/submissions` read open inside `owner.readEvents` while `client.editSubmission` and `client.promoteSubmission` succeed without `capacity` and the controller clears `submissionError`, saturating both `submissionReads` slots with SSE-triggered `client.queue` reads while `conversation.cancel` delivers its `AbortSignal` and `conversation.answerHuman` completes a guarded tool approval without waiting for reads to finish, and releasing read slots after I/O errors and caller aborts while verifying `service.close()` aborts/drains active reads and rejects post-close calls with `native-request-owner: closed`. `rsh/Programs/Web/api/native-web-session-controller/tests/native.host.spec.ts` runs unchanged and passes.

## Alternatives considered

### Route `session/submissions` onto `this.controls`

Sharing `this.controls` with `session/cancel` and `session/answer-human` lets two slow background `session/submissions` reads block cancellation or human responses at `maxPendingRequests: 2`.

### Suppress SSE submission refreshes in `NativeConversationController` or raise `maxPendingRequests`

Suppressing concurrent refreshes breaks `native-controller-follow.spec.ts`, which asserts back-to-back `submission-update` frames issue overlapping `submissions()` reads ordered by `throughSeq`, while bumping limits alters admission capacity semantics.

## Consequences

- Read-only `session/submissions` refreshes cannot starve active-turn mutations on `this.requests` or cancellation and human answers on `this.controls`.
- `this.requests`, `this.controls`, `this.submissionReads`, and `this.settlements` each enforce `config.maxPendingRequests` independently without unbounded queuing and drain together on `NativeWebSessionService.close()`.
- Any deployment permitting concurrent `session/submissions` calls remains capped at `maxPendingRequests` in parallel before returning `native-request-owner: capacity`.
