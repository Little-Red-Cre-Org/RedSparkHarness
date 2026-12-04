# Session 遥测

[English](session-telemetry.md) | 中文

Native 遥测定义公开所选共享模式和外发记录类型。[OpenTelemetry Provider](../../Engine/session/session-telemetry-otel/README.zh.md) 消费活动所有者和冷写入者的持久反馈，按 Session 标识串行捕获，对独立副本脱敏，再把获准前缀交给 SDK。

## Native 服务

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

## 记录类型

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

脱敏使用 Native `session-telemetry/record` waterfall。Collector 可按 Session 标识、格式版本和事件序号去重。Provider 游标跟踪 SDK 交接。
