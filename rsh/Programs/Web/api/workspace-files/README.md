---
description: "Shared workspace file and source control types with bounded text paging for the Native Web Client and Host."
kind: "package-library"
---

# @redspark/rsh-api-workspace-files

English | [中文](README.zh.md)

## Summary

Use the shared wire types for file previews, directory listings, and source control status and patches. Host code can cut a text page without retaining the rest of the file.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Import the record types from [`./native-types`](src/types.ts). Import the text paging functions from [`./native-helpers`](src/native-helpers.ts).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The [Native Web Session controller](../native-web-session-controller/README.md) authorizes the request and reads through the selected filesystem. The paging helper keeps only the requested window and enough input to determine whether it reached the end.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package publishes data types and paging helpers.

#### KV Cache effect

The helpers do not add any text or metadata to a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The calling Host owns filesystem resolution, authorization, and limits.

<a id="dev-note"></a>
### Dev Note

No invariant companion is published because the package supplies only wire types and paging helpers.

None.
