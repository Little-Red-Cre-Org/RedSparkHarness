---
description: "Storage hub (storage) for compositions and maintainers choosing, mounting, or debugging named storage backends and data-form facilities."
kind: "package-reference"
---

# @redspark/rsh-storage

English | [中文](README.zh.md)

## Summary

Use `dsh-storage` to keep typed application data durable without adding it to session history. Mount it with a supported storage medium and domain configuration, then callers can access records through the public `storageDomain` API. Choose it for workspace records, session sidecars, or other application state that must survive restarts without becoming session events. It is available only to host code and has no model-visible effect; compositions that do not need such data can omit it.

<a id="native-provider"></a>
## Native Provider

The Host-only `./native` entry publishes `storage` with one named `BackendRegistry`. The `./backend` entry exports the registry, backend types and storage errors.

`NativeStorageBackendsReady` identifies the exact registry on which a selected backend Provider has completed registration. That Provider publishes `storageBackendsReady` only after registration succeeds. A domain Provider requires this generic readiness service, so replacing JSON with another native backend does not change its Consumer. A composition with several backend Providers needs one explicit readiness publisher covering their completed registrations; several competing publishers are not an implicit aggregator.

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

Use this package to give a composition durable, non-session storage: mount it together with backend and domain-form packages, and host-side packages read and write validated records through `storageDomain`. The hub itself adds nothing observable — it is the meeting point that makes the family work, and everything below is what a composition gets from it.

### When to use it

Mount the hub whenever any package in the composition persists data that is not a session event log — workspace records, session sidecars. It is required by the domain form and both shipped backends, so the storage rows of a composition are `storage` plus a backend plus `storage-domain`. Skip the whole group when nothing stores such data; the agent loop never needs it.

### A minimal composition

```yaml
installations:
  - id: storage
    plugin: '@redspark/rsh-storage'
    scope: root
  - id: storage-json
    plugin: '@redspark/rsh-storage-json'
    scope: root
    config:
      root: /var/lib/dsh/data
  - id: storage-domain
    plugin: '@redspark/rsh-storage-domain'
    scope: root
    config:
      backend: json
```

With these rows, the `json` backend registers itself and the `domain` data form mounts; a consumer such as `dsh-workspace` then opens its domain over the routed backend and reads and writes records through `storageDomain`. Several backends can stay mounted side by side; which backend serves which domain is the domain form's configuration, never a hub-wide choice.

### What you get

- A mounted backend resolves by name, so a composition with both shipped backends can route each domain to either medium by configuration.

### Failures and recovery

- `backend-not-found` — the domain form routes to a backend that is not mounted; add the backend package. The form waits for every configured backend to register, so row order is not a failure mode.

- `duplicate-backend` means two providers tried to register the same name.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host owns the registry for the lifetime of its storage installation.

### Design concept

- A backend owns its medium. The registry maps each name to its backend.
- **Multiple backends stay side by side.** Which backend serves which consumer is the consumer's configuration (the domain form's route table), never a hub-global either-or.
- A registration disposer removes the name. The Provider closes the backend.
- The domain Provider depends on `storageBackendsReady`, verifies the registry identity, and resolves every configured backend before activation.

### The backend contract

[`src/backend.ts`](src/backend.ts) is the normative contract for backend implementers, checked clause by clause by the shared conformance suite in `tests/contract.ts`. A backend owns exactly one medium and exposes optional data-shape facets; `kv` is the only facet, and opening a unit yields a versioned, globally-singleton schema handle whose single calls are atomic and durable once resolved. Unit and table names must match `UNIT_NAME_RE`; record keys are arbitrary strings that never reach file paths. The unit does not serialize concurrent writes — ordering belongs to the caller — and a stored version differing from the descriptor rejects `version-mismatch` (no migration).

### Source map

| File | Role |
|---|---|
| [`src/native.ts`](src/native.ts) | Native Provider publishes the backend registry |
| [`src/registry.ts`](src/registry.ts) | `BackendRegistry`: name → backend table, registration disposers |
| [`src/backend.ts`](src/backend.ts) | The backend contract: facets, units, `UNIT_NAME_RE` |
| [`src/error.ts`](src/error.ts) | `StorageError` codes shared by the hub and every backend |
| — | No runtime invariant companion is published because all reads resolve directly against the registry and registration owns the sole name table. |
| [`tests/contract.ts`](tests/contract.ts) | The shared conformance suite run against each backend |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the hub's view is not enough: the subsystem reference is the authoritative contract, and the Agent Note records the family design and its deferred work.

- [Storage subsystem](../../../Docs/subsystems/storage.md) — the backend contract, domain semantics, change events, and generated API.
- [Storage package map](../README.md) — the family's packages and their repository position.
- [domain KV storage Agent Note](../../../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md) — the design behind the hub, the domain form, and the session-backend migration.

-----

<a id="model-experience"></a>
## Model Experience

### Backend and form registrations

#### What the model sees

Nothing. `storage` is a host-side registration table: the hub registers no tools, injects no prompts, and writes no session events, so no request field ever carries this package's data.

#### Token effect

Zero direct tokens on every request.

#### KV Cache effect

Independent of live requests: the hub never touches a request prefix, so it cannot invalidate provider cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what the hub cannot do. They are current package constraints, not a task backlog.

- **`kv` is the only data shape** — a backend implements one facet; the `log` facet for session event logs is deferred to the session-backend migration ([Agent Note](../../../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md)).


<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
