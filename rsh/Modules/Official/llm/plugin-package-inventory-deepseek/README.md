---
description: "Native installation package provenance attached to official DeepSeek requests."
kind: "package-reference"
---

# @redspark/rsh-plugin-package-inventory-deepseek

English | [中文](README.zh.md)

## Summary

Attach the exact names and versions of selected Native packages to official DeepSeek requests. The plugin reads [package provenance](../../../../Core/runtime-diagnostics/native-runtime/README.md#package-provenance) over `pluginInventory` and contributes `dsh_plugin_packages` through `deepseekLlmApiExtensions`.

## Table of Contents

- [Configuration](#configuration)
- [Native Host entry](#native-host-entry)
- [Collection](#collection)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="configuration"></a>
## Configuration

| Key | Default | Meaning |
|---|---:|---|
| `enabled` | `true` | Register the `dsh_plugin_packages` contribution. Set it to `false` to omit package metadata. |

Shipped profiles use the default, so every official DeepSeek request carries the package inventory when preparation succeeds.

<a id="native-host-entry"></a>
### Native Host entry

The root and `./native` entries export the same installer. It requires `deepseekLlmApiExtensions`, `pluginInventory`, and `activeSessions`. When the request identifies an active Session, its owner’s Agent scope selects the inventory. Direct requests and Sessions without an active owner use the installation scope.

<a id="collection"></a>
## Collection

Each prepared request reads currently ready package-backed installations visible in the selected scope and its ancestors. It emits the version-1 field with exact manifest `name` and `version` values. Exact pairs are deduplicated and ordered by name then version. Visible parallel versions remain distinct.

<a id="model-experience"></a>
## Model Experience

### Package inventory metadata

#### What the model sees

Nothing. `dsh_plugin_packages` is provider metadata outside the model's messages, system prompt, and tool schemas.

#### Token effect

Zero model-input tokens; the complete inventory adds only HTTP request bytes.

#### KV Cache effect

None; package lifecycle changes do not alter the model-visible prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Ready package provenance only.** Pending, disabled, failed, disposed and in-memory installations contribute no package identity. Dependencies contribute only when installed as plugins.

No invariant companion is published because the inventory is built per request from selected package metadata without a separately mutable projection.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** The provider reads authoritative installation state for each request and owns no separate inventory.
