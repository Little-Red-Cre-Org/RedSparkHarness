# Agent Note: Enforce production package ownership

Status: implemented

English | [中文](2026-12-04-enforce-production-package-ownership.zh.md)

## Problem

A package directory and its installation manifest describe different relationships from the imports compiled into Host and Client code. Manifest checks cannot detect a source reference to a concrete Provider through a mixed package, an undeclared workspace import, or an Engine import declared only for development.

## Decision

The [source import check](../../../../rsh/Scripts/verify/verify-source-import-graph.ts) resolves imports in the owning TypeScript project and checks production workspace dependency declarations and ownership. The same package rules apply to manifests and source. Engine consumes Module Definitions. A mixed Module publishes specific Definition subpaths and declares them in `dsh.runtime.definitionExports`. Source imports select those exact exports.

The Workspace registry and Session sandbox policy contracts belong to their Definitions. The Web API owns the [Session ZIP package](../../../../rsh/Programs/Web/api/session-log-export/README.md) because its installation registers an authenticated route and a browser command. Web Host and browser code share designated protocol exports. The Connection package's separate compiler faces keep server implementation under `src/host/` and browser implementation under `src/client/`.

## Alternatives considered

**Enforce directory order alone.** A lower-level caller can legitimately use a Module Definition. Package roles and published subpaths express that distinction.

**Rely on the manifest graph.** TypeScript aliases, type imports, and re-exports introduce edges the manifest alone cannot verify.

## Consequences

Production source ownership is enforced in CI. The broader audit remains available for test and tool sources, including references that require Vite resolution. The [shared-instance graph](../../../../rsh/Docs/generated/module-graph.md) depicts peer dependencies. The [runtime layers proposal](../../proposed/architecture/2026-09-21-rsh-runtime-layers-and-cordis-adaptation.md) retains the original role and layering rationale.
