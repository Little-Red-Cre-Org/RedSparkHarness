# User Approval

English | [中文](approval.zh.md)

The [Native approval Provider](../../Modules/Official/interaction/native-approval) answers whether a specific operation may proceed. The [approval Definition](../../Engine/core/approval-definition) describes requests, outcomes and durable policy overrides. Web and ACP connect answerers to the Session they own.


## Identity and outcome

Previously recorded Sessions pair `approval/asked` and `approval/decided` using `ApprovalRequestId`. Native requests use `NativeApprovalRequestId` for their own event pair.

```ts type-equiv
/** Opaque identity pairing one compatibility approval question with its decision. */
type ApprovalRequestId = Branded<'ApprovalRequestId'>
```

`ApprovalOutcome` is closed and fail-closed. `allowed-once` grants only the asked-about action; callers deny on `rejected`, `cancelled`, and `unavailable`. A missing, non-owning, throwing, or non-conforming answerer becomes `unavailable` rather than opening the gate.

```ts type-equiv
/** One-shot outcome returned by the compatibility answerer chain. */
type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
```

## Per-session policy

The latest `approval/policy` event overrides the profile setting. Under `ask`, the Provider passes the request to scoped answerers. Under `never`, it returns `rejected` without dispatching an answerer.

```ts type-equiv
/** Per-Session policy accepted by compatibility approval consumers. */
type ApprovalPolicy = 'ask' | 'never'
```

Both policies contribute their complete current meaning to the cache-safe runtime-context snapshot. The sourced `user/message` is the durable model-visible input; changing approval state appends a new full snapshot after retained history without touching the `system/message` nodes that hold the rendered system prompt.

## Approval request

The historical registry fixture used this owner and call envelope. The [Native Definition](../../Engine/core/approval-definition/src/index.ts) specifies the current request and answerer types.

```ts type-equiv
/** Framework-free request passed to the compatibility approval service. */
interface ApprovalRequest<AgentOwner> {
  readonly agent: AgentOwner
  readonly toolName: string
  readonly callId?: ToolCallId
  readonly reason?: string
  readonly signal?: AbortSignal
}
```

## Dispatch and audit

The Program records the approval question and decision through its active Session writer. The decision must be durable before the tool proceeds.

The Session audit remains in the log. The model sees the tool outcome and the current policy snapshot.

## Native approval dispatch

The Provider confirms the exact registered Agent. An answerer returns `undefined` to delegate. Unanswered requests resolve `unavailable`, and stopping the Provider resolves its unsettled requests `cancelled`.

The native Provider owns neither a Session nor a Cordis event. Its consuming application records the `native-approval/asked` and `native-approval/decided` audit pair, then renders the tool outcome. Native headless applies this path to its fixed `write_file` tool and forwards it to a contributed tool that declares an approval reason. The distinct names keep native request ids and policy data separate from the user-approval audit payloads.

For ordinary root requests, a tool owner may supply complete resolved cwd and target identities. NativeTools binds its detached, frozen and validated JSON parameters; headless fingerprints the tool name, those identities and canonical parameters with object keys sorted and array order preserved. A remembered decision carries `NativeApprovalSessionGrant` in the existing `native-approval/decided` event. The sole writer reads that durable prefix and reuses only the original Session identity and exact fingerprint. Cold restore can reuse it; a fork or copied prefix retains the original identity and cannot inherit its authority. `never`, execution-policy denial, exact-owner approval and delegated denial precede reuse. The decision append and flush must succeed before execution. Sandbox escalation and requests without complete owner context remain one-shot.

Source: [`rsh/Modules/Official/interaction/native-approval/src/index.ts`](../../Modules/Official/interaction/native-approval/src/index.ts)
