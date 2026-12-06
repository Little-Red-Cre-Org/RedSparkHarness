# Agent Note: Native documentation entry points

Status: implemented

English | [中文](2026-12-06-native-documentation-entrypoints.zh.md)

## Problem

The product README, contributor guide, and Web references describe different boot and extension paths. Old acceptance reports and migration investigations can send readers to deleted Cordis applications.

## Decision

The [root README](../../../../README.md) leads with Desktop. The [development guide](../../../../rsh/Docs/development.md) owns the build prerequisites and compiler layout. The [Web Client reference](../../../../rsh/Docs/subsystems/web-client.md) leads to Native Connection, slots, and Session presentation. Package READMEs link to those references and cover their own installation and exports. The documentation projection links unpublished files and edit actions to the RSH repository so readers land on the same project as the guides. The [contribution guide](../../../../CONTRIBUTING.md) welcomes external pull requests and routes reports, proposals, and module sharing to the repository’s Issues.

Remove obsolete instructions whose entry points have no active callers. Keep the [Native configuration migration reference](../../../../rsh/Docs/native-config-migration.md) because launcher diagnostics link to it and its recovery paths still apply to existing homes. The [Desktop product decision](../architecture/2026-11-21-desktop-only-retires-browser-web.md) records the application split.

## Alternatives considered

**Keep parallel developer guides for retired entries.** Readers would have to discover which instructions match their checkout. Postmortems and archived Agent Notes preserve incident and decision evidence.

## Consequences

The website, README pairs, and contributor guides point to the same Native entry points. A future application or transport change updates the owning reference and its linked entry points together.
