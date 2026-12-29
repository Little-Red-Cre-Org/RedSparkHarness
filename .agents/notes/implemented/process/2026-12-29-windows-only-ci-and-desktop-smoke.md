# Agent Note: Windows-only CI and remote Desktop installer smoke

Status: implemented

English | [中文](2026-12-29-windows-only-ci-and-desktop-smoke.zh.md)

## Problem

P0 Desktop qualification could not run on the Linux development host, while the repository still spent CI time on macOS jobs. The release owner requested remote Windows CI/CD and removal of macOS from CI/CD.

## Decision

GitHub Actions no longer contains macOS runners, macOS matrix entries, macOS Python wheels, macOS sandbox legs, or macOS release-publish targets. Python runtime CI covers Linux/Windows x64 on pull requests and Linux ARM64 on master pushes; releases retain Linux x64, Linux ARM64, and Windows x64.

[desktop-windows-smoke.yml](../../../../.github/workflows/desktop-windows-smoke.yml) is a manual and pull-request Windows lane. It builds unsigned installers for a caller-supplied previous ref and candidate ref, installs the previous version, installs the candidate over it, verifies the packaged dsh runtime and native-headless profile, and checks a Session fixture with the existing SHA-256 tree verifier. A `workflow_dispatch` run of [redspark-ci.yml](../../../../.github/workflows/redspark-ci.yml) calls it as a reusable workflow. The lane uploads its evidence even when qualification fails.

The workflow is explicitly unsigned and uses `com.redspark.harness.smoke` as its installer identity. It does not qualify signed auto-update metadata, EV signing, notarization, or macOS artifacts. Those remain separate release-environment checks.

## Alternatives considered

**Use the Linux host for P0:** rejected because the supported Desktop installers require Windows or macOS build hosts.

**Use Wine as the Windows acceptance environment:** rejected because installer replacement, signed update metadata, and native Host behavior need a real Windows runner.

**Make the new lane signed by default:** rejected because the repository currently has no signing secrets; failing loudly in a manual signed lane is safer than silently downgrading to unsigned.

**Remove macOS product code:** rejected because the request removes macOS from CI/CD, not from the source tree or local packaging scripts.

## Consequences

Remote Windows installer smoke can run without a local Windows machine. CI no longer spends runner time on macOS. The smoke proves packaged runtime startup, profile resolution, adjacent-version replacement, and Session-file preservation; it does not prove GUI tool approval, file delivery, signed auto-update, or full Session restore.

## Testing

Changed GitHub and GitLab CI YAML parses with PyYAML, and a repository-wide CI grep finds no macOS/darwin/seatbelt references. The CI workflow contract suite passes 57 tests. `check:ci:static` passes 47 of 48 gates; the remaining Issue-management policy gate fails independently because the local GitHub Project context is unavailable. PowerShell syntax is not locally parsed because `pwsh` is absent; the Windows runner parses it before execution.

Remote run [52509949768](https://github.com/Little-Red-Cre-Org/RedSparkHarness/actions/runs/52509949768) passed all four SPH/SPH packed jobs, both installer builds, and the install-upgrade qualification. The previous and candidate installers are both version 1.0.0 because the repository has no release tags; the run proves adjacent-commit replacement, not two published versions. The Session fixture hash remained unchanged and the packaged native-headless profile resolved.
