---
description: "Runtime invariant checks for live compositions: the registry service that runs package-owned checks, for users and maintainers choosing, configuring, or debugging them."
kind: "package-reference"
---

# @redspark/rsh-invariants

English | [中文](README.zh.md)

## Summary

`dsh-invariants` runs package-owned runtime checks — invariants — inside a RedSpark Harness composition: any package can ship a `./invariant` companion that verifies its own durable relationships (authoritative event streams and mutable snapshots) while the composition runs. Checks run automatically, and a failed check reports an `InvariantError` attributed to the package that owns the violated relationship. Choose it for compositions that want self-checking diagnostics with a global switch and package-name filters; the standard agent composition already mounts it with the four core companions, and loading the service alone installs no checks.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Install the Native plugin when a profile selects runtime diagnostics. A package companion exposes `registerInvariant` and uses the supplied Host to subscribe to observations and own cleanup.

## Understand the implementation

The registry reserves one package name, resolves the selection filters, and releases resources when the registration or its Host closes. See the [invariants subsystem](../../../Docs/subsystems/invariants.md).

<a id="model-experience"></a>
## Model Experience

None, as the observer validates requests but never rewrites their context.

#### KV Cache effect

Checks observe assembled requests and durable state without mutating request content, so provider cache reuse is exactly what the underlying composition produces.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the registry is a poor fit or needs operational care. They are current package constraints, not a task backlog.

- **Filters are fixed for the service lifetime** — `enabled`, `package_allowlist`, and `package_blocklist` are compiled once at startup; changing them requires a Cordis plugin reload.
- **Live-only companions miss pre-reload operations** — a companion that only observes live operations cannot reconstruct operations that began before its own reload; session-backed companions rebuild their baseline from durable events.
- **Request reconstruction covers loop-built requests only** — the `dsh-agent-loop` companion reconstructs requests explicitly built by the loop; direct one-shot LLM calls remain outside that contract even when callers freeze them or attach a session id.
- **No checks without a companion** — the registry ships no product checks; a composition that mounts the service alone observes nothing.

No invariant companion is published because the registry runs package-owned checks and holds no independent product state.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
