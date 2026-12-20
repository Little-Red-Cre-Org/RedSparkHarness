# Agent Note: Stage-2 post-task minimal redacted evidence and isolated replay

Status: implemented

English | [中文](2026-12-19-p2-task-evidence-and-isolated-replay.zh.md)

## Problem

Stage-2 task evidence collection and failure replay require exporting minimal, explicitly authorized observations after Native Headless and SDK tasks settle without leaking prompts, session transcripts, secrets, or home paths, without letting export failures change user task exit codes, and without letting in-repo test tampering or stale cache artifacts influence independent replay scoring or move `stable`.

## Decision

The [task-evidence package](../../../../rsh/Engine/session/task-evidence/README.md) provides the `taskEvidence` Native Host service, installed disabled by default (`enabled: false`) in `native-headless`, `native-headless-query`, and `native-sdk`. Export activates only after turn settlement and requires a matching workspace grant in user-controlled `$RSH_HOME/rsi/evidence/grants.json`, strictly disjoint from the workspace and Git repository root and free of symlinks. `exportTaskEvidence` carries zero outcome-forgery fields in `grants.json`; instead it independently verifies actual workspace Git `HEAD`, the trusted assertion SHA-256 in `assertions/`, the trusted `TaskRunVerification.v1` record in `runs/`, and settled turn/tool execution outcomes (`hadExecutionFailure`), refusing ordinary clean turns that claim `reproduced`, snapshot drift (authorized on `A`, run on `B`), or missing evidence. `TaskEvidence.v1` mints random `tev_` identifiers, scans both object keys and values for sensitive strings, rejects invalid records with closed safe audit reason codes (`SAFE_AUDIT_REASONS`) without persisting rejected identifiers or payloads, and stages samples outside visibility until the `'export'` line in `audit.jsonl` is flushed and synced.

Append-only `audit.jsonl` records `export`, `reject`, `replay`, `delete`, and `revoke` outcomes with closed safe reason codes, retaining audit history when samples are deleted or grants are revoked while rolling back partial visibility or mutations if audit I/O fails. Post-task export calls in `NativeHeadlessApplication.run` and `NativeSdkApplication.prompt` observe `tool/result` errors alongside turn-end outcomes and catch export failures so user task exit status and SDK idle settlement never change, and no evidence enters model prompts or `request/context`.

On the Python side, `rsi.task_evidence` enforces matching strict RFC 8259 JSON parsing, key+value redaction scanning, closed safe audit reason codes, and sanitized error messages. Both `verify_and_replay_evidence` and `replay_behavior_clean` require mandatory preconditions (trusted paths disjoint from the workspace/checkout, canonical workspace Git `HEAD`, pinned snapshot/scope/assertion, active non-revoked grant in `grants.json`, and valid `ReplayReceipt.v1`) plus mandatory Linux user/mount namespace confinement (`rsi.isolate`) BEFORE launching replay, never falling back to unconfined subprocesses or the parent process. `ReplayReceipt.v1` omits tool, cost, model, and patch bindings and remains rejected by `require_score_credential` and `store.promote`.

## Alternatives considered

**Redact raw Session JSONL logs via blocklist or truncation.** Truncating or masking session transcripts leaves structure and partial secrets exposed; strict whitelist construction plus pre-enum string scanning rejects sensitive or unexpected fields intact.

**Score candidates via in-repo tests or Headless delivery checks.** In-repo tests run alongside editable test code and can mask failures by reselecting before observing, while Headless delivery checks execute in the same process and workspace as the candidate.

## Consequences

Headless and SDK profiles export nothing until explicitly configured and granted in `$RSH_HOME`, production promotion remains closed, and real-entry tests verify both default-off isolation and clean-environment replay of synthetic `#415`-class observation-order failures.

## Verification

Unit and coverage tests (`task-evidence.spec.ts`, `native-headless/tests/task-evidence.spec.ts`, `native-server/tests/task-evidence.spec.ts`), CLI template tests, real-entry Headless and SDK mock-HTTP E2E tests (`task-evidence-export.e2e.ts`), and Python offline tests (`rsi/tests/test_task_evidence.py`) cover strict JSON anomalies, secret/marker/home-path rejection, grant revocation, audit retention, symlink/repo boundary enforcement, cache immunity, in-repo test tampering, and namespace-confined replay.
