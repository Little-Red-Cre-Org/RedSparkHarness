---
description: "The file-backed settings provider for users and maintainers choosing, configuring, or debugging the YAML/JSON settings document and its hot reload."
kind: "package-reference"
---

# @redspark/rsh-settings-file

English | [中文](README.zh.md)

## Summary

`dsh-settings-file` keeps every namespace's user settings in one YAML or JSON document, by default `settings.yaml` under the harness home: users can edit the document directly — changes take effect live — or write through the service, which merges concurrent edits safely. YAML writes preserve comments, anchors, and formatting on every untouched node, and a section owned by a plugin that is not loaded is never dropped. Boot fails loud on an invalid document; a live reload that fails keeps the last good sections and warns rather than taking the process down.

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

Mount this provider when a composition wants one user-editable settings document. The common path is explicit: mount the provider, register namespaces through `settings`, and let users edit the document or a configuration UI write through the service.

### When to choose it

Choose it as the default user-settings store: one human-readable document that users can open in any editor, with changes taking effect without a restart. Choose it when comments and formatting in that document matter, because writes preserve them. A non-file store, such as a remote settings backend, is not shipped here; that would need another provider.

<a id="configuration"></a>
### Minimal configuration

```json
{
  "id": "settings",
  "plugin": "@redspark/rsh-settings-file",
  "scope": "root",
  "config": { "path": "/absolute/path/to/settings.yaml" }
}
```

| Field | Default | Meaning |
|---|---|---|
| `path` | `<harness home>/settings.yaml` | Settings document path; the extension picks the format (`.yaml`, `.yml`, or `.json`) |
| `rshHome` | `$RSH_HOME` or `~/.dsh` | Harness home used when `path` is omitted |
| `watch` | `true` | Watch the document and hot-publish external edits |
| `debounceMs` | `100` | Watcher write-settle window, in milliseconds |

The [file settings configuration](src/native.ts) defines the fields and defaults.

The native Host entry provides the same file location, YAML/JSON formats, atomic read-modify-write and external-edit watcher through `@redspark/rsh-settings/native`. It preserves unknown namespace sections and refuses an invalid file instead of overwriting it; native Consumers own their namespace validation. `@redspark/rsh-settings-file/native` also exports `resolveNativeSettingsConfig` and `parseNativeSettingsDocument` for readers that need the provider's path and parse rules without starting a Host. Each changed registered user section emits `settings/document-updated` with its incremented revision, even when its resolved value remains equal. A comment-only YAML file loads as an empty settings document.

### Editing the document

The document is a YAML or JSON mapping of namespace to user section. Users can edit it directly: any change takes effect automatically, and deleting the file resets every namespace to defaults and `base`. A document that exists but is invalid fails plugin load at boot — the provider never silently ignores or overwrites it. Once live, an unreadable or unparsable edit warns and keeps the last good sections, so a hand-edit mistake cannot take the process down.

### Writing through the service

Writes through `settings` never lose concurrent changes: an external edit still in flight, a change the watcher missed, or another process's write is merged into the document before the write lands. YAML edits are leaf-level diffs: only changed values are set and only removed keys deleted, so comments, anchors, and formatting survive on every untouched node and on the key of every changed pair; a changed array or other non-map value replaces wholesale. JSON documents re-serialize without comments. If the on-disk document turned invalid, the write fails loud instead of overwriting the user's manual edit.

The lock has a 2-second acquisition deadline with exponential backoff; a contender that times out leaves the existing lock in place, because lock age cannot distinguish a crashed owner from a paused live writer — orphan lock recovery is an operator action. The document is created `0600` under an owner-only `0700` directory and replaced atomically through a random-suffix temp sibling that never follows a planted symlink.

### Failures and recovery

