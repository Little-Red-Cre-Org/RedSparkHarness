---
description: "The tool-result spill policy: how deployments keep oversized plain-text tool results out of the model's context with a preview and a retrievable spill file."
kind: "package-reference"
---

# @redspark/rsh-spill-policy

English | [中文](README.zh.md)

## Summary

Mount this package when oversized plain-text tool results should stay out of model context. Results above `maxInlineBytes` become a bounded head/tail preview with a locator and retrieval guidance, while the full text remains available through the configured spill backend. Spill failures leave the original result visible, and omitting `maxInlineBytes` disables the policy. The same limit bounds durable `run_code` sub-call log copies without changing the value returned to the program.

The browser-safe `./notice` export formats and recognizes persisted spill notices.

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

Mount the policy alongside a spill backend to cap how much of a tool's plain-text result the model sees. The cap applies to final results after the tool has run; results the policy leaves alone still pass through unchanged.

### Minimal configuration

Load the policy with a `maxInlineBytes` budget, in UTF-8 bytes, and a spill backend:

```json
[
  { "id": "spill-store", "plugin": "@redspark/rsh-spill-local", "scope": "root" },
  { "id": "spill-policy", "plugin": "@redspark/rsh-spill-policy", "scope": "root",
    "config": { "maxInlineBytes": 50000 } }
]
```

| Field | Default | Meaning |
|---|---|---|
| `maxInlineBytes` | omitted | Model-facing context cap for a plain-text result, in UTF-8 bytes; omitted disables the policy entirely |
| `toolInlineBytes` | omitted | Optional lower UTF-8 byte caps by tool name. Each cap is an integer from 0 through `maxInlineBytes`. A named tool uses its cap when its full text is saved as an admitted file. Without that file it keeps `maxInlineBytes`. |

A named tool whose formatted text exceeds its own cap saves that complete text with `attachments.saveFile` and records a `file` block beside the head/tail preview in the same tool result. Request assembly projects the block to a readable path, and `read` admits that exact attachment. A missing attachment store or a failed save keeps `maxInlineBytes`: text at or below that cap stays inline, and only text above it uses the spill notice below. That spill path does not use the lower cap. Tools without a named cap keep the spill path. The canonical tool value stays complete. A foreground `bash` or `pwsh` result streams every truncated collector file when the selected text is still that tool render and every truncated stream names a spill. The preview uses the named cap and includes the exit markers. A missing spill or a changed presentation keeps the rendered tail. Nested `run_code` log copies use `maxInlineBytes` and the spill store.

### What the model sees

An oversized plain-text result is replaced by a preview plus a notice inside the same budget, so the whole replacement never exceeds `maxInlineBytes`:

```text
<retained head/tail preview>

(Omitted N bytes. Full formatted result stored at: /…/session-…/…-web_fetch.txt. Use read with offset/limit, or grep this path to search within it.)
```

When the notice alone fills the budget (a tiny cap or a long locator), the preview is empty and only the notice is returned; if even that would exceed the cap, the policy keeps the original inline result — a within-cap replacement is always smaller than the original. The full text stays available in the spill file, and a successful replacement changes only the model-facing copy, never the canonical programmatic result.

### Which results are affected

The model-facing policy bounds final plain-text results. It passes through nested calls and direct `read` results. The file contains the formatted text the tool actually returned.

### Best-effort failure behavior

An absent store or failed save leaves the original result inline.

### The durable log copy

