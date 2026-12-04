---
description: "Registers scoped persona prefix and suffix prompt sections for an Agent preset."
kind: "package-reference"
---

# @redspark/rsh-native-persona

English | [中文](README.zh.md)

## Summary

`dsh-native-persona` registers persona prefix and suffix sections in an Agent preset’s prompt registry.

## Table of Contents

- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="configuration"></a>
## Configuration

The row accepts the shared persona configuration: a required `prefix`, an optional `suffix`, and the optional `complete` and `includeRuntimeContext` flags. It must be installed in a preset scope that can read `promptSections`. The Native web and TUI templates install it on the `standard` and `minimal` scopes.

The prefix and suffix shadow the deployment defaults in that scope. Unloading restores the parent values and releases the preset’s runtime-context suppression.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the native application that renders the persona sections and records the assembled prompt.

#### KV Cache effect

The consuming application owns request-prefix changes from the contributed sections.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- `complete` replaces every other visible prompt section. `native-headless` uses that text as the whole system prompt.
- `includeRuntimeContext: false` suppresses the system-prompt runtime-context snapshot for that scope and its descendant Agents.

No invariant companion is published. Prompt ownership remains with the consuming application.

<a id="dev-note"></a>
### Dev Note

`promptSections` supplies the section names and order. The preset installation owns each registration and releases it on unload.