- An unsupported extension fails at load — the format comes from the extension (`.yaml`, `.yml`, `.json`).
- A missing document is an empty store; deleting the file returns to that state.
- An invalid on-disk document at runtime blocks nothing but keeps the last good sections; a write refuses to overwrite it.
- On startup the Provider creates an absent document as an empty owner-only file.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the provider and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **One explicit defaulting step.** `resolveSpec(config)` resolves the filename, format, watch flag, and debounce window in one step, so programmatic construction that bypasses Schemastery normalization gets the same defaults.
- **Boot fails loud, reload keeps last good.** An existing-but-invalid document fails plugin load; once live, an unreadable or unparsable edit warns and keeps the last good sections.
- **Every write is a read-modify-write.** A persist first reconciles from disk and publishes any difference into the seam, then renders against that fresh text, so a write can never resurrect a stale document or drop an unobserved sibling section.
- **Writes hold a cross-process writer lock.** The read-render-rename cycle runs under a `wx`-created `<file>.lock` sibling with exponential backoff and a 2-second acquisition deadline; readers never take the lock because the rename commit is atomic.
- **YAML edits are leaf-level diffs.** Only changed values are set and only removed keys deleted, preserving comments, anchors, and formatting on untouched nodes.
- **Reloads and writes share one operation chain.** Watcher refreshes and persists from every namespace queue run one at a time in queue order; each render sees the text the previous operation committed.
- **Self-write suppression.** A watcher read of the just-committed section leaves its revision unchanged and sends no duplicate notification.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Public Native entry and document parser exports |
| [`src/native.ts`](src/native.ts) | Native Provider: file storage, lock, watcher and Host lifecycle |
| [`src/yaml-patch.ts`](src/yaml-patch.ts) | Shared comment-preserving YAML leaf edits |
| — | No runtime invariant companion is published; this provider's contracts are file round-trip, watcher timing, and atomic-write behavior — IO effects proven by package tests; the in-process commit relation is owned by `@redspark/rsh-settings`. |

### Document lifecycle

The Provider loads the document before publishing the settings service. It reads once more when the watcher is ready to pick up edits made during startup. Shutdown closes the watcher and drains accepted reads, writes, and callbacks.

### Render paths

While holding the file lock, the Provider applies leaf edits to the current YAML document or serializes the current JSON document with two-space indentation. It canonicalizes the target path before starting the watcher.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the provider-level contract is not enough. They move from the seam contract to the atomic-write primitive and the exhaustive configuration surface.

- [User-settings service](../settings/README.md) — namespace registration, layered resolution, writes, and the events this provider feeds.
- [Settings subsystem reference](../../../../Docs/subsystems/settings.md) — namespaces, resolution order, descriptors, and change commits.
- [Settings package map](../README.md) — the two packages of the user-settings capability.
- [Atomic write](../../../../Core/util/atomic-write/README.md) — the writer lock and atomic replacement every write uses.
- [Home paths](../../../../Core/util/home-paths/README.md) — `$RSH_HOME` resolution and canonical watch paths.
- [File settings configuration](src/native.ts) lists fields and defaults.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the consumers of `settings`, which own any model-facing behavior fed by a stored value; the file provider only stores and publishes namespace sections and registers nothing model-facing itself.

#### KV Cache effect

No direct invalidation; the consuming plugin owns any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the provider is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Revision checks.** Within one Host, writes against stale observed namespace revisions are refused. The file lock serializes writes across processes and preserves untouched sections.
- **A missed watcher event stays unseen until the next signal** — reads never re-stat the file, so a change the watcher fails to report is only folded in by the next event, the next write, or a restart.
- **Comment preservation is YAML-only and map-shaped** — JSON documents re-serialize without comments, and comments inside a changed array, or attached inline to a changed scalar value, go with the value they described.
- **No value indirection** — sections hold literal values; `${env:VAR}`-style references for secrets are a deferred seam-level feature.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: deferred directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above and the package code. Deferred directions: `${env:VAR}`-style value indirection is a seam-level feature — it belongs with the settings service contract when it lands, not with this provider. Orphan lock recovery remains an operator action by design, because lock age cannot distinguish a crashed owner from a paused live writer.

</details>
