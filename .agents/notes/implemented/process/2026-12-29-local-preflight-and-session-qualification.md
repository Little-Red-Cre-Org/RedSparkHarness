# Agent Note: Local preflight and installed Session qualification

Status: implemented

English | [中文](2026-12-29-local-preflight-and-session-qualification.zh.md)

## Problem

Contributors can lose time to package-manager PATH differences, and Desktop update trials need a reproducible way to prove that Session predecessors survived an upgrade or migration. Local quick checks and real installed-artifact qualification answer different questions; conflating them produces false confidence.

## Decision

Root scripts invoke nested repository scripts through `pnpm run`. `pnpm run doctor` reads the root manifest, locates each executable on PATH, probes that exact path, and reports Node, pnpm, Rust, and platform-tool mismatches. Windows command shims are invoked through `cmd.exe` with quoted paths; macOS checks `xcrun` and `codesign` rather than a standalone `notarytool`.

`pnpm run check:scope` consumes the existing change-scope report and recommends focused local commands for documentation, source, scripts, Desktop, benchmarks, and workflows. Its output states that required CI still applies. The contributor guides own the product, package, CLI, profile, and environment-variable naming convention.

The Desktop `verify:session-tree` command hashes every file under a Session root, rejects changed or missing predecessors, and permits only a caller-named current successor beside them. It does not claim application rollback, downgrade support, or that an older runtime can read a newer generation. The [Session format authority](../../../../rsh/Docs/session-format-status.md) and [released migration decision](../architecture/2026-08-31-released-session-format-migrations.md) retain those boundaries.

Qualification evidence separates executable local checks from external release conditions. Linux Chromium and synthetic Session benchmarks do not prove Windows or macOS installer behavior. Mock RSI adoption does not prove a real-model strategy gain.

## Alternatives considered

**Keep mixed `npm run` and `pnpm run` lifecycle entrypoints:** rejected because npm_execpath and PATH resolution differ, which reproduces the toolchain failures the doctor is meant to expose.

**Probe the Node process running doctor instead of the Node executable on PATH:** rejected because the build uses the PATH-selected executable, so the two versions can differ.

**Reintroduce full Desktop staging or automatic profile rollback:** rejected because installed updates and plugin mutations follow the existing in-place recovery decision. The verifier supplies data-integrity evidence without changing that lifecycle.

**Treat a published Session successor as proof of downgrade compatibility:** rejected because released generations are immutable evidence and predecessors do not imply fallback support.

**Hardcode the local check list in documentation:** rejected because path-to-check mapping changes with repository ownership. The wrapper reads change-scope and keeps the documentation as the entry point.

## Consequences

Contributors get earlier, actionable toolchain failures and a focused starting point for local checks. Desktop trials can prove predecessor bytes and the named successor without overstating rollback or downgrade behavior.

Real Windows/macOS installation, signed update-channel qualification, external-team licensing, and real-model RSI trials remain external prerequisites. The current evidence records those blockers instead of substituting mock or cross-platform results.

## Testing

Focused coverage includes 19 doctor cases, 4 scope-recommendation cases, and 4 Session-integrity cases. Host typecheck, the 17 quick documentation gates, the 31 full documentation gates, and both mock RSI P3 adoption lifecycle tests pass. The Session-open baseline contains 50 fresh-process samples per endpoint; the browser baseline remains a three-sample diagnostic.
