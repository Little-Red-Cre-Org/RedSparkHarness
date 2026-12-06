# Agent Note: In-process turn controller is required-on-read and packed per platform

Status: implemented

English | [中文](2026-12-05-native-turn-controller-package.zh.md)

## Problem

A new Session can select the in-process Rust turn controller, but an older reader could skip that fact when the event was marked ignorable and then resume the same log with the TypeScript loop. The controller also has to ship inside the existing headless package for every Desktop and CLI target. One Ubuntu pack job cannot honestly publish a single host-linked `.node` as a universal binary, and a Linux x64 addon linked on the pack runner can require a newer glibc than the published manylinux floor.

## Decision

`native-turn/executor` is required-on-read. Headless writes it in the same batch as the first `turn/start` when the current platform payload loads. A Session that already contains a turn and no executor fact stays on the TypeScript loop. A new Session or a recorded Rust fact with no payload for this platform refuses before the prompt is admitted. A refused new Session records no fact. `SESSION_FORMAT_VERSION` stays 3.

The addon path is `native/<platform>-<arch>/turn-control.node` beside the resolved `@redspark/rsh-native-headless` package, for `linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, and `win32-x64`. Resolution checks only that platform. Only the package manifest that contains the running module is used. A nearby or globally resolvable copy is ignored. A source checkout may use `rust-turn-control/target/release/turn-control.node` inside this package when that crate manifest is present. The Apache-2.0 `LICENSE` and upstream `NOTICE` are packed next to those payloads.

Root `pnpm run build` runs `cargo build --locked --release` for the current host unless `RSH_TURN_CONTROL_NODE` names an existing addon. An explicit `RSH_TURN_CONTROL_PLATFORM` or `RSH_TURN_CONTROL_ARCH` passes that Cargo `--target` even when the pair matches this Node process. An ordinary host build omits `--target`. The staged file becomes visible only after a completed rename. A host test install keeps a verified payload when that rename cannot replace a loaded file, and a release build reports the lock without removing the previous file. The manual npm publish workflow builds the five payloads and the Linux legs use the glibc 2.28 portable link. This checkout verified the Linux x64 payload. The macOS, Windows, and Linux arm64 release runners are wired and were not executed here.

A `--patch` that inserts a whole `agent-presets` installation into a stock headless profile that has no physical row is not written back. Retired defaults in that overlay still run as `standard`. A custom overlay default keeps precedence over a stored retired id.

## Alternatives considered

**Optional Linux-x64 package.** It cannot satisfy the other Desktop and CLI targets, and a missing optional dependency fails a Rust Session on those hosts.

**Marking the executor fact ignorable.** An older reader would skip the fact and resume Rust-owned turns with TypeScript settlement.

**Walking parent directories for any `turn-control.node`.** An installed package could load a checkout or wrong-architecture addon instead of its own payload.

**Writing a patch-only preset row into `rsh.profile.json`.** The installation does not exist in the durable file, so startup fails before the overlay can run.

## Consequences

Published headless tarballs carry one addon per supported target plus the upstream license files. A platform file that was not built is absent, and a new Session on that host refuses before the prompt is admitted until the payload exists. Historical logs without the fact keep their original loop. Linux release bytes are the glibc 2.28 artifacts. Local and non-Linux release runs are not evidence for each other's binaries.
