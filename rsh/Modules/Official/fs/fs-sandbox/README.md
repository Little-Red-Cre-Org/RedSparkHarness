---
description: "The sandbox-enforcing ctx.fs backend for deployments and maintainers confining model file mutations to a session workspace."
kind: "package-reference"
---

# @redspark/rsh-fs-sandbox

English | [中文](README.zh.md)

## Summary

The Native filesystem sandbox confines writes and edits according to each call’s effective policy. Read-only denies mutations, workspace-write allows canonical targets inside the workspace or temporary roots, and danger-full-access removes the path restriction. Denied operations return `FS_SANDBOX_DENIED`.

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

Select this provider instead of `fs-local` when model writes and edits must follow the session's sandbox mode, while reads stay unconfined. The fence applies per call: the tool layer resolves the calling session's mode and workspace root into the same policy the bash runner receives, so the filesystem and shell families never confine to different roots.

### Native profile composition

The Host must provide `sandboxPolicy` from `@redspark/rsh-native-sandbox-policy`. Set the same `cwd` and `diffBasisMaxBytes` fields as [the local backend](../fs-local/README.md). During shutdown, the Provider closes admission and waits for accepted checks and operations to settle.

### How the fence behaves

The effective mode comes from the calling session's override or escalation grant, falling back to the deployment default when neither is in force. `read-only` denies every mutation with the structured `FS_SANDBOX_DENIED`. `workspace-write` allows a mutation only when the target canonicalizes under the workspace root, a platform temp area (`/tmp`, `os.tmpdir()`), or an additional directory granted by the Host. `danger-full-access` delegates unfenced.

### Observable success and failures

Reads, listings, and metadata work exactly as with `fs-local`. A denied mutation returns an `FS_SANDBOX_DENIED` error carrying the effective mode; through the tools the model sees `[sandbox: file access denied under <mode> mode]` plus the one-approved-wider retry hint, identical to bash's denials. A session with an approved escalation may retry the same operation at a strictly wider mode for that one call.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the sandbox backend and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

The fence checks policy over a model-controlled path in trusted code. It revalidates containment and resolved target identity before the local backend mutates the caller's target. Kernel-grade isolation of untrusted code stays `ctx.shell`'s job.

### Source map

| File | Role |
|---|---|
| [`src/native.ts`](src/native.ts) | Native Host Provider using the same local backend and required Native policy |
| [`src/policy.ts`](src/policy.ts) | Shared per-call target check used by both provider entries |
| [`src/containment.ts`](src/containment.ts) | Ancestor containment check with lexical fast path and identity-based fallback |

### How a mutation is fenced

Each mutation resolves the per-call policy (`danger-full-access` returns the caller's target untouched; `read-only` throws `FS_SANDBOX_DENIED`). In `workspace-write`, the shared check re-resolves the display path and requires containment under a `writableRoots` root. A different `targetKey` rejects with `FS_STALE_VERSION`; the caller must resolve and authorize the new target before retrying. An unchanged identity returns the original FsTarget for mutation. The check rejects a changed target identity before mutation.

### Threat model

For a target under an additional Host grant, the Provider uses that exact canonical root for descriptor-bound publication. The [local backend](../fs-local/README.md) also binds publication when authorization supplies a `publicationRoot` for an ordinary call. Ordinary calls re-canonicalize the target before dispatch to the local backend and retain the resolve-to-syscall race window. A denial is a structured `FsError`, not stderr inference — an in-process fence knows exactly what it refused.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from this backend to the shared policy home and the confinement decisions behind it.

- [Filesystem subsystem](../../../../Docs/subsystems/filesystem.md) — exhaustive provider contract, policy events, and error taxonomy.
- [dsh-fs](../fs/README.md) — the `fs` contract this backend implements.
- [fs-local](../fs-local/README.md) — the local backend this one extends.
- [native-sandbox-policy](../../sandbox/native-sandbox-policy/README.md) — the Native per-session policy provider.
- [Process sandbox subsystem](../../../../Docs/subsystems/sandbox.md) — modes, per-call policy, and fail-closed errors.
- [Cross-family fs sandbox decision](../../../../../.agents/notes/implemented/feature/2026-07-14-cross-family-fs-sandbox.md) — the shared mode fence and its escalation choreography.

-----

<a id="model-experience"></a>
## Model Experience

### Filesystem policy and refusals

#### What the model sees

File tools expose a denial as `[sandbox: file access denied under <mode> mode]` with the same-turn escalation hint.

#### Token effect

A denial adds a bounded marker and escalation hint to the retained tool result.

#### KV Cache effect

A standing-policy change appends an owner-rendered superseding runtime-context snapshot after retained history; operation results remain append-only.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the sandbox backend is a poor fit or needs special operational care. They are current package constraints, not a general sandbox comparison or a task backlog.

- **A policy fence, not a kernel boundary** — the check is trusted code over a model-controlled path, so the residual resolve-to-syscall TOCTOU on ordinary pathname calls is narrowed (by the in-place re-canonicalization) but not eliminated; adversarial host processes are out of scope. Kernel-grade isolation of untrusted code stays `ctx.shell`'s.
- **Fence-vs-runner parity is derived from one owner** — the writable set comes from `writableRoots`, shared with the Seatbelt profile; a runner profile that defines its writable set elsewhere would drift.
- **Requires `sandboxPolicy`** — Host planning checks for the policy before installing the filesystem Provider.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. This stateless adapter delegates policy and filesystem relations to their owning seams.
