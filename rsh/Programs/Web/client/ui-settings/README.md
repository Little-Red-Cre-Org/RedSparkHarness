---
description: "Settings domain base plugin: the settings-namespace scope service, schema service, and the canonical settings slot-type contract for the dsh web client."
kind: "package-reference"
---

# @redspark/rsh-client-ui-settings

English | [中文](README.zh.md)

## Summary

This package lets web-client features expose editable preferences backed by the Host settings document without implementing their own transport or schema handling. Each feature gets namespace-scoped reads and writes, atomic multi-field updates, schema validation, and protection against silently overwriting concurrent changes. It also provides the standard extension points for settings chrome, pages, header actions, plugin tabs, and onboarding while rendering no interface itself. Any preference-owning feature can use it without depending on a presentation package; a separate package provides the settings shell.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

A composition installs this provider once. Feature plugins obtain `clientNativeSettings` from their Native installation context.

### Binding a namespace

Call `clientNativeSettings.bind(spec)` to get a namespace scope and its disposer. Register the disposer with the consumer installation. The scope exposes the effective value, the composition base, the raw user overrides, and the revision. `set` and `unset` submit a single operation. `mutate` submits ordered operations atomically. A staged editor can supply the revision it read at the start of editing as `expectedRevision`. The Host rejects a write if the revision has changed.

### Filling the settings slots

The settings shell in ui-settings-general draws the chrome and navigation. Feature pages contribute `settings.section`, tabs in the Plugins page use `settings.plugins.tab`, and first-run steps use `settings.onboarding`. Features that read multiple namespaces call `clientNativeSettings.describe()` for the shared mirror.

### Observable success and failures

A bound scope reflects the current document revision immediately; a committed write folds its answer back into the mirror with no re-read. A rejected or failed latest write triggers one mirror recovery read; a superseded write leaves recovery to its successor. Without a `decode` in the spec, a section that is not a plain object or fails schema rehydration publishes no value, so a row renders its own absent state instead of a half-decoded one.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package realizes one ownership rule: the browser keeps one shared mirror of the settings document, and every derived surface reads that single source, so any moment in time shows the same document revision.

### The describe mirror

The provider reads the Host settings document through `clientNativeSession.settingsDescribe`. It refreshes the mirror when the Host settings stream reports a change or reconnects. The describe face provides `getSnapshot`, `subscribe`, and `ensure`. Consumers can fold a write result into that mirror through `acceptView`.

### Scope derivation

Binding a namespace reads the shared mirror and starts no request. The scope queues writes behind the namespace revision and submits them through `clientNativeSession.settingsMutate`. A successful write updates the mirror. A failed latest write triggers one recovery read. A queued successor can recover a superseded write.

### Schema service

The `clientNativeSettings.schema` operations rehydrate serialized schema nodes, validate values, and edit paths immutably. A spec can supply its own decoder. The default decoder requires a plain object and a rehydratable schema that accepts the value.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the settings surface family and the durable seam behind it.

- [ui-settings-general](../ui-settings-general/README.md) — the settings shell: trigger chrome, navigation, General section, onboarding projection.
- [ui-settings-plugins](../ui-settings-plugins/README.md) — the Plugins section and its configurable host-plane cards.
- [ui-settings-models](../ui-settings-models/README.md) — the Models page and DeepSeek onboarding over this base.
- [settings](../../../../Modules/Official/settings/README.md) — the durable user-settings seam and its file provider.
- [ui-sidebar](../ui-sidebar/README.md) — the sidebar shell whose bottom seat hosts the settings trigger.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define where the settings transport cannot reach; they are current package constraints.

- **Host-mediated access** — the Host controls which namespaces a connection can read or write.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** The package derives its document and revisions from the Host settings API. Scope and write behavior are covered by the settings provider tests.

No invariant companion is published. Section registrations alter only the settings page registry, which also supplies the rendered section list.
