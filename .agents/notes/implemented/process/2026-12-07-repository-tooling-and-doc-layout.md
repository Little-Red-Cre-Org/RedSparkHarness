# Agent Note: Group repository tooling by responsibility

Status: implemented

English | [中文](2026-12-07-repository-tooling-and-doc-layout.zh.md)

## Problem

Build tools, validation commands, fixture utilities, and document generators compete for names in a flat scripts directory. Generated references are hard to distinguish from editable documentation by path.

## Decision

Group scripts by responsibility under [RSH Scripts](../../../../rsh/Scripts), keep shared source under `shared/`, and keep reusable Vitest configurations together under [config/vitest](../../../../config/vitest). The repository-root package scripts remain the invocation interface. The shell entry for the pairing merge driver stays at its Git-configured path.

Publish generated references from [the generated directory](../../../../rsh/Docs/generated). Generators own both the final output path and the relative links that depend on it. [The production source import graph](../../../../rsh/Scripts/verify/verify-source-import-graph.ts) is the maintained package ownership inventory; it does not claim the legacy Loader or HMR coverage described by the [archived compatibility inventory](../../archived/architecture/2026-10-01-cordis-compatibility-inventory.md).

## Alternatives considered

**Keep a flat scripts directory:** This preserves direct internal path references but leaves command owners, shared helpers, and test fixtures interleaved.

## Consequences

Direct callers of internal scripts must use the new locations. CI, hooks, package scripts, and compiler configurations must resolve those locations together. The layout does not change the public runtime or the format of recorded Sessions.
