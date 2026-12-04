---
description: "Session-log ZIP export for Web downloads and Native Host consumers that need a canonical archive stream of a Session tree and its attachments."
kind: "package-reference"
---

# @redspark/rsh-session-log-export

English | [中文](README.zh.md)

## Summary

Run `/export` in Web to download the current Session, its descendants, and referenced attachments as a ZIP. Native Host callers can open a byte stream in the same format.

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

The Web profile installs `@redspark/rsh-session-log-export`. Other Native Hosts can select the same Provider with Session query, persistence, attachment, and active-session services.

### When to choose it

Choose it for a Web download or a Native Host caller that owns its stream destination. The Native API returns a filename and byte stream; the caller owns HTTP, file, or other transport. The archive reads canonical persistence handles, so each mounted persistence backend uses the same format.

### Composition

The Provider registers `sessionLogExport`. Call `createArchive(sessionId, { includeDescendants, signal })` for the filename and ZIP stream when the root Session exists. The Provider registers the authenticated download route when Web Connection is available.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `compressionLevel` | `6` | DEFLATE level from 0 through 9 for each ZIP entry. |

### Command contract

| Input | Result |
|---|---|
| `/export` | Records a human-command lifecycle; the submitting browser downloads `GET /api/session.export?sessionId=<id>&includeDescendants=true` |
| `/export <path>` | An error; browser downloads choose their destination through the browser's ordinary download behavior |

### What to expect

The browser checks that the root log is readable with `HEAD` before downloading. Export flushes the exact live Session owner before reading storage. Logs use the current generation filename (`session.jsonl` for v0, otherwise `session.vN.jsonl`). Images use `media/<attachmentId>.<ext>` and generic files use `files/<digest-prefix>/<digest>/<name>`. Generic files are read and compressed in bounded chunks.

### Failures

Root preparation failures reject a programmatic call and fail Web preflight. After the ZIP stream starts, the browser download manager reports descendant or attachment read failures. Provider disposal cancels and waits for admitted reads and production.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the package wires the export control and points at the code that realizes it; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design split

[`src/native.ts`](src/native.ts) registers the archive service, Web route and command, and owns the export lifecycle. [`src/archive.ts`](src/archive.ts) reads canonical logs and produces a bounded ZIP stream.

### Download flow

Web requests `HEAD /api/session.export` after the command record settles. When preflight succeeds, the browser download manager issues GET and receives the ZIP stream. Concurrent preflights for the same Session share one request.

Connection checks Host, Origin, and browser-session authorization. This package validates query fields and checks that the exact live Session owner is current through the log read.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the Web control to the host endpoint and the surrounding command and session surfaces.

- [dsh-client-connection](../../client/connection/README.md) — the authenticated Fetch-route carrier used by the Host endpoint.
- [Commands subsystem reference](../../../../Docs/subsystems/commands.md) — the human-command registry the `/export` command registers on.
- [dsh-client-ui-commands](../../client/ui-commands/README.md) — the browser command surface that renders and acknowledges `/export`.
- [Session Query package map](../../../../Engine/session-query/README.md) — the retrieval family this package belongs to.
- [Native active-session protocol](../../../../Engine/core/native-session-execution/README.md) — the exact live owner flushed before a Native archive read.

-----

<a id="model-experience"></a>
## Model Experience

### Human `/export` control

#### What the model sees

Nothing. `/export` stays on the human-command plane, and the ZIP download does not enter model history.

#### Token effect

Zero. The command creates no model turn.

#### KV Cache effect

None. The log-only command lifecycle and browser download do not change the derived request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this package is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Stream, not a destination writer** — Native callers choose the transport or path, and the browser chooses its download destination.
- **Preflight reports only pre-stream failures** — a descendant or attachment failure after the browser accepts the GET is reported by the browser download manager.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open design questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked pages.

#### Future: export destinations beyond the browser

The download is deliberately browser-scoped; a Host-path or native folder export would need a new endpoint contract and a decision on where the ZIP lands.

</details>

**Runtime invariant:** No companion is published. Connection and the command registry own both registrations, while each export reads authoritative Session services.
