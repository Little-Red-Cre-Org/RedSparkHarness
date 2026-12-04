---
description: "The core group map: the session log, system-prompt assembly, tool registry, agent vocabulary, and default loop that form the product API spine."
kind: "package-group"
---

# rsh/Engine/core

English | [中文](README.zh.md)

## Summary

Use the core packages to build or extend an agent that records durable session history, assembles system prompts, exposes tools, selects a default model, and runs model turns. These packages define the shared APIs used by every composition, while executable product assemblies live under [Native CLI profiles](../../Programs/CLI/README.md#profiles). Choose this group when developing agent behavior or replacing one of those capabilities; start with [Native Web composition](../../Programs/CLI/composition.md) when you need the default runnable composition.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Responsibility |
|---|---|
| [`session`](session/README.md) | Append-only Session log and derived history |
| [`native-agent`](native-agent/README.md) | Live Agent identity and contribution lifetime |
| [`native-session-execution`](native-session-execution/README.md) | Exact active Session owners and root operations |
| [`native-headless`](native-headless/README.md) | Root and delegated turn execution |
| [`native-prompt`](native-prompt/README.md) | Model-facing prompt sections and variables |
| [`native-tools`](native-tools/README.md) | Tool registration and scoped dispatch |
| [`native-model-execution`](native-model-execution/README.md) | Model stream and attempt settlement |

-----

<a id="related-documentation"></a>
## Related documentation

- [Core subsystem](../../Docs/subsystems/core.md) — the package-by-package loop map and the `Agent` handle contracts.
- [Session subsystem](../../Docs/subsystems/session.md) — the session event vocabulary and derived history.
- [System-prompt subsystem](../../Docs/subsystems/system-prompt.md) — prompt section, dynamic context, and tool-schema types.
- [Tools subsystem](../../Docs/subsystems/tools.md) — the tool execution pipeline and presentation vocabulary.
- [Scoped registration subsystem](../../Docs/subsystems/scope.md) — the scoped-layer primitive these registries build on.
- [Architecture](../../Docs/architecture.md) — the turn flow and where new behavior goes.
- [Native Web composition](../../Programs/CLI/composition.md) — the default product composition.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
