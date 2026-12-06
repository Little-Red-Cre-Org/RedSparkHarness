# Agent Note: Rust turn controller

Status: implemented

English | [中文](2026-12-05-rust-turn-controller.zh.md)

## Problem

The TypeScript turn loop and a second controller can settle different tool sets, compact without progress, or close a turn while a dispatched tool still has to report. A Session also has to name the controller that will resume it.

## Decision

New Sessions record required-on-read `native-turn/executor` with the first `turn/start`. Generation 1 selects the in-process Rust controller derived from OpenAI Codex `rust-v0.130.0` commit `58573da43ab697e8b79f152c53df4b42230395a8` (Apache-2.0). The host streams the model, runs tools and approvals, and remains the only Session writer. Settlement must match the exact dispatch. Cancellation drains that dispatch before the turn ends. A skipped or non-progressing compact does not grant another context-window retry. `maxSteps` does not compact for a sample that cannot start. Provider retries stay inside model execution. The controller's extra retry count stays 0. A missing addon refuses before the prompt is admitted, so neither the input nor `turn/start` is written. Sessions that already ran without the fact stay on the TypeScript loop.

The controller does not start tools before the sampled message is accepted. Parallel dispatch uses the host's captured registration and approval capability, not the tool name.

## Alternatives considered

**Keep the decision loop in TypeScript.** The shared admit, sample, and settle operations would still need a second copy of the ordering rules.

**Start tools during the model stream.** That matches Codex, and it can write before a failed or retried sample is accepted. This controller waits for the accepted sample.

## Consequences

Cold restore recognizes `native-turn/executor` as a current v3 event. The Linux x64 addon is built in-tree. It is not packed into a universal npm tarball. Creation-scoped skill injection does not add `@redspark/rsh-skill-filesystem` when the profile has no visible `skills` provider.
