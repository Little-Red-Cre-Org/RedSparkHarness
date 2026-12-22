# Agent Note: Stage-3 RSH task adapter, isolated trials, and manual test-store adoption

Status: implemented

English | [中文](2026-12-21-p3-rsh-adapter-isolated-trials-and-manual-adoption.zh.md)

## Problem

Stage-1 read-only policy loading (`@redspark/rsh-rsi-policy`) and Stage-2 post-task evidence export (`@redspark/rsh-task-evidence`, `rsi.task_evidence`) provide sanitized evidence and signed policy generations, yet RSH had no Stage-3 path to turn admitted `TaskEvidence.v1` samples into Stage-1 policy candidates, execute real `dsh` trials inside clean isolated workspaces, grade outcomes against external assertions, or adopt verified improvements into a test store without opening automatic production promotion.

## Decision

Add a dedicated Stage-3 RSH pipeline across `rsi/src/rsi/rsh_adapter.py`, `rsi/src/rsi/rsh_p3.py`, `rsi/src/rsi/export_v1.py`, and `rsi/src/rsi/cli.py` that keeps RSH tasks separate from benchmark catalogs, runs real `native-headless` and `native-sdk` trials under Linux namespace confinement, and limits adoption and rollback to an isolated test export store with explicit per-batch operator approval.

## Module separation and candidate generation

`RshTaskAdapter` in `rsi/src/rsi/rsh_adapter.py` defines standalone `RshTaskSpec`, `RshAdmittedSample`, `RshPolicyCandidate`, and `RshProposalOutcome` structures without calling `rsi.taskset.TaskSetAdapter`. It consumes only external `TaskEvidence.v1` files admitted through `admit_rsh_evidence` after verifying disjoint paths, pinned Git snapshot commits, live grants with `state="granted"` and `scope="export-replay"`, revocation lists, non-sensitive strings, and matching `assertion_ref` hashes.

Candidate generation mutates only `policy.json` (`checklist`, `contextPreferences`, `toolGuidance`) validated by `validate_rsh_policy_doc` (`rsh_session_policy_ok`) and keeps `experience.json` outside the runtime prompt tree. Any missing, revoked, unauthorized, cross-workspace, assertion-mismatched, or empty proposal returns `RshProposalOutcome(ok=False, candidate=None)` instead of falling back to defaults.

## Isolated execution, independent scoring, and manual adoption

`plan_rsh_batch` and `register_rsh_batch` in `rsi/src/rsi/rsh_p3.py` freeze balanced baseline/candidate train and promotion trials using `scorer_version="rsh-hidden-oracle-1"`, `toolchain="rsh-p3"`, and `execution_policy="rsh-isolated-v1"`, preserving per-trial `entry_profile` (`native-headless` or `native-sdk`) in pre-registered ledger manifests.

Each trial clones the pinned Git snapshot into a fresh temporary workspace separated from trust, ledger, and oracle roots, exports an isolated generation, and executes `dsh --profile native-headless` or `dsh --profile native-sdk` inside a Linux user and mount namespace (`begin_user_namespace`, `finish_mount_namespace`, `drop_mount_admin`); if confinement setup fails or `RSI_CONFINE_FAIL=1` is set, execution refuses with `TrialError` and never falls back to an unconfined subprocess.

The manager outside confinement collects the immutable Git patch (`patch.diff`), signs `ExecutionReceipt` (`authorize_rsh_execution`), and invokes `score_rsh_trial` against a clean re-cloned snapshot with the trial patch applied so candidate edits to in-repo tests cannot alter external assertions. Timeouts, crashes, model mismatches, or `None` evaluator returns produce signed `ScoreReceipt` records with `scoreable=False` rather than zeroed or passing scores.

`adopt_rsh_candidate` requires `cas_store` without a `"production"` library (`trials._trusted_executor_id(trust)` remains `None`), holds `export_v1._publish_lock`, checks that baseline/candidate trials stay bound to the batch digest, requires positive train and promotion net gains, verifies single-use manual `AdoptionApproval` (`approver_mode="manual"`, `ledger/consumed_approvals`), and writes a new signed `export_v1` generation plus atomic `refs/stable.json` move. `rollback_policy_export` in `rsi/src/rsi/export_v1.py` and `rollback_rsh_candidate` move `refs/stable.json` to an existing signed ancestor at a strictly higher monotonic `revision`, keeping workspace files untouched and previously pinned historical session transcripts unchanged. `rsi/src/rsi/cli.py` exposes `rsh-adopt` and `rsh-rollback`.

## Alternatives considered

**Reusing `rsi.taskset.TaskSetAdapter` directly.** Rejected because `TaskSetAdapter` binds built-in Python grading tasks (`SCORER_VERSION = "taskset-grade-1"`), fixed catalog IDs, and prompt-only deliverables rather than RSH repository patches and `TaskEvidence.v1` grants. Keeping `RshTaskAdapter` separate prevents benchmark leakage and avoids altering existing Stage-1 taskset regressions.

**Accepting workspace marker files or shared auto-approval tokens.** Rejected because workspace files lie inside candidate write reach and reusable approvals break single-use per-batch operator accountability. Tracking both approval digest and identifier in `ledger/consumed_approvals` under `_publish_lock` rejects replays and concurrent races (`ParentMoved`).

**Copying files or rolling back revisions on `refs/stable.json` rollback.** Rejected because `@redspark/rsh-rsi-policy` enforces strictly monotonic `revision` values and session logs pin their initial `generationId` and `manifestDigest`. Advancing `revision` on `refs/stable.json` to an existing signed ancestor preserves verification and leaves historical sessions isolated.

## Consequences

Only an isolated test store accepts Stage-3 policy adoption and rollback, while production admission remains closed until a later stage opens an audited promotion path. Linux unprivileged user namespaces are required for subprocess confinement when executing real `dsh` trials (`trial_runner_fn=None`). `RshTaskSpec` introduces RSH-specific `entry_profile` metadata on Stage-3 trial manifests instead of widening `rsi.trials.freeze_identity` globally.

## Verification

`rsi/tests/test_rsh_p3.py` (11 unit tests run via `python3 -m unittest` in CI `.github/workflows/rsi-offline-evidence.yml`) verifies `RshTaskAdapter` evidence admission and rejections, Harness² proposer wiring, confinement refusal (`RSI_CONFINE_FAIL=1`), in-repo test tampering resistance, `ReplayReceipt.v1`/timeout/`None`/degraded refusals, single-use and workspace-mark approval rejection, concurrent adoption serialization (`ParentMoved`), test-store CLI `rsh-adopt`/`rsh-rollback`, and closed production paths.

`rsh/Programs/CLI/tests/profiles/native-sdk/rsh-p3-adoption.e2e.ts` verifies real `dsh --profile native-headless` and `dsh --profile native-sdk` processes against a local HTTP OpenAI mock: default-OFF evidence behavior, single-entry `TaskEvidence.v1` export, candidate proposal, confined batch execution, independent scoring, manual adoption, `policy/applied` and HTTP request deltas, process restart persistence, pointer rollback to `g0001`, and pinned `g0002` historical session resume.
