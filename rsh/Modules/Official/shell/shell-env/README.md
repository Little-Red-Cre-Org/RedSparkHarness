---
description: "The managed RSH_* shell environment for users and maintainers choosing, configuring, or extending the environment every model shell call runs with."
kind: "package-reference"
---

# @redspark/rsh-shell-env

English | [中文](README.zh.md)

## Summary

`dsh-shell-env` provides the trusted `RSH_*` environment that every model shell call — bash or pwsh — runs with: built-in facts such as `RSH_HOME`, `RSH_SHELL=1`, and the agent's `RSH_SESSION_ID`. Plugin authors can register their own facts with declared keys, collected per execution and disposed with their plugin; duplicate ownership or undeclared runtime keys fail loudly instead of silently overwriting. The registry changes nothing else the model sees — the shell tools own their own schemas and prompts. Choose it in any composition that mounts a model shell tool; configuration only picks the Harness home directory.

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

Mount `@redspark/rsh-shell-env` in a Native profile that installs the Bash or PowerShell tool. The tool collects a fresh `shellEnv` snapshot for the calling Session before foreground execution or background job submission. The subprocess Provider clears inherited `RSH_*` variables before injecting the snapshot.

### What every shell call receives

Every call receives `RSH_HOME` (the absolute Harness home), `RSH_SHELL=1`, and, for agent calls, `RSH_SESSION_ID` (the calling session's id).

### Adding your own environment facts

Other plugins contribute facts by registering a contributor with a stable name, the complete set of `RSH_*` keys it may return, a description per key, and a resolver that computes values for one execution:

```ts
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-shell-env/definition'

export const plugin: NativePlugin = {
  apiVersion: 1,
  name: 'deployment-region',
  targets: ['host'],
  requires: ['shellEnv'],
  provides: [],
  resolve: () => context => {
    context.effect(context.require('shellEnv').register({
      name: 'deployment-region',
      variables: { RSH_DEPLOYMENT_REGION: { description: 'Current deployment region.' } },
      resolve: () => ({ RSH_DEPLOYMENT_REGION: 'cn-north' }),
    }))
  },
}
```

Contributors must declare every key they return; returning an undeclared or non-string value fails the call. Registration is disposed with the registering plugin, so hot-reloading a plugin removes its facts.

### Choosing the Harness home

The single config field picks the home directory exposed as `RSH_HOME`; the default resolution order is the `rshHome` config, then ambient `$RSH_HOME`, then `~/.redspark`.

| Field | Default | Meaning |
|---|---|---|
| `rshHome` | `$RSH_HOME`, then `~/.redspark` | Absolute Harness home exposed as `RSH_HOME` |


### What can go wrong

Two contributors declaring the same key, or a contributor claiming a reserved built-in (`RSH_HOME`, `RSH_SHELL`, `RSH_SESSION_ID`), fails plugin load loudly. A `RSH_*` key must be all-caps with underscores (for example `RSH_REGION`), and a missing description fails registration.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the registry and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **Trusted namespace, rebuilt per call.** The environment is a Harness-owned `RSH_*` namespace: the shell executor discards inherited `RSH_*` values and merges the registry's current snapshot for each execution, so nested harnesses and concurrent parent/child agents cannot leak stale identities, and `process.env` is never modified.
- **Declared ownership, loud conflicts.** Contributors declare their keys up front so duplicate ownership is detected before the first command; resolvers may only return declared keys.
- **Built-ins stay here.** `RSH_HOME`, `RSH_SHELL`, and `RSH_SESSION_ID` are reserved for the registry; contributors cannot claim them.

### Source map

| File | Role |
|---|---|
| [`src/definition.ts`](src/definition.ts) | Native registration and collection interface |
| [`src/native.ts`](src/native.ts) | Native Provider over the current tool execution |
| [`src/controller.ts`](src/controller.ts) | Shared key ownership, built-in facts, and per-call collection |
| — | No runtime invariant companion is published; the environment registry validates ownership and collected values at each registration/collection; it publishes no independent snapshot that a companion could cross-check. |

### Collection

`collect(execution)` starts from the built-ins, adds the calling Session ID, then merges each registered contributor's resolved values sorted by contributor name. The result is a frozen, key-sorted snapshot passed through `ShellExecRequest.rshEnv`. `list()` enumerates declarations without running resolvers, so it cannot reflect execution-dependent values.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shell family to the executor seam and the generated catalogs.

- [shell package map](../README.md) — the bash capability family and its roles.
- [Bash executor subsystem](../../../../Docs/subsystems/shell.md) — the `ctx.shell` seam the tools execute through.
- [tool-bash](../tool-bash/README.md) — the bash tool that consumes this environment.
- [tool-pwsh](../tool-pwsh/README.md) — the pwsh tool that consumes this environment.
- [home paths package](../../../../Core/util/home-paths/README.md) — how `RSH_HOME` is resolved.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the shell tools (`dsh-tool-bash`, `dsh-tool-pwsh`), which expose this registry's managed `RSH_*` facts in every shell-tool call.

#### KV Cache effect

The managed environment never enters the request prefix, so it does not invalidate provider cache reuse; the shell tools' definitions and the current request envelope own any prefix change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the registry is a poor fit or needs care. They are current package constraints, not a task backlog.

- **`list()` enumerates plugin-contributed variables only** — registry-owned built-ins (`RSH_HOME`, `RSH_SHELL`, `RSH_SESSION_ID`) are not included, so diagnostics, prompt, or UI code must not treat `list()` as an exhaustive environment catalog.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
