---
description: "The unified session-history query service for consumers and backend authors: exact reads, relationship traces, and provider-independent filters over live and durable session logs."
kind: "package-reference"
---

# @redspark/rsh-session-query

English | [中文](README.zh.md)

## Summary

Query live and stored Session history, inspect bounded event context, and trace relationships from the Native Host. Reads prefer active owners and return snapshots from one consistent observation. The SQLite Provider adds ranked full-text search over the same sources.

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

Install the exact Provider from the root or `./native` entry and request `sessionQuery` from the Host. Select [`@redspark/rsh-session-query-sqlite`](../session-query-sqlite/README.md) as the sole Provider when the program needs ranked full-text search. Both entries expose the same `SessionQueryOperations` interface.

Importing the Provider requires the `@redspark/rsh-native-agent` peer for its turn-boundary projection definition.

### What you can do

| Operation | What you get |
|---|---|
| `listSessions()` | Every logical session, newest first, with `live` and `persisted` availability flags |
| `readSession(id)` | The complete detached raw log, without making the session live; cold reads replay-validate it |
| `filterSessions(filters)` | Sessions matching ANDed metadata and availability predicates |
| `filterEvents(id, filters)` | Semantic event documents matching metadata and literal-text predicates |
| `readTitleSnapshots(ids)` | The latest folded title per session, bound to its source header |
| `listEvents(id)` / `readSurface(id)` | Lightweight per-event records, or the complete current model surface |
| `readEvent(request)` | One full event plus a bounded raw-log window around it |
| `traceSession(id)` | The known ancestor chain and recursive descendant trees |
| `traceEvent(request)` | One event's positional replacements and cited source-event relationships |
| `searchSessions(request)` / `searchEvents(request)` | Full-text search pages, implemented by the mounted backend |

The Native runtime implements the same `SessionQueryOperations` Definition, including exact reads, filters, event windows, and relationship traces. The Native SQLite Provider is the sole `sessionQuery` Provider when selected and adds ranked search to those operations; an exact-only runtime rejects search with `SESSION_QUERY_SEARCH_DISABLED`. Live reads capture the active owner's event count before awaiting its read and keep that prefix fixed; the resident Session validates accepted history. Cold reads use a short-lived handle, verify the persistence binding and revision around the read, and replay-validate a detached Session. Optional projection rows seed the shared fold, while the event log remains authoritative. Observation leases pin prepared cold revisions until disposal, and runtime close stops admission, cancels and joins accepted reads, and releases its turn-boundary registration.

