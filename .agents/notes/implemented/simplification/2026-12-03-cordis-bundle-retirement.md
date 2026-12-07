# Agent Note: Retire unused Cordis application bundles

Status: implemented

English | [中文](2026-12-03-cordis-bundle-retirement.zh.md)

## Problem

The Cordis ACP, SDK, and terminal bundles retained startup code after the CLI profiles acquired Native implementations. The retired minimal SDK bundle, diagnostics bridge, and local file-reference provider had no application consumers.

## Decision

The CLI launches ACP, SDK, and terminal sessions through the [Native profile composition](../../../../rsh/Programs/CLI/README.md). The `sdk-minimal` launch name is rejected. The [Native file-reference provider](../../../../rsh/Modules/Official/fs/native-file-reference-local/README.md) serves local file completion. The [Native dependency check](../../../../rsh/Scripts/verify/verify-native-dependencies.ts) rejects Cordis imports in every Native entry.

The Web settings domain, Models page, right-sidebar registry, and theme package declare no Cordis dependencies. Schema tests exercise the shared operations directly. The sidebar registry returns its own disposer, and the theme style test starts and stops a Native host.

The Native Host directory picker provides browse and operating system chooser capabilities. The tests exercise the same filesystem operations and Native providers used by the application.

## Alternatives considered

Keeping the compatibility bundles would retain independent startup paths outside the supported CLI profiles.

## Consequences

The [recorded-session tests](../../../../rsh/Docs/testing.md) exercise Native application startup and behavior.
