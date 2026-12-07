# Agent Note: The Python runtime ships its declared closure and nothing else

Status: implemented

English | [中文](2026-10-18-python-runtime-declared-closure.zh.md)

## Problem

The single-file Python SDK runtime deploys [`dsh-python-runtime-closure`](../../../../rsh/Programs/SDK/python/sdk-runtime/package.json) with `pnpm deploy --legacy --prod`. That command hoists the CLI package's `optionalDependencies`, so the staged tree carried the whole legacy Cordis assembly and the compatibility bundles regardless of what the deploy root declared. Retiring those declarations alone changed nothing in the artifact: the packages still arrived, still occupied the tree, and still travelled into the executable. A declaration list that does not decide the artifact cannot be the single source of truth for "which plugins the exe ships".

## Decision

The [staging prune](../../../../rsh/Scripts/build/python-runtime-closure-prune.ts) follows dependencies, required peers, and optional installs below the CLI. A CLI addon must be named by a Native profile or reached through a retained package. The verifier requires the SDK profile's packages across all wheel targets and rejects direct declarations without a profile installation, an incoming dependency, or the CLI entry.

The prune drops unreachable packages and compares nested copies with the staging-root packages. It retains copies with different dependency resolutions. A workspace link supplies the package manifest, and materialization copies its files without its workspace `node_modules`.

The [executable builder](../../../../rsh/Scripts/build/build-exe-for-python-sdk.ts) rejects Cordis and Typert packages throughout the materialized tree. [Desktop package selection](../../../../rsh/Programs/Desktop/scripts/prepare-package-set.ts) enforces the same exclusion while keeping Native optional integrations such as Claude Code and Codex Hooks.

## Alternatives considered

**Retire the declarations and let deploy follow them.** Rejected because `--legacy` deployment hoists the CLI package's optional dependencies: the tree keeps the legacy assembly, so the wheel and the executable would still carry it and the measurement would describe the manifest rather than the artifact.

**Delete known legacy packages by name.** Rejected because a name list encodes today's exclusions instead of the closure that keeps the runtime working; the next package added to the preset would silently vanish from the artifact.

## Consequences

The bundled Python carriers run Native SDK profiles, including MCP. Requests for the retired `sdk-minimal` profile receive the migration diagnostic. The installed-wheel smoke covers these paths with the packaged executable.
