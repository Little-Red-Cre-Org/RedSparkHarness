# Session telemetry

English | [中文](session-telemetry.zh.md)

The Native telemetry Definition exposes the selected sharing mode and the outbound record vocabulary. The [OpenTelemetry Provider](../../Engine/session/session-telemetry-otel/README.md) consumes durable feedback from live owners and cold writers. It serializes capture by Session id, redacts independent copies, and hands the authorized prefix to the SDK.

## The Native service

```ts type-equiv
/** Native telemetry service provided by an explicitly selected backend. */
interface NativeSessionTelemetryOperations {
  /** Selected sharing policy; this does not confirm collector delivery. */
  readonly sharing: SessionTelemetrySharingStatus
  /** @param record - direct submissions are refused by FEEDBACK_ONLY backends. */
  emit(record: SessionTelemetryRecord): void
  /** @returns completion after accepted exporter work has drained. */
  shutdown(): Promise<void>
}
```

## The logical record

```ts type-equiv
/**
 * Severity of a telemetry record, pre-mapped at capture so a receiver can
 * alert with zero configuration: `error` for events whose own outcome flag
 * says so (the tool-result block's `isError`, `turn/end` error reasons) and for
 * `agent-error` operational records. Captured events otherwise default to
 * `info`; `warn` remains available to `session-telemetry/record` policies and
 * backends.
 */
type SessionTelemetrySeverity = 'info' | 'warn' | 'error'
```

```ts type-equiv
/**
 * One logical record handed to a backend — the capture contract's whole outbound
 * vocabulary. Ledger records mirror session-log events one-to-one;
 * operational records (`channel: 'ops'`) carry the two signals with no log
 * home (`agent-error`, `shutdown`) and deliberately omit `event.seq`-style
 * identity so they can never be mistaken for ledger rows.
 */
interface SessionTelemetryRecord {
  /** Ledger (session-log mirror) or ops (operational signal) channel; backends keep the two under separate instrumentation scopes. */
  channel: 'ledger' | 'ops'
  /** Unix epoch milliseconds — the source event's append time for ledger records, the emission time for ops records. */
  time: number
  /** Pre-mapped alerting severity; see {@link SessionTelemetrySeverity}. */
  severity: SessionTelemetrySeverity
  /**
   * Identity attributes, deliberately minimal: ledger records carry
   * `session.id`, `session.format_version`, `event.type`, `event.seq`, plus optional
   * `session.cwd` / `session.parent_id`; a seeded Session also carries
   * `session.seed_length` from its exact inherited event count;
   * ops records carry `telemetry.op`, `session.id`, and (for `agent-error`)
   * `agent.id`, `turn`, `step`, `error.name`. Anything recoverable from the
   * body is intentionally NOT duplicated here.
   */
  attributes: Record<string, string | number>
  /**
   * The complete payload: a deep copy of the session event's `data` for
   * ledger records (JSON-serializable by `Session.append`'s own
   * validation), or the op payload for ops records. Never mutated after
   * handoff.
   */
  body: unknown
}
```

```ts type-equiv
/**
 * Deployment-selected session-sharing mode, not confirmation of SDK delivery.
 */
type SessionTelemetrySharingStatus = 'full' | 'feedback-only' | 'disabled'
```

Redaction uses the Native `session-telemetry/record` waterfall. The collector can deduplicate by Session id, format version, and event sequence. The provider cursor tracks SDK handoff.
