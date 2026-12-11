---
description: "Native profiles can select an explicit sandbox mode and workspace root for every Session-aware filesystem mutation."
kind: "package-reference"
---

# @redspark/rsh-native-sandbox-policy

English | [中文](README.zh.md)

## Summary

The Native policy Provider resolves the current Session mode and workspace for filesystem writes and confined processes. Its configuration requires an explicit fallback mode and an absolute workspace root. A recorded `sandbox/mode` override takes effect on the next call.

## Table of Contents

- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="configuration"></a>
## Configuration

`mode` and `workspaceRoot` are required. `workspaceRoot` must be absolute and unknown fields reject profile activation. The native service provides `sandboxPolicy`; sandboxing filesystem Providers require it before activation. `explicitSandboxMode(session)` returns the latest logged `sandbox/mode`, or nothing when that Session never recorded one. It does not substitute the deployment mode.

The [one-shot Headless application](../../../../Engine/core/native-headless/README.md#configuration) can bind additional writable roots to its exact live root Session. Agentless calls and delegated Sessions resolve their own policy. The binding fixes the Session sandbox mode until the application releases it.

<a id="model-experience"></a>
## Model Experience

Indirectly, through filesystem tools and their native application that render a policy denial and record its result.

#### KV Cache effect

No request content is added or reordered by this package.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The deployment mode is profile-wide. A Session `sandbox/mode` event replaces it for later reads, and this package does not write that event.
- It confines filesystem bridge decisions only; it is not an operating-system isolation mechanism.

No invariant companion is published because policy resolution has one owning Provider and no independent durable observation.

<a id="dev-note"></a>
### Dev Note

None.
