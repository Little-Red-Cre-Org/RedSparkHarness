---
description: "Native sign-in flows, credential commits, and reconnectable authorization attempts."
kind: "package-reference"
---

# @redspark/rsh-authorization

English | [中文](README.zh.md)

## Summary

The Native authorization Provider runs sign-in flows for credentials that need human participation. It sends notices and prompts, accepts prompt answers, and permits one active attempt per credential key. A successful attempt must commit a fresh credential through the selected credential Provider. The Web interface can reconnect to an active attempt and replay its conversation.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Select `@redspark/rsh-authorization` in a Native Host with a `credentials` Provider. A plugin that implements a sign-in protocol requires the `authorization` service, registers one flow per credential key, and owns the returned async disposer through `context.effect()`. Each flow declares a label, its supported sign-in methods, and a runner. The runner receives its selected method and an abort signal. Pass that signal to the credential write so cancellation also covers a pending commit.

A calling surface uses `begin({ key, method })` and reads `attempt.frames()`. The first configured method is used when the caller omits it. Prompt frames carry a prompt id for `answer()` or `decline()`. `current(key)` lets a reconnecting surface find the active attempt. `cancel()` withdraws it and waits for its work to end. Aborting a frame reader only ends that reader.

An unregistered key, unknown method, or duplicate active attempt fails at admission. Declining a prompt or cancelling yields `cancelled`. A runner that finishes without committing a fresh record fails with `NOT_COMMITTED`. The terminal outcome is available from `attempt.outcome`, and frames include one settlement for display.

<a id="understand-the-implementation"></a>
## Understand the implementation

A flow writes its own credential record. The Provider observes commits for the active key and verifies a record exists before reporting authorization. Removing a flow stops admission, signals cancellation, and awaits its runner and admitted writes. Settlement releases the old key before publishing the event with that attempt's id. The invariant compares that id against the registry's current owner and permits a newer attempt on the same key.

| File | Role |
|---|---|
| [native.ts](src/native.ts) | Native Provider, admission, frame replay, credential confirmation, and cancellation |
| [types.ts](src/types.ts) | Sign-in methods, notices, prompts, outcomes, and wire-safe entries |
| [invariant.ts](src/invariant.ts) | Checks that a settled attempt released the key it held |

<a id="further-exploration"></a>
## Further Exploration

- [Credentials subsystem](../../../../Docs/subsystems/credentials.md) explains credential identities and sign-in flow ownership.
- [Credentials package](../credentials/README.md) defines the store used to commit records.
- [Credential records and authorization flows](../../../../../.agents/notes/implemented/architecture/2026-08-13-credential-records-and-authorization-flows.md) records the design rationale.

<a id="model-experience"></a>
## Model Experience

None, as authorization is a human settings interaction and contributes no model request content.

#### KV Cache effect

Authorization contributes no content to the model request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Attempts live in a single Host process. Reconnecting to that process can recover an active attempt.
- Signing out deletes the local credential record. Each provider controls revocation at its issuer.

<a id="dev-note"></a>
### Dev Note

None.
