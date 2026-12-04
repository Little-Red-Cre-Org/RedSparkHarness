# Agent Note: Core owns the Settings definitions

Status: implemented

English | [中文](2026-10-07-settings-definition-ownership.zh.md)

## Problem

Providers, consumers, and configuration clients share namespace, descriptor, and path-edit types. Putting those declarations in one storage Provider would make every consumer depend on that implementation.

## Decision

[`rsh-settings-definition`](../../../../rsh/Core/settings/settings-definition/README.md) owns the Native service declarations and shared Settings types. [`rsh-settings`](../../../../rsh/Modules/Official/settings/settings/README.md) implements namespace resolution. The [file Provider](../../../../rsh/Modules/Official/settings/settings-file/README.md) owns document storage.

## Alternatives considered

**Repeat the definitions in each consumer.** Independent declarations could drift on edit semantics, redaction, or the persisted namespace.

## Consequences

Providers and consumers reuse the same source declarations. Native plugins register owner scopes during Host installation. Web reads descriptors and submits revision-checked path edits. [Native Web and Typert retirement](2026-12-03-native-web-transport-and-typert-retirement.md) records the runtime migration.
