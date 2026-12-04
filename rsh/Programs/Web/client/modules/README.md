---
description: "Browser module table and boot-manifest parser used by Native Client consumers."
kind: "package-reference"
---

# @redspark/rsh-client-modules

English | [中文](README.zh.md)

## Summary

The `./native` export parses a browser boot manifest and provides a module table for materializing registered bundle factories. A caller supplies the boot rows, shared exports, bundle-loading transport, and registration target.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Import `ClientModuleSystem` and `parseBootManifest` from `@redspark/rsh-client-modules/native`. Provide the parsed manifest and its shared module identities when constructing the system. Prefetch loads a factory and its declared dependencies. Import evaluates the factory once and returns its memoized exports.

<a id="understand-the-implementation"></a>
## Understand the implementation

The bootstrap registration target accepts factories queued before installation. Constructing the system drains the queue into the live table. Factories resolve exact module identities, and duplicate registrations and unresolved dependencies fail before a dependent factory can run.

| File | Role |
|---|---|
| [`src/client/manifest.ts`](src/client/manifest.ts) | Boot manifest parsing and exact package specifiers |
| [`src/client/system.ts`](src/client/system.ts) | Registration, bundle loading, and factory materialization |
| [`src/client/native.ts`](src/client/native.ts) | Public browser entry |

Runtime invariant companions apply to installed plugins. This package is a library whose validation runs at manifest parsing and module registration.

<a id="model-experience"></a>
## Model Experience

None, as browser module loading only supplies Client code.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Callers supply the transport** — this package does not start an HTTP server or discover installed browser plugins.

<a id="dev-note"></a>
### Dev Note

None.

No invariant companion is published. Module contributions are installed from the resolved Client profile and removed by their owning installation.
