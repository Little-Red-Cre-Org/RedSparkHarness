# Agent Note: One-shot Headless task delivery

Status: implemented

English | [中文](2026-12-10-headless-task-delivery.zh.md)

## Problem

An unattended caller needs to grant a task an external artifact directory and determine whether the task delivered its required files. The model answer alone cannot establish filesystem effects, and an interactive approval provider may have no answerer.

## Decision

The [Headless app installation](../../../../rsh/Engine/core/native-headless/README.md#configuration) binds the Host's additional writable directories to the CLI's exact root Session. The filesystem observation and process sandbox paths use the same explicit directory grants. The Host declaration satisfies ordinary registry filesystem authorization inside a grant. The sandboxed filesystem Provider selects the matching grant as the descriptor-bound publication root for both write and edit. Explicit Session execution requirements take precedence, and the existing approval decision still records an unavailable answerer for other operations.

For unattended workspace edits, `allowWorkspaceFileMutations` binds standing approval to the fresh CLI turn and its exact Session. Resolved builtin and registry file operations use the same approval check. It applies only to ordinary `ask` under `workspace-write`, inside the effective workspace, with Git metadata and protected system paths excluded. The approval requires descriptor-bound filesystem publication. The Linux local backend pins the destination and staging directories and uses those descriptors for publication and cleanup, so a replacement symlink cannot redirect the write. External and delegated tools keep their own authority. The approval creates no reusable Session grant, and resumed model context supersedes the recorded permission even under a suppressing persona.

The additional directories are disjoint from the Session workspace, temporary areas and one another. This keeps the directory entries and ancestors outside the task's writable parents. The exact model and program shell registrations must provide confined foreground execution. The app refuses persistent shell registrations and the shell tools refuse managed background starts. Bubblewrap keeps its trusted PID namespace init in the managed subprocess range. A monitor killed by a checker deadline can settle once that range drains because namespace init stays in it through kernel cleanup. The Landlock launcher protects its Linux subreaper with signal scoping and observes an empty child set before returning the command status. The reaper runs in a separate session and initiates cleanup when the status proxy dies. The CLI treats an unconfirmed drain as invocation failure.

The CLI checks required files after the turn settles and reports unsatisfied paths on stderr. The presence check accepts pre-existing regular files. The runtime-context event records the grants when they enter a model request. Headless refuses cold resume and fork of Sessions that recorded these grants. Delegation can use its own standing policy and cannot bind or borrow the CLI grant.

Intermediate review uses the same one-shot CLI completion point. The Host supplies an ordered checkpoint list and an unused workspace report path. The recorded instructions ask the model to save evidence as each checkpoint completes. The final structural check can fail delivery while preserving the answer, and the retained instruction expires on reuse. Resumed turns skip review under the same profile. A profile configured for review treats SIGTERM as interruption. The report represents the model’s account of the work.

Optional terminal reporting combines the Headless app’s observed Session and delivery facts with the CLI launcher’s selected exit status and shutdown evidence. The launcher creates a reporter for the exact admitted invocation and queues its terminal record on stderr after prior diagnostics. Forced exit bounds the flush, and interrupted shutdown may leave Host cleanup unconfirmed. The report carries no model output or raw exception text.

Delivery checks run between settled turns under the same exclusive CLI Session owner. A classified constraint failure can admit one logged repair with the remaining initial step budget. Evidence-enabled reviews share that repair and report attempt results even when valid artifacts accompany an incomplete report. A command checker runs read-only with exact process ownership and a replacement environment. The terminal record contains statuses and timings, while bounded exit-1 stdout is available only in the logged repair notice.

Checkpoint evidence reuses the declarative artifact checks. The one-shot app checks current bytes and selected report entries before configured exact tool names, including program dispatch, and checks all declared evidence at delivery. The Session records bounded observations and digests separately from model history. Delegated children inherit authority without the mapped names. Review preflight and tool admission share the execution workspace identity. Named tool admission controls the configured calls. It gives no assurance about file contents after the check or about when other work occurred.

## Alternatives considered

**Use an unrestricted sandbox or an automatic approver.** Either could authorize effects outside the operator's declared directories.

**Put the checks in the shared turn executor.** SDK, Web, terminal and scheduled callers own their own completion semantics. The one-shot application's return is the point where the CLI can report delivery independently of turn settlement.

## Consequences

A successful model turn can yield a failing CLI delivery status. Grant-enabled execution requires Linux and a functioning bwrap PID namespace or a Landlock ABI 6 subreaper. Ordinary sessions retain their runner selection. Content validation and freshness are outside the presence check.

## Verification

The [keyless CLI replay](../../../../snapshots/native-headless/task-delivery.snapshot.ts) checks observed files, outside and symlink denials, unavailable approvals, process-mode refusals, and the answer and status. The [workspace approval replay](../../../../snapshots/native-headless/workspace-file-approval.snapshot.ts) exercises builtin and registry mutations, non-granted destinations, a narrower workspace write root, and resume with the same patch. The [local filesystem regression](../../../../rsh/Modules/Official/fs/fs-local/tests/filesystem.spec.ts) swaps a publication parent and the staged file, checks observed-version changes, and verifies a guarded replacement cannot recreate a removed parent. Publication stays with the authorized directory inode if its pathname moves after the final check. The existing [Headless composition decision](../architecture/2026-09-22-native-headless-profile-composition.md) remains the owner of profile launch and Session persistence.

The [intermediate review replay](../../../../snapshots/native-headless/intermediate-review.snapshot.ts) checks the recorded instructions, report shape, preflight freshness, impossible report sizes, same-profile resume, and interruption after model admission.

The [checkpoint evidence replay](../../../../snapshots/native-headless/checkpoint-evidence.snapshot.ts) covers JSON and CSV artifacts, exact builtin and registry calls, nested program calls, and rejection after the CSV changes.