Application handlers keep these reads inside the Host invocation that owns the request: API handlers use `host.run()`, while application-owned runs use `host.runOwned()` so Host replacement or shutdown drains their selected Providers ([Host installation and cleanup](../../../Core/runtime-diagnostics/native-runtime/README.md#installation-and-cleanup)).

Body-free records expose only `SessionHeader.isSeeded`. Reads that return event bodies (`readSession`, `readSurface`, `readEvent`) and retained `SessionObservation` values also carry the exact `inheritedEventCount`, so callers can distinguish inherited and owned events without inferring a cut from the log.

### Filters

`SessionResultFilter` narrows sessions by id, nullable cwd, created-at range, nullable parent, or source availability; `SessionEventResultFilter` narrows events by seq/time range, event type, surface, or literal text. Filter arrays are ANDed and list values within one clause are ORed; empty list values match nothing, ranges are inclusive, and malformed ranges or unknown closed-union values fail with `SESSION_QUERY_INVALID_FILTER`.

The text clause is a literal, case-insensitive, whitespace-flexible scan of extracted semantic text — not a full-text query. Use it for arbitrary substring recall; use the mounted backend's search methods when you need ranked full-text results.

### Configuration

The inherited knobs are set through the mounted backend's config:

| Field | Default | Meaning |
|---|---|---|
| `readWindowMax` | `50` | Maximum `before`/`after` raw events accepted by `readEvent` |
| `persistedReadConcurrency` | `4` | Concurrent persisted-log reads in one batch title read |
| `preparedSessionCacheSize` | `5` | Cold prepared-Session observations retained for reuse across `observeSession` reads |

### Failures and recovery

Failures are typed with a stable `SessionQueryError.code`. The ones you will meet: `SESSION_QUERY_SESSION_NOT_FOUND` when an id is absent; `SESSION_QUERY_SOURCE_CONFLICT` when live and persisted observations of one session disagree on immutable headers; `SESSION_QUERY_PERSISTENCE_FAILED` when mounted persistence is unreadable; `SESSION_QUERY_CORRUPT_SESSION` when a durable record fails Session validation; and `SESSION_QUERY_INVALID_SURFACE` when a loaded log breaks the surface contract. Reads targeting a known live session never consult persistence, so a failing backend cannot make current in-memory history unreadable.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the service and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The service is built on one separation and three commitments:

- **Live-preferred corpus.** The active owner supplies live history. The selected persistence provider supplies cold history. Conflicting immutable headers fail the read.
- **Detached results.** All returned headers, events, and records are cloned; nothing exposes live state or a retained subscription.
- **Shared exact reads.** The search backend supplies two full-text operations to the same runtime that serves exact reads, filters and traces.
- **One canonical surface fold.** `listEvents`, `readSurface`, and `traceEvent` validate the whole log with the same `dsh-session` fold, so search and traces agree with model-history derivation.

The decision history lives in the [unified service decision](../../../../.agents/notes/archived/architecture/2026-07-23-unified-session-query-service.md), the [tracing note](../../../../.agents/notes/archived/feature/2026-07-13-session-query-tracing.md), and the [SQLite provider note](../../../../.agents/notes/archived/feature/2026-07-10-sqlite-session-query-provider.md).

### Source map

| File | Role |
|---|---|
| [`src/definition.ts`](src/definition.ts) | `SessionQueryOperations` service interface |
| [`src/index.ts`](src/index.ts) | Package root exports |
| [`src/native.ts`](src/native.ts) | Native query runtime and shared-service exports |
| [`src/native-source.ts`](src/native-source.ts) | Exact active-owner and persistence adapters with fixed live cuts |
| [`src/native-observation.ts`](src/native-observation.ts) | Native source selection, leases, revision checks, and projection snapshots |
| [`src/cold-read.ts`](src/cold-read.ts) | Handle-based cold log read with in-memory interrupted-turn closers |
| [`src/types.ts`](src/types.ts) | Public records, filters, requests, and page types |
| [`src/config.ts`](src/config.ts) | Inherited config and the closed `SessionQueryError` taxonomy |
| [`src/filters.ts`](src/filters.ts) | Provider-independent predicates and the literal text scan |
| [`src/extraction.ts`](src/extraction.ts) | First-party semantic text extraction per event type |
| [`src/documents.ts`](src/documents.ts) | Surface-aware semantic document projection |
| [`src/tracing.ts`](src/tracing.ts) | One-shot session-lineage and event-relationship tracing |
| [`src/sources.ts`](src/sources.ts) | Immutable-header compatibility check |
| — | No runtime invariant companion is published; query results are immutable per-call projections whose lineage and event relations are validated while they are built; the service retains no observable result state. |

### Corpus resolution

Listings combine durable records from a stable persistence binding with current active owners. Point reads consult persistence only when no owner is active. Cold reads close their handle before returning and repair interrupted turns in memory. Batch title reads bound concurrency, report per-Session errors and join accepted work before returning the caller’s cancellation reason.

### Observation cache

An observation fixes the live owner and event count before awaiting the log. If the owner detaches during the read, the reader selects the current source again. Cold observations compare the persistence binding and revision before and after reading. The bounded cache reuses matching revisions and evicts the least recently used unpinned revision. Observation leases pin revisions until disposal. Optional matching checkpoint rows shorten projection replay.

### Reads and traces

Exact log, surface and window reads validate detached cold history with `Session.fromRestore` without exposing its local resume marker. `listEvents` folds the raw cut and `traceEvent` checks that its target exists before validating the surface and event relationships. Session lineage reads the corpus once and walks parents and descendants in deterministic order.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shared query vocabulary to the concrete backend and the decision evidence.

- [Session Query subsystem reference](../../../Docs/subsystems/session-query.md) — the full type-level contract: records, filters, search pages, lineage, bounded reads, and errors.
- [dsh-session-query-sqlite](../session-query-sqlite/README.md) — the shipped full-text backend and its index lifecycle.
- [dsh-tool-session-query](../tool-session-query/README.md) — the model-facing consumer built on this service.
- [Session query relationship tracing](../../../../.agents/notes/archived/feature/2026-07-13-session-query-tracing.md) — trace semantics and the validation boundary.
- [SQLite FTS5 session search](../../../../.agents/notes/archived/feature/2026-07-10-sqlite-session-query-provider.md) — how the search surface is implemented and reconciled.

-----

<a id="model-experience"></a>
## Model Experience

None, as the trusted query service exposes cloned records only to callers and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this package is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **No caller authorization** — this is trusted context-wide infrastructure; a model tool or UI must constrain which sessions its caller may inspect.
- **Search requires one selected backend** — the exact-only Native runtime rejects search as disabled; the SQLite Provider implements ranked search.
- **Exact reads inspect complete histories** — cold snapshot and window reads validate full logs; active reads use the resident Session's validated history. Surface projection and event traces still inspect every relevant event, so very large histories pay per-call cost; `listSessions` stays lightweight.
- **Literal text scan, not full-text search** — the `text` filter scans extracted documents with a regular expression and does not rank; ranked search requires the mounted backend.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open design questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

#### Future: extractor and search-provider registries

Recursive traversal through cited source events, extractor and search-provider registries, and additional model-facing surfaces are deferred; the [tool-session-query README](../tool-session-query/README.md) documents the current consumer surface.

</details>
