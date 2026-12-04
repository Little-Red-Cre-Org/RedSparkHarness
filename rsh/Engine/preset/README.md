---
description: "The preset group map: per-session agent composition from preset files, for users and maintainers navigating the group."
kind: "package-group"
---

# rsh/Engine/preset

English | [中文](README.zh.md)

## Summary

The preset group owns per-Session Agent composition. Native profiles select tools, prompt sections and skills for each preset. The `native-persona` package contributes scoped persona sections, and `agent-presets` manages discovery, mounts and copying for directory presets.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`agent-presets`](agent-presets/README.md) | Preset roster, discovery over trusted and user roots, per-agent composition, copy-only authoring | `ctx.agentPresets` |
| [`agent-preset-standing`](agent-preset-standing/README.md) | Native profile contribution that registers one standing composition in its installed scope | — |
| [`native-persona`](native-persona/README.md) | Scoped persona prefix and suffix for preset Agents | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [`AgentPresets` reference](../../Docs/subsystems/core.md#extension-points) — discovery, mounting, inheritance, and recomposition.
- [Scope subsystem](../../Docs/subsystems/scope.md) — scope keys and the parent chain the mount uses to join agents.
- [System prompt subsystem](../../Docs/subsystems/system-prompt.md) — how preset prompt sections register and assemble.
- [Per-session agent presets note](../../../.agents/notes/implemented/architecture/2026-08-03-per-session-agent-presets.md) — design rationale and alternatives.

The presets the deployment ships live in [`agent-presets/presets/`](agent-presets/presets) — one directory per preset, and that directory listing is the roster; naming them here too would be a second list to keep in step.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
