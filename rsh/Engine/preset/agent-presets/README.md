---
description: "Per-session agent composition from Native standing compositions, for users and maintainers choosing, configuring, or debugging agent presets."
kind: "package-reference"
---

# @redspark/rsh-agent-presets

English | [中文](README.zh.md)

## Summary

Agent Presets selects tools, prompt sections and other installations per Session. Multiple Sessions may lease the same installed composition generation.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Install `@redspark/rsh-agent-presets` in a Native profile and select the fresh-session preset with `config.default`. The CLI reads shipped directories before `$RSH_HOME/.agent-presets`. The first root supplies a duplicate id. A directory can hold `preset.yml` display metadata and an `agent.native.json` installation list.

A user can copy a ready preset into a new writable directory, optionally choosing a display name. A copy retains the folder contents and rejects an occupied id. System folders are read-only. The selected preset locks after the first accepted model request.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details</summary>

The [Native registry](src/native-registry.ts) issues leases for an exact standing generation. Release closes admission before waiting for its Sessions to release their leases. [Folder management](src/native-storage.ts) validates configuration and removes a failed copy. The [selection events](src/selection-events.ts) define the durable Session records.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [CLI profiles](../../../Programs/CLI/README.md#profiles) — scopes and installations.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the selected installations that supply tools, prompt sections, and capabilities.

#### KV Cache effect

A lease pins the composition. Other Sessions choosing a different composition leave that request prefix stable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Folder validation checks stored configuration. The Host reports dependency and installation failures when it loads the composition.
- A Session that has accepted its first model request cannot change presets.

No invariant companion is published because preset folders are validated during discovery and the lease registry owns the selected installation generation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
