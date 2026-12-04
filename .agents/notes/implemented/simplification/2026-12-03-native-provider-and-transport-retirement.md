# Agent Note: Native-only providers and ACP and SDK servers

Status: implemented

English | [中文](2026-12-03-native-provider-and-transport-retirement.zh.md)

## Problem

SQLite storage, all-prompts Session titles, and Perplexity search each maintained a Cordis registration beside their Native provider. The ACP and SDK server packages still published Cordis transports after the application profiles adopted Native servers.

## Decision

The SQLite, all-prompts title, and Perplexity packages publish their Native providers. SQLite retains its storage schema and database ownership, titles retain their durable provider identity and record model inputs before dispatch, and Perplexity retains its launch-environment key fallback and search cancellation.

ACP and SDK profiles use the [Native ACP server](../../../../rsh/Programs/ACP/packages/native-acp/README.md) and the [Native SDK server](../../../../rsh/Programs/SDK/packages/native-server/README.md). The matching Cordis servers leave the workspace.

The Web build and watcher produce the Native browser assets. The standalone Cordis browser frontend, static route plugin, and browser HMR plugin leave the workspace. Build checks keep the module identity list for packages that still publish compatibility factories.

The Native open-in-app provider mounts the catalog, icon, and launch handlers on the Host route table. Its loopback tests cover route admission, request rejection, disconnect, and removal.

Session telemetry builds its service definitions and records directly. The Host build does not run the Typert emitter. Workspace Files publishes Native record and helper exports.

Recorded Session tests use Native scenario adapters. The unused Cordis ACP replay launcher and its overlays leave the workspace. Snapshot metadata, committed Session generations, and shared fixture normalization stay at their recorded paths.

Native Web resource providers register through `clientNativeResources`. The slot hook reads the shared registry, and contributor removal releases its stream registrations.

The browser module package retains its manifest parser and module table. The retired Loader graph host and enrollment plugin no longer have a build entry.

## Alternatives considered

Compatibility entrypoints would require separate registrations and tests for startup paths that the supported CLI profiles cannot select.

## Consequences

[Native ACP lifecycle tests](../../../../rsh/Programs/ACP/packages/native-acp/tests/lifecycle.e2e.ts) cover the automation protocol and resource cleanup. [The Native SDK text-turn replay](../../../../snapshots/native-sdk/text-turn.snapshot.ts) checks Session persistence and notifications that carry parent and child Session identity. Committed Session generations stay at their recorded paths.
