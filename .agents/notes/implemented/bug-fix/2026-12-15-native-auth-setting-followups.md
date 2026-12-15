# Agent Note: Native authorization liveness, deferred model refresh, and missing Models fallback

Status: implemented

English | [中文](2026-12-15-native-auth-setting-followups.zh.md)

## Problem

Three Native client and Host gaps remained after the Accounts settings UI was removed. An authorization frame stream could stay half-open without data or close, leaving its consumer waiting forever; the shared authorization transport still needed liveness without assuming that every Host supports heartbeats. Model-catalog invalidation events called the explicit refresh path immediately, so a busy turn or selection handoff threw and discarded the refresh, leaving the model picker stale after sign-in. Requesting the Models settings page without the models package silently opened General with no explanation.

The SIWC registration record described by issue #141 had already moved out of api-key records in PR #231. Re-verifying its isolated migration, restart, conflict, concurrency and idempotency behavior required no new production path.

## Decision

Authorization frame streams are pull-driven. The Host emits `: heartbeat` SSE comments only while a reader is waiting, declares the interval through `X-RSH-Authorization-Heartbeat-Ms`, and clears its timer on frame delivery, settlement, cancellation and disconnect. The Host reads the interval from the validated `authorizationHeartbeatMs` Config field, defaulting to 15,000 ms. The Client reads the response header and arms raw-byte silence detection only when the header is present and its interval is shorter than the validated `authorizationIdleTimeoutMs` Config field, defaulting to 60,000 ms. SSE comments reset that timer only while an active read is pending. Silence rejects the read without calling authorization cancel, so the Host attempt remains available for a later call to reconnect and replay; replay serves only a current attempt, and a settled attempt identity is refused with HTTP 409. Caller abort ends only the read. Hosts without the header keep long waits open without an idle timeout.

Model-catalog invalidations use a separate `requestModelControlsRefresh()` path. Requests coalesce while a turn, navigation lock or Session handoff is active and run once the controller reaches ready after the handoff. Explicit `refreshModelControls()` remains immediate, enters the loading state and reports its own failures. Read generations discard responses superseded by an explicit refresh or Session switch; invalidations arriving during an in-flight read coalesce into one follow-up read; background failures retain the previous catalog; closing the controller drops pending work.

Requesting the Models page when no package registered it opens General and renders a localized inline `role="status"` notice with `aria-live="polite"`. An empty status container mounts before content is inserted; repeating the request clears and repopulates that same container so assistive technology receives a fresh announcement. Dynamically registering the page clears the notice, revoking the active Models page returns to General with the notice and focuses the General navigation row, and opening Settings through its normal button clears the notice.

The #141 verification used isolated temporary credential homes and synthetic registration and grant fixtures. It confirmed migration removes the legacy api-key record, restart retains the same host and client ids, conflicting metadata or authorized grants preserve both sides, and concurrent migration converges on the first durable identity without touching other records.

## Alternatives considered

**Restore the removed Accounts settings UI.** Rejected: issue #146 explicitly does not restore that UI, and the shared authorization client still requires half-open detection for remaining and future consumers.

**Apply the idle timeout to every Host.** Rejected: an older Host sends neither heartbeat comments nor a declaration header, so a client timeout would abort healthy long waits.

**Run the explicit model refresh during turns or queue multiple refreshes.** Rejected: the conversation controller rejects concurrent operations during turns, and repeated refreshes would compete for `loading` state and could overwrite a newer catalog with a late response.

**Continue silently opening General when Models is missing.** Rejected: the panel appears to ignore the user's action, which is the defect recorded by issue #325.

## Consequences

- Heartbeats add only static comment bytes while a reader waits, and declared intervals let clients detect half-open connections without cancelling the underlying authorization attempt.
- Old Hosts remain compatible, but they do not gain half-open detection until they declare heartbeats.
- Background model refreshes avoid interrupting turns and preserve focus in an open picker; failures are silent until the next invalidation or an explicit reload.
- The unavailable-page status is announced once per request and can disappear when a package registers or unregisters, so dynamic composition changes stay visible without stale copy.
