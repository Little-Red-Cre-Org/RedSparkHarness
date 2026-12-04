---
description: "Read-only installation inventory for the Native Web Plugins tab."
kind: "package-reference"
---

# @redspark/rsh-client-ui-settings-plugin-inventory

English | [中文](README.zh.md)

## Summary

The **Plugin list** tab shows the current Native Host's installations. Search by plugin name or entry id. Expand a card to see its exact identity and state.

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

In Settings, open **Plugins → Plugin list**. The tab reads the authenticated Host inventory on first selection. Retry runs the same read after a failed request.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The [Native entry](src/native-ui.tsx) registers the localized `settings.plugins.tab` contribution. It subscribes to slot declaration and removal through `clientSlots` and calls `clientNativeSession.pluginInventoryList` when the component mounts. The catalog displays disposed installations as disabled.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Native Web Session controller](../../api/native-web-session-controller/README.md) — provides the authenticated installation inventory.
- [Native application](../native-application/README.md) — owns Settings navigation and the Plugins section.

-----

<a id="model-experience"></a>
## Model Experience

None, as the tab displays Host installation state and does not contribute model context.

#### KV Cache effect

The inventory read has no effect on model request caching.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The tab reads a point-in-time inventory per Settings mount or retry. Preset compositions are outside the Host inventory.

<a id="dev-note"></a>
### Dev Note

No invariant companion is published because the tab renders one Host response.
