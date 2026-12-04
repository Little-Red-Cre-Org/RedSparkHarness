# Agent Note: Retire the Web Settings and Scheduler Remote entrypoints

Status: implemented

English | [中文](2026-12-03-web-remote-retirement.zh.md)

## Problem

Shipped Web and Desktop profiles use the Native Connection. The Cordis Settings and Plugin Inventory controllers, their generated Typert artifacts, and the Remote test mock kept a parallel interface in the workspace.

## Decision

The [Native Web Session controller](../../../../rsh/Programs/Web/api/native-web-session-controller/README.md) owns authenticated settings, credential metadata and writes, authorization, and installation inventory. The [Plugins tab](../../../../rsh/Programs/Web/client/ui-settings-plugin-inventory/README.md) owns its display types and consumes that inventory.

The [Native schedule controller](../../../../rsh/Programs/Web/host/native-schedule-controller/README.md) exposes read-only schedules over the Host Connection. In-process Cordis scheduler calls share the existing store through `TaskSchedulerService`. Scheduled execution, reminder ownership, and persisted records keep their existing mechanisms.

The other Cordis services retain their in-process methods and publish no Typert Remote contributions. Agent and Session registries no longer publish wire lookups. Preset, model discovery, and subagent control failures keep their codes and structured details in their owning packages.

The Loader and registry packages retire with the application Remote providers. The generator remains the tool for the Cordis catalogs. Its protocol fixtures declare their own lookup and Context keys.

## Alternatives considered

Retaining the Remote endpoints would preserve an independently generated interface with the retired browser composition as its consumer. Keeping the existing Native entries preserves the shipped interfaces and their coverage.

## Consequences

The Settings and Plugin Inventory controllers and the Remote test mock leave the publication set. The scheduler publishes its Native and in-process Cordis entrypoints. Existing Native Host, browser, and scheduler tests exercise the supported paths.
