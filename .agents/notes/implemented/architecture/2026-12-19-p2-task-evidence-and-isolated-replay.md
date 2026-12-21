# Agent Note: Stage-2 post-task minimal redacted evidence and isolated replay

Status: implemented

English | [中文](2026-12-19-p2-task-evidence-and-isolated-replay.zh.md)

## Problem

Stage-2 task evidence collection and failure replay require exporting minimal, explicitly authorized observations after Native Headless and SDK tasks settle without leaking prompts, session transcripts, secrets, or home paths, without letting export failures change user task exit codes, and without letting in-repo test tampering or stale cache artifacts influence independent replay scoring or move `stable`.

## Decision

The [task-evidence package](../../../../rsh/Engine/session/task-evidence/README.md) provides the `taskEvidence` Native Host service, installed disabled by default (`enabled: false`) in `native-headless`, `native-headless-query`, and `native-sdk`. Before each root turn starts, `beginTurnExecution` captures a unique `tex_` execution ID together with pre-turn workspace Git `HEAD`, grant, and assertion bindings, and passes that binding to post-turn `exportTaskEvidence` so mid-turn drift (`snapshot-drifted-during-turn`) and single-use run verification borrowing (`missing-run-record` / `unmatched-run-execution` / `duplicate-execution`) are rejected cleanly. `exportTaskEvidence` requires a matching user-controlled grant in `$RSH_HOME/rsi/evidence/grants.json` strictly disjoint from workspace and Git roots and free of symlinks, independently verifies pre/post Git `HEAD`, assertion SHA-256, `TaskRunVerification.v2`, and real execution failures (`hadExecutionFailure`, exit code, and `turn/end`), scans keys and values for sensitive strings, rejects invalid records under `SAFE_AUDIT_REASONS`, and stages samples cleanly until `'export'` audits flush and `fsync` under `store.lock`.

`recordPinnedTaskObservation` verifies the Git objects for observer-selected files from the authorized commit and reads the exact assertion version recorded at turn admission. The trusted observer evaluates these inputs outside the turn workspace. Its run record binds the canonical workspace, grant, snapshot, assertion, and active execution ID. A turn can restore a tracked edit before settlement, so clean Git checks at both ends supplement the pinned observation requirement.

The observer's Git subprocess has explicit per-object output limits. The blob limit admits ordinary tracked files beyond Node's default subprocess buffer, while commits and trees retain that buffer size. Excess output is rejected before the observer runs, and the error omits Git output, file paths, and partial content.

Append-only `audit.jsonl` records `export`, `reject`, `replay`, `delete`, and `revoke` outcomes with closed safe reason codes under `<evidenceRoot>/store.lock` shared across TypeScript and Python, truncating or unlinking uncommitted lines and restoring samples, consumed run markers, or `revocations.json` if `os.fsync`/`fsyncSync` or commit fails while preserving committed concurrent records. `NativeHeadlessApplication.run` and `NativeSdkApplication.prompt` catch both pre-turn binding and post-task export failures so user exit codes and SDK idle settlement never change, and no evidence enters model prompts or `request/context`.

On the Python side, `rsi.task_evidence` enforces matching strict RFC 8259 JSON parsing, key+value redaction scanning, closed safe audit reason codes, and unchained `TaskEvidenceError` diagnostics (`__cause__ = None` and `__context__ = None` so full tracebacks, audit logs, and CLI stderr never leak sensitive tokens or paths). Both `verify_and_replay_evidence` and `replay_behavior_clean` directly enforce all preconditions plus self-contained Linux user/mount/`tmpfs`+`chroot`/network (`CLONE_NEWNET`) confinement (`rsi.isolate`) BEFORE launching replay, never falling back to unconfined subprocesses or the parent process even when invoked standalone without a caller wrapper. `ReplayReceipt.v1` omits tool, cost, model, and patch bindings and remains rejected by `require_score_credential` and `store.promote`.

## Alternatives considered

**Redact raw Session JSONL logs via blocklist or truncation.** Truncating or masking session transcripts leaves structure and partial secrets exposed; strict whitelist construction plus pre-enum string scanning rejects sensitive or unexpected fields intact.

**Score candidates via in-repo tests or Headless delivery checks.** In-repo tests run alongside editable test code and can mask failures by reselecting before observing, while Headless delivery checks execute in the same process and workspace as the candidate.

## Consequences

Headless and SDK profiles export nothing until explicitly configured and granted in `$RSH_HOME`, production promotion remains closed, and real-entry tests verify both default-off isolation and clean-environment replay of synthetic `#415`-class observation-order failures.

## Verification

Unit and coverage tests (`task-evidence.spec.ts`, `native-headless/tests/task-evidence.spec.ts`, `native-server/tests/task-evidence.spec.ts`), CLI template tests, real-entry Headless and SDK mock-HTTP E2E tests (`task-evidence-export.e2e.ts`), and Python offline tests (`rsi/tests/test_task_evidence.py`) cover strict JSON anomalies, secret/marker/home-path rejection, grant revocation, audit retention, symlink/repo boundary enforcement, cache immunity, in-repo test tampering, and namespace-confined replay. In both built profiles, the in-flight observer evaluates the authorized file while the live tracked file would produce the opposite result. Each test restores the tracked file before settlement and also rejects an observation made from that transient live content.
