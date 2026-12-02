---
description: "Shared Conversation types, tool records, and English and Chinese dictionaries for Native Web views."
kind: "package-library"
---

# @redspark/rsh-client-ui-conversation

English | [中文](README.zh.md)

## Summary

Use the shared record types to render compatible Conversation and Trajectory views. The typed dictionaries supply the labels for Conversation actions and content.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

<a id="native-target-types"></a>
- [`./native-types`](src/native-types.ts) — Conversation events, records, request inspection, and input-trigger types.
- [`./tool-records`](src/tool-records.ts) — Tool calls, results, and the shared message-image loader types.
- [`./conversation-copy`](src/conversation-copy.ts) — The English and Chinese Conversation dictionaries.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The [Native application](../native-application/README.md) owns the composer and transcript. The [Trajectory package](../ui-trajectory/README.md) uses the shared contracts with its own display logic. A view receives authorized image-loading callbacks from its owner.

-----

<a id="model-experience"></a>
## Model Experience

None, as these exports provide records and UI dictionaries without constructing or sending model requests.

#### KV Cache effect

The dictionaries and record types have no effect on provider-side prompt caching.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The library defines display contracts. The Native application owns draft state, submission, and history loading.

<a id="dev-note"></a>
### Dev Note

No invariant companion is published because the library only defines shared types and UI dictionaries.
