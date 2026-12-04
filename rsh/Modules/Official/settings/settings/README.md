---
description: "The user-settings service for plugin authors and maintainers registering configurable namespaces, reading resolved values, or wiring configuration surfaces."
kind: "package-reference"
---

# @redspark/rsh-settings

English | [中文](README.zh.md)

## Summary

Use this package when users must change a plugin's configuration at runtime without restarting or rereading `cordis.yml`. Each namespace combines schema defaults, deployment configuration, and user overrides; readers receive a deep-frozen resolved snapshot and can observe committed changes. Writes affect only user overrides, are serialized per namespace, and may reject stale revisions instead of overwriting newer changes. Durable runtime edits require configured settings storage; without it, the plugin continues with its composed configuration.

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

Plugins and configuration pages read and edit user configuration through the Native Settings service.

### Mount and register

Mount the [file Provider](../settings-file/README.md#configuration) in the Native profile. Consumers obtain the service through `context.require('settings')`, register the namespace, composition base, and schema resolver through `register()`, and release the returned owner scope on disposal. The [settings subsystem](../../../../Docs/subsystems/settings.md) defines the arguments and types.

### Configuration pages

A registration with explicit `presentation` metadata is discoverable by configuration pages. Pages submit revision-checked path edits that preserve fields outside the form. On conflict the page needs a fresh document read. A field marked `credential-ref` names a value managed by the credentials service.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`src/native.ts`](src/native.ts) owns registrations, accepted sections, the write queue, and watchers. The file Provider applies changes to the latest document under its writer lock. [`src/redact.ts`](src/redact.ts) produces values and paths for secret-aware descriptors. The package omits an `./invariant` installer. File-provider and service lifecycle tests observe storage state and notification order independently.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the service-level contract is not enough. They move from the shared subsystem vocabulary to the shipped provider and the capability architecture.

- [Settings subsystem reference](../../../../Docs/subsystems/settings.md) — namespaces, registration, owner scope, descriptors, change commits, and the Native service API.
- [File-backed settings provider](../settings-file/README.md) — the shipped YAML/JSON provider: configuration, hot reload, comment-preserving writes.
- [Settings package map](../README.md) — the two packages of the user-settings capability and their roles.
- [Capability seams](../../../../Docs/capability-seams.md) — the Service Definition / Service Provider / Consumer split this service follows.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through consumer plugins, which own any model-facing content fed by a settings value; the service only stores and resolves user settings and registers nothing model-facing itself.

#### KV Cache effect

No direct invalidation; a consumer that folds a settings value into the request prefix owns that change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the service is a poor fit or needs special care. They are current package constraints, not a task backlog.

- **One user layer** — each namespace resolves schema defaults, one composition base, and one user section. The resolved value has no per-field provenance.
- **Secret paths** — a schema published to the UI can contain secrets only through object, dict, or array paths. Descriptors omit all schema defaults. Secret values are managed through credentials or direct file editing.
- **Cross-process writes** — the file Provider preserves unrelated namespaces under a writer lock. Revisions belong to each running Host, which reloads writes from other processes.

No invariant companion is published because the settings runtime validates each resolved namespace against its selected sources as part of registration and update.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
