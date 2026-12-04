---
description: "Session-addressed browser file uploads with streaming intake, progress, cancellation, and staged receipts for later prompts."
kind: "package-reference"
---

# @redspark/rsh-client-file-upload

English | [中文](README.zh.md)

## Summary

This package uploads a `Blob`, exact bytes, or a one-shot `ReadableStream<Uint8Array>` for one Session. It returns a receipt that the Session can use in a later prompt, queue, or steer request. Callers can cancel an active upload and observe progress from the dedicated browser Worker.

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

The shipped Client profile installs `@redspark/rsh-client-file-upload` without configuration. A Native Client plugin can require `clientFileUpload` and call `upload(sessionId, body, name, signal, onProgress)`. A Host refusal rejects with a `NativeFileUploadError` carrying the Host error code. A `?fixture` page requires a page-owned `__RSH_FILE_UPLOAD__` carrier to enable uploads.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`clientFileUpload` posts all bodies to `POST /api/native-session/file-upload`. It wraps exact bytes in a Blob. A dedicated Worker uses XMLHttpRequest for Blob progress and Fetch for incremental stream transfer. Cancelling an upload terminates the Worker or passes the signal to the page-owned Fetch carrier.

The Client selects the page hook once when it installs the service. A page-owned Fetch carrier receives the request body without the dedicated Worker progress callback. The [Native Web Session controller](../../api/native-web-session-controller/README.md) owns receipt admission and consumption.

| File | Role |
|---|---|
| [`src/types.ts`](src/types.ts) | Page-owned Fetch hook |
| [`src/client/carrier.ts`](src/client/carrier.ts) | Dedicated Worker and page-owned Fetch carriers |
| [`src/native.ts`](src/native.ts) | Native Session upload and receipt validation |

</details>

**Runtime invariant:** No companion is published. The package owns one carrier selection per installation and validates each response as it arrives. The Host owns receipt identity and consumption.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Connection](../connection/README.md) — authenticated RPC, exact Host routes, and connection generations.
- [Session Controller](../../api/native-web-session-controller/README.md) — prompt admission that consumes staged receipts.
- [Client group map](../README.md) — browser services and UI feature packages.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package transfers browser request bodies and contributes no model input.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits apply to the transport operation itself.

- **Uploads are not resumable** — a failed or cancelled retry starts from the first byte.
- **Stream bodies are one-shot** — transferring a `ReadableStream` locks the caller's object, so retry requires a newly created stream.
- **Stream progress has no total** — callers receive consumed-byte counts because the stream API carries no byte length.
- **The browser Worker is self-contained** — its source is emitted from a function string. Adding runtime imports requires moving it to a standalone Worker entry bundled by tsdown.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
