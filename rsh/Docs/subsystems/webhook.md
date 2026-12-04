# Webhook runtime

English | [中文](webhook.zh.md)

The Webhook subsystem turns authenticated external deliveries into zero or more ordinary root Sessions. Provider adapters own authentication and generic JSON intake; trusted programmatic rules own conditions and external calls; The Native registry owns rule lifetime and Session creation. The Native GitHub entry shares the selected Native HTTP listener, invokes trusted Native rules, and confirms correlated durable inbox admission for every non-null request before acknowledging HTTP. The [implemented webhook decision](../../../.agents/notes/implemented/feature/2026-08-22-fire-and-forget-webhook-sessions.md) records the original rule and delivery model; the [HTTP route and Native ingress decision](../../../.agents/notes/implemented/architecture/2026-10-07-http-route-definitions-and-native-github-ingress.md) records transport and admission ownership.

## Shared values

`WebhookRuleId`, `WebhookSourceId`, and `WebhookDeliveryId` are opaque strings. A delivery id is provenance only: the runtime neither stores nor deduplicates it.

`WebhookEventMap` is merge-extensible by provider kind. `WebhookEventOf<K>` selects a known provider event and otherwise admits generic lossless JSON, allowing an out-of-tree adapter without changing the runtime package.

`VerifiedWebhookDelivery<K>` contains `kind`, configured `source`, provider `deliveryId`, normalized `event`, and non-negative safe-integer `receivedAt`. The runtime validates, detaches, and freezes the entire value before dispatching it to more than one rule.

`WebhookRule<K>` contains a unique id, provider kind, and `run(delivery, signal)`. The callback may execute arbitrary trusted code. It returns `null` or one `WebhookSessionRequest`, and it must observe the signal for asynchronous work that should stop when the registration unloads.

`WebhookSessionRequest` requires an absolute `workspacePath`, title, text prompt, agent preset, and permission preset. Optional `model` names an explicit provider/model route plus optional output-token cap and uses that adapter's reasoning default. Omission snapshots the complete current deployment selection, including reasoning effort, until the first request records its durable header.

## Fire-and-forget dispatch

`dispatch()` snapshots matching rules and awaits their callbacks concurrently. It starts admitting non-null requests once every callback has succeeded. Removing a rule closes admission, cancels active calls, and drains them.

The runtime has no queue, retry, deduplication, execution status, crash replay, Agent-status listener, or completion result. Repeated delivery may create repeated Sessions. The only active-operation table is private teardown bookkeeping and disappears with the process.

## Session creation

The registry detaches a rule request before asynchronous preflight. It validates the permission and Agent presets, resolves the canonical Workspace and prepares the Session, title, permissions and optional model through root execution. Before submitting the prompt, it verifies the Session cwd and unique Workspace ownership.

The Native follow-up is a normal durable user-role message with `source.kind: "webhook"` and provider/source/delivery/rule provenance. Its correlated accepted inbox insertion is the admission commit point. HTTP `202` waits for each non-null request to reach that point; it does not wait for model completion. A `null` rule creates no Workspace route, Agent, Session, or model request. Native first resolves all matching rule callbacks, so callback failure creates no partial Session action. With several returned requests, a pre-admission failure returns an HTTP error after all sibling actions settle; any sibling whose inbox was already accepted remains durable.

Failed attachment disposes the new Agent before a prompt exists. A failure between attachment and prompt admission attempts Workspace detach and Agent disposal without replacing the original error. A Workspace automatically created during preflight remains because another concurrent caller may already use it.

## GitHub adapter

The GitHub adapter resolves credentials per request and verifies the signature before parsing the original JSON body. Rules validate the event fields they use.

The `./native` entry registers on the route listener provided by Native Web Assets, after that listener's `/api`, mounted-channel, and Client-page checks. It dispatches through `webhookRules`. Each `WebhookSessionRequest` is prepared through the selected Program: its canonical Workspace path must pass configured allowed roots and sandbox policy; its Agent preset, permission preset, title, and optional model selection are applied through the normal root owner; the prompt is durably enqueued as a user message and correlated to its exact `agent/inbox/spliced` event. Pre-inbox failures return `503`. After admission, the root's final outcome remains owned by `rootExecution` and is logged. Unload withdraws route admission, aborts rule callbacks and pre-admission work, and drains route handlers and owned execution. This path does not install a second application, Agent registry, or Session writer.

After canonical path, preset, permission, and optional model admission, Workspace registry creation is a durable commit. If later Session preparation fails, valid Workspace metadata may remain while this action's temporary route and Agent are drained. A Session whose inbox was admitted remains durable after its turn and route settle. If failure occurs before inbox admission, Native drains only the exact fresh execution and may move its Session bytes to recoverable deletion; it does not delete durable Workspace metadata.

Complete Native Web support requires dynamic `workspaceRoutes` and `createWorkspaceRoute` on the selected `rootExecution` Provider, alongside Workspace registry, Agent and permission presets, and recoverable Session deletion. The current SDK facade does not expose dynamic Workspace creation, so the Native Webhook provider refuses that composition instead of silently sending events to a base root. ACP wiring is not part of the current Native Web path.

The [GitHub review guide](../user/guide/github-review.md) describes how a trusted Native rule admits a review request through the Native Web listener.

## Native API

Use [`webhookRules`](../../Modules/Official/webhook/webhook/src/native-definition.ts) to register a rule. The adapter calls `dispatch(delivery, route)` and waits for durable inbox admission for each returned request.
