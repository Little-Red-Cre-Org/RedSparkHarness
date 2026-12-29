# Agent Note: Stage-3 RSH task adapter, isolated trials, and manual test-store adoption

Status: implemented

English | [中文](2026-12-21-p3-rsh-adapter-isolated-trials-and-manual-adoption.zh.md)

## Problem

Stage-1 read-only policy loading (`@redspark/rsh-rsi-policy`) and Stage-2 post-task evidence export (`@redspark/rsh-task-evidence`, `rsi.task_evidence`) provide sanitized evidence and signed policy generations, yet RSH had no Stage-3 path to turn admitted `TaskEvidence.v1` samples into Stage-1 policy candidates, execute real `dsh` trials inside clean isolated workspaces, grade outcomes against external assertions, or adopt verified improvements into a test store without opening automatic production promotion.

## Decision

Add a dedicated Stage-3 RSH pipeline across `rsi/src/rsi/rsh_adapter.py`, `rsi/src/rsi/rsh_p3.py`, `rsi/src/rsi/export_v1.py`, and `rsi/src/rsi/cli.py` that keeps RSH tasks separate from benchmark catalogs, runs real `native-headless` and `native-sdk` trials under Linux namespace confinement, and limits adoption and rollback to an isolated test export store with explicit per-batch operator approval.

## Module separation and candidate generation

`RshTaskAdapter` in `rsi/src/rsi/rsh_adapter.py` defines standalone `RshTaskSpec`, `RshAdmittedSample`, `RshPolicyCandidate`, and `RshProposalOutcome` structures without calling `rsi.taskset.TaskSetAdapter`. It consumes only external `TaskEvidence.v1` files admitted through `admit_rsh_evidence` after verifying disjoint paths, pinned Git snapshot commits, live grants with `state="granted"` and `scope="export-replay"`, revocation lists, non-sensitive strings, and matching `assertion_ref` hashes.

Candidate generation validates only `checklist`, `contextPreferences`, and `toolGuidance` in `policy.json`. The Harness² proposal workspace and message carry redacted observations and the parent policy. The Stage-3 manager keeps the parent experience outside the proposal workspace and preserves it when the proposer supplies no replacement. RSH trials receive the frozen task prompt and exported policy. Missing, revoked, mismatched, and empty evidence refuses candidate generation.

## Isolated execution, independent scoring, and manual adoption

`plan_rsh_batch` and `register_rsh_batch` bind each training task to an admitted observation and keep promotion tasks separate by task ID and assertion name and digest. The signed checklist pins the observation, grant, workspace, snapshot, assertion, parent policy, candidate policy and experience digests. Registration and adoption check live admission against these digests.

Each product trial clones the registered snapshot and invokes `dsh --profile native-headless` or `dsh --profile native-sdk` through Bubblewrap. Candidate tools may read and write files in the trial workspace. The isolated network has a relay to the registered loopback HTTP endpoint. The execution manager checks the Node executable and DSH build against the signed checklist, then verifies the Session request header, assistant route, completed turn and applied policy against the trial identity and export. SDK trials also require prompt admission and assistant delivery that match the persisted Session. The receipt preserves reported call usage and marks incomplete totals as unknown. The Chat Completions adapter checks for reported usage in provider stream events before pi-ai normalizes the terminal event, so trial receipts distinguish omitted usage from an explicit zero. A confinement failure or `RSI_CONFINE_FAIL=1` refuses launch.

The execution manager signs the observed run and the captured Git patch. The scorer applies the patch to a fresh copy and observes behavior in a separate read-only workspace with an isolated network. It compares the observation to the pinned assertion outside the child. Callback execution and callback evaluation produce research credentials. Adoption requires isolated product execution and a score from the independent observer.

`adopt_rsh_candidate` checks every sealed execution, authorization row and score against the registered batch, checks the policy diff, and consumes a single-use operator approval. Train must improve and promotion must have no net regression. The signed export verdict identifies the persisted decision digest. Adoption and rollback prepare CAS and approval records under the stable lock and publish the signed export pointer last. The writer makes generation files durable before replacing stable and retains the referenced generation if an interruption follows replacement. Recovery verifies the referenced export before settling a committed publication. Rollback selects a signed ancestor at a higher revision, preserving pinned historical Sessions.

## Alternatives considered

**Reusing `rsi.taskset.TaskSetAdapter` directly.** Rejected because `TaskSetAdapter` binds built-in Python grading tasks (`SCORER_VERSION = "taskset-grade-1"`), fixed catalog IDs, and prompt-only deliverables rather than RSH repository patches and `TaskEvidence.v1` grants. Keeping `RshTaskAdapter` separate prevents benchmark leakage and avoids altering existing Stage-1 taskset regressions.

**Accepting workspace marker files or shared auto-approval tokens.** Rejected because workspace files lie inside candidate write reach and reusable approvals break single-use per-batch operator accountability. Tracking both approval digest and identifier in `ledger/consumed_approvals` under `_publish_lock` rejects replays and concurrent races (`ParentMoved`).

**Copying files or rolling back revisions on `refs/stable.json` rollback.** Rejected because `@redspark/rsh-rsi-policy` enforces strictly monotonic `revision` values and session logs pin their initial `generationId` and `manifestDigest`. Advancing `revision` on `refs/stable.json` to an existing signed ancestor preserves verification and leaves historical sessions isolated.

## Consequences

The `rsh-adopt` and `rsh-rollback` commands operate on independent Linux test stores. Product trials require a built DSH checkout, Node, Bubblewrap, socat and a pinned loopback provider. Production admission stays closed. Stage-3 keeps RSH trial metadata in its own checklist rather than extending the generic trial identity.

## Verification

`rsi/tests/test_rsh_p3.py` verifies evidence and decision binding, research credential refusal, independent scoring, publication recovery, approval consumption, concurrent adoption, CLI entry points, and closed production paths.

`rsh/Programs/CLI/tests/profiles/native-sdk/rsh-p3-adoption.e2e.ts` verifies real `dsh --profile native-headless` and `dsh --profile native-sdk` processes against a local HTTP OpenAI mock: default-OFF evidence behavior, single-entry `TaskEvidence.v1` export, candidate proposal, confined batch execution, independent scoring, manual adoption, `policy/applied` and HTTP request deltas, process restart persistence, pointer rollback to `g0001`, and pinned `g0002` historical session resume.
