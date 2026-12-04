---
description: "Session-telemetry capture seam for deployments and backend authors choosing a reporting backend, mounting redaction rules, or implementing the backend contract."
kind: "package-library"
---

# @redspark/rsh-session-telemetry

English | [中文](README.zh.md)

## Summary

Session telemetry lets deployments send ordered copies of session activity for reporting while preserving the canonical session log. Deployments choose one reporting backend and can redact each outbound copy before delivery; without redaction rules, captured data leaves the process unchanged. The handoff is non-blocking, so reporting does not delay session processing. Delivery is best effort, and queued records may be lost if the process crashes.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount a Native backend that provides `sessionTelemetry`. The [OpenTelemetry Provider](../session-telemetry-otel/README.md) accepts durable feedback commits and hands their authorized log prefixes to its SDK.

### Sharing disclosure

<a id="the-sharing-disclosure"></a>

`sharing` reports the configured mode. The `/feedback` acknowledgement confirms the Session write. Collector delivery is observable through the exporter.

### Redacting records

<a id="the-redact-waterfall"></a>

Register a `session-telemetry/record` listener in the Native scope that owns the redaction policy. Call `next()` to compose with downstream transformations. The Provider withholds a record if the listener throws. Redaction applies to copies and leaves the canonical Session log intact.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Public type exports |
| [`src/types.ts`](src/types.ts) | Shared record vocabulary |
| [`src/native-definition.ts`](src/native-definition.ts) | Native service and record redaction event |
| [`src/records.ts`](src/records.ts) | Copied ledger projection and own-feedback test |

A ledger record carries the event body, sequence, timestamp and Session identity, including seed length for a fork. Assistant events preserve their compact streams. The projector maps recorded tool and turn failures to `error`; redaction policies may assign `warn`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the seam contract is not enough. They move from the shipped backend to the subsystem reference and the decision evidence.

- [OpenTelemetry telemetry backend](../session-telemetry-otel/README.md) — the shipped backend deployments load, with mode and exporter configuration.
- [Session telemetry subsystem](../../../Docs/subsystems/session-telemetry.md) — the capability split and type declarations.
- [Session telemetry revival decision](../../../../.agents/notes/implemented/feature/2026-07-23-session-telemetry-otel-revival.md) — rationale, trade-offs, and rejected alternatives.
- [Session package map](../README.md) — adjacent persistence, projection, title, and telemetry packages.

-----

<a id="model-experience"></a>
## Model Experience

None, as the seam observes the session stream and hands redacted copies outward; it registers nothing model-facing.

#### KV Cache effect

None; the package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


- **Delivery guarantees** depend on the selected backend and SDK. The OpenTelemetry Provider tracks handoff in-process and has no durable delivery receipt.
- **Redaction rules** come from the deployment. Records pass through unchanged when a scope has no policy.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published because this package projects copies and owns no independent Session or exporter state.
