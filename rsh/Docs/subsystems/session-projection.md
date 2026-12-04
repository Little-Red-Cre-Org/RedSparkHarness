# Session Projections

English | [中文](session-projection.zh.md)

The session-projection seam — a [capability seam](../capability-seams.md) through which domain host plugins serve whole current values of log-derived per-session state to client carriers: the Service Definition and registry ([dsh-session-projection](../../Engine/session/session-projection), `ctx.sessionProjections`), domain contributors (each registering one pure unit), and carriers (dsh-session-controller's history tail page and `session/projection` push frame). It is one optional capability, not part of the agent-loop spine. The framework drives, the domain computes: the registry subscribes to `session/event` once and folds every committed event through every unit; domains hold no subscriptions and clients never fold domain events — they receive finished values. Design authority: the [session-projection RFC](../../../.agents/notes/proposed/architecture/2026-07-27-session-projection-and-command-log.md); drive/cache/feed contracts: the [package README](../../Engine/session/session-projection/README.md).

Source: [Projection definition](../../Engine/session/session-projection/src/definition.ts) · [Cordis registry](../../Engine/session/session-projection/src/index.ts) · [Native registry](../../Engine/session/session-projection/src/native.ts)

## The unit

`SessionProjectionStateMap` is the merge-extensible table of host fold states, while `SessionProjectionMap` retains the client-visible whole values. A domain contributes one `ProjectionDefinition` per state key; a `wire` block makes that key client-visible, and rendering belongs to the slot system, never this layer:

```ts type-equiv
/**
 * One domain's synchronous projection unit. The registry applies each committed
 * event to its state; domain code owns no subscriptions or Session lifecycle.
 * State must be plain JSON for checkpoints, and an unrelated event must return
 * the same state reference so the registry can skip downstream work.
 */
interface ProjectionDefinition<
  K extends keyof SessionProjectionStateMap,
  S extends SessionProjectionStateMap[K] = SessionProjectionStateMap[K],
> {
  /** The key owned in the merge-extensible state table. */
  key: K
  /** Validates persisted state before it seeds a fold or a whole client view. */
  stateSchema: ZodType<S>
  /**
   * State for the empty log and its immutable Session metadata.
   * @param header - immutable metadata for the Session being projected.
   * @param inheritedEventCount - exact fork-inherited prefix length.
   * @returns the initial state.
   */
  init(header: SessionHeader, inheritedEventCount: SessionLogOffset): NoInfer<S>
  /**
   * Pure transition from one committed event. An unaffected unit MUST return
   * the same state reference; changed references invalidate its cached view.
   * @param state - state covering all prior events.
   * @param event - the next accepted session event.
   * @returns next state, or the same reference when unaffected.
   */
  apply(state: NoInfer<S>, event: SessionEvent): NoInfer<S>
  /** Client view. Omit for host-only units. */
  wire?: K extends keyof SessionProjectionMap ? {
    /** Validates the wire payload before it leaves the host. */
    viewSchema: ZodType<SessionProjectionMap[K]>
    /**
     * Projects internal state to a whole client-visible value. Reuse the same
     * reference when the visible value has not changed; the registry compares
     * successive views with `Object.is`.
     * @param state - the current state.
     * @returns the complete value for this projection key.
     */
    view(state: NoInfer<S>): SessionProjectionMap[K]
  } : never
  /**
   * Non-negative cache version. Bump when serialized state or fold semantics
   * change so old checkpoint rows are discarded instead of forward-applied.
   */
  stateVersion: number
}
```

The whole-value event rule is load-bearing: a state-carrying log event carries the complete post-change state, never a bare delta — it keeps every transition trivially cheap and every served value self-describing (last-wins for consumers).

## The snapshot and the change feed

```ts type-equiv
/**
 * One consistent read cut over every registered client-visible unit for one session.
 * `asOfSeq` is the shared watermark — the seq of the last event every value
 * reflects (`-1` for an empty log).
 */
interface ProjectionSnapshot {
  /** Seq of the last event the values reflect; -1 for an empty log. */
  asOfSeq: SessionSeqCursor
  /** Whole current client value per registered key. */
  values: Partial<SessionProjectionMap>
}
```

```ts type-equiv
/**
 * Change-feed listener: one unit's raw `view` result changed by `Object.is`
 * for one session. `value` is the schema-validated output; `seq` is the
 * unit's watermark at emission (the seq of the event that caused the change).
 */
type ProjectionChangeListener = (
  session: Session,
  key: Extract<keyof SessionProjectionMap, string>,
  value: unknown,
  seq: SessionSeq,
) => void
```

`snapshot(session)` is fully synchronous: a carrier reads it in the same tick as its page slice, so `asOfSeq` covers both reads at one sequence number. It returns only client views, and every value passes its unit's `viewSchema` before return. `stateOf(session, key)` reads one live host state without computing unrelated views; callers must not mutate the borrowed reference. A state-reference change computes one cached raw view, and the change feed fires only when that result changes by `Object.is`; an object-valued view must preserve its reference to suppress publication across internal-only state changes.

The registry reports a throwing change-feed listener and continues the remaining listeners and projection units for the committed event.

<a id="projection-registry"></a>

## Native projection registry

`NativeSessionProjectionRegistry` accepts a known prefix when a reader opens an observation. The Program supplies accepted event batches in order. Consumers can read each client projection at the same sequence. Registration ends when the owning plugin stops.
