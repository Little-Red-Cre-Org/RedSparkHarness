---
description: "Test helpers for browser renderer subscriptions, translation, and DOM snapshots."
kind: "package-library"
---

# @redspark/rsh-client-test-runtime

English | [中文](README.zh.md)

## Summary

Use the helpers to connect a DOM test to the production slot renderer and snapshot selector. Tests can supply locale dictionaries and pin browser languages.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Import `createSlotRenderer`, `bindSnapshotSelector`, `makeTranslate`, or `registerDomSnapshotSerializer` from [the shared entry](src/index.ts).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The renderer helpers come from the [Native renderer entry](../../../Programs/Web/client/ui-renderer/src/native.ts). The [DOM serializer](src/snapshot.ts) removes generated CSS module hashes from snapshot classes.

-----

<a id="model-experience"></a>
## Model Experience

None, as the helpers run only in tests.

#### KV Cache effect

Test-only helpers do not affect model request caching.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- For full Client and Host behavior, use a [Native Web scenario](../../../Programs/Web/application/tests/native-scaffold.ts).

<a id="dev-note"></a>
### Dev Note

No invariant companion is published because the package runs only in tests.

None.
