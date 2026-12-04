---
description: "Native Client React mount and scoped slot rendering."
kind: "package-reference"
---

# @redspark/rsh-client-ui-renderer

English | [中文](README.zh.md)

## Summary

The Native Client renderer mounts the selected application into a React root and provides the slot runtime for Client plugins.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Select the package in the Native Client profile. The `./native` entry provides `clientSlots` and `clientRenderer`. UI plugins register the root and child slots with `clientSlots`. The application supplies its render function through `clientApplication`, and the Client boot code passes it and the mount container to the renderer.

The application supplies React, React DOM, and `@redspark/rsh-client-ui-slots` as shared dependencies. Client tests can import `createSlotRenderer` and `bindSnapshotSelector` from the Native entry.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

Mount returns an idempotent unmount function. If the first render throws, the renderer releases the React root before it propagates the failure so another composition can use the container.

Slot contributions receive the scoped data and actions declared by the slot owner. The renderer exposes observable sources as selector hooks. When a contribution injects into a slot that may appear later, register the returned disposer as a Native effect so shutdown cancels the pending injection as soon as the contributor's owner aborts.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Slot definitions and scope types](../ui-slots/README.md)
- [Native Web Client architecture](../../../../Docs/subsystems/web-client.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as the package mounts Client views and registers no model inputs.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Views require a registered Client slot.** Installed Client contributions supply Host requests and model output.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

No invariant companion is published. The slot runtime owns admission and the attached React root, and its renderer tests observe slot and root teardown.