Nested `run_code` log copies use `maxInlineBytes`, not a named lower cap. The program still receives the complete value. Only a log copy above that cap is replaced with the preview and locator. Oversized `read` sub-call results are bounded here too, since a log copy is not model context.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the policy; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The policy is deliberately narrow: it only decides **when** to spill and composes the notice. It registers no service, owns no storage, and owns no preview mechanics — `TextRetainer` from `dsh-output-retention` builds the head/tail preview. Two invariants shape the code: the model-facing replacement never exceeds `maxInlineBytes` (the notice's byte cost is reserved out of the budget first), and a spill failure never changes the tool call's outcome.

### The two arms

A `tools/post-execute` waterfall listener (registered with `prepend`, delegating via `next()`) bounds the model-facing result; a `tools/ptc-dispatch-log` listener bounds the durable log copy of each `run_code` sub-call. Both share one replacement helper so the two projections are byte-identical. The post-execute arm skips `read` to avoid a read → spill → read loop; the dispatch-log arm bounds `read` sub-calls because a log copy is not model context.

<a id="shared-notice-ownership"></a>
### Shared notice ownership

The browser-safe `@redspark/rsh-spill-policy/notice` entry owns both `formatSpillNotice(omitted, ref)`, used by the producer, and `hasSpillNotice(text)`, used by presentation consumers. Formatting and recognition share the notice delimiters; omission validation uses the existing `describeOmitted` formatter rather than a second copy of its prose. Recognition accepts a complete final notice after a preview or by itself and preserves the persisted notice spelling. It reads recorded text without rewriting it.

### Source map

| File | Role |
|---|---|
| [`src/native.ts`](src/native.ts) | Native configuration, result and log projections, and shared preview sizing |
| [`src/notice.ts`](src/notice.ts) | Browser-safe notice formatting and recognition, published as `./notice` |
| — | No runtime invariant companion is published; this package exposes no independent event sequence or mutable data relation beyond contracts enforced at its owning seam. |

### Failure modes

Both projections retain the original text if storage fails or the notice exceeds the budget. The installation rejects a negative or fractional `maxInlineBytes`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough.

- [Spill storage service](../spill/README.md) — the `saveText` contract behind the policy's replacement.
- [dsh-spill-local](../spill-local/README.md) — the local backend that stores the spilled text.
- [dsh-output-retention](../../../../Core/util/output-retention/README.md) — the preview mechanics (`TextRetainer`) the policy composes.
- [Tool output spill decision](../../../../../.agents/notes/implemented/architecture/2026-07-08-tool-output-spill-files.md) — the capability boundary and design rationale.

-----

<a id="model-experience"></a>
## Model Experience

### Oversized plain-text result

#### What the model sees

Results at or below `maxInlineBytes` stay inline, as do nested results, `read` results, blocked decisions, and results containing non-text blocks. A named tool above `toolInlineBytes` is the exception when `attachments.saveFile` succeeds: the model sees a head/tail preview within that lower cap and the admitted file. If that save is missing or fails, text at or below `maxInlineBytes` stays inline. Text above `maxInlineBytes` becomes a bounded head/tail preview followed by `(Omitted <bytes> bytes. Full formatted result stored at: <locator>. <retrievalHint>)`. A spill storage or ownership failure leaves the original result visible. A complete `bash` or `pwsh` collector spill whose selected text is still the tool render streams those files and previews them inside the named cap. Otherwise the rendered tail stays on the path above.

#### Token effect

A spill replacement is at most `maxInlineBytes` UTF-8 bytes. A named-tool preview is at most its own cap, and the projected file reference is separate. Either replacement remains in history until compaction; the full stored text is not resent to the model.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the policy cannot help. They are current package constraints.

- **Text recognition cannot authenticate output** — a tool can print the same notice text; `hasSpillNotice` identifies a text convention, not proof that the policy saved a result.
- **Only final plain-text results are spillable** — mixed-content results, blocked feedback, and `read` pass through; provider truncation or tool-owned retention that happened earlier cannot be recovered here.
- **A notice that cannot fit disables replacement for that call** — a tiny cap or long locator leaves the oversized original inline after the backend has already saved an unreferenced spill.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open directions. It is explicitly non-authoritative.

#### Future: per-tool opt-out

Named lower caps are `toolInlineBytes`. Opting a tool out of spill, or giving one tool its own policy, remains deferred. The built-in `read` skip covers the known loop.

#### Future: earlier spill

The policy only sees final formatted text, so content already capped by a provider or held only as runtime artifacts (for example bash streams or subagent rollouts) stays out of reach; tool-owned early spill through `spillStore` is deferred.

</details>
