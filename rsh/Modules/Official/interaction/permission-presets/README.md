---
description: "User-facing permission presets for users and maintainers choosing, configuring, or debugging the Permissions selector that bundles sandbox mode with an approval policy."
kind: "package-reference"
---

# @redspark/rsh-permission-presets

English | [中文](README.zh.md)

## Summary

Permission presets give users one selector for applying sandbox mode and approval policy together. A deployment can configure named presets and a default for newly created sessions; changing that default does not alter existing sessions, and the shipped table includes `workspace-write` and `danger-full-access`. If the current combination matches no preset, clients show the derived `custom` state, but users cannot select or persist it; switching presets changes only settings whose effective values differ. The `/permission` command reports or changes the current preset, while sandbox execution and approval handling remain separate enforcement mechanisms.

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

Mount `@redspark/rsh-permission-presets` in the Native root scope with active Sessions, Agents, sandbox policy and approval services. Its `presets` table maps names to `sandbox` and `approval` settings with optional display names and descriptions. Web exposes the current choices through its Permissions selector. When a command service is installed, `/permission <preset>` applies a choice and bare `/permission` lists the current value and options.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The Provider writes through the Program’s exact writable root Session owner. The selected preset and changed policy fields are admitted together and then flushed. Older Sessions receive only missing facts. A preset name from an earlier configuration stays in the log, and the current selector follows the effective policy. The diagnostic companion checks older selection identities and rejects new choices outside the current table.

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the preset vocabulary to the enforcement knobs and the design rationale.

- [Sandbox switching design Agent Note](../../../../../.agents/notes/implemented/feature/2026-07-06-sandbox.md) — how sandbox mode and approval policy compose and switch.
- [Approval subsystem reference](../../../../Docs/subsystems/approval.md) — the approval policy knob this service bundles.
- [Interaction group map](../README.md) — adjacent command, approval, and question packages.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-native-approval` and `dsh-tool-bash`, which render the approval-policy prompt, switch notice, and sandboxed tool outcomes selected by this service's knob events; `permission/preset` itself is log-only.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what the preset service does not offer. They are current package constraints, not a permission-system comparison.

- **Only two mechanism knobs are bundled** — presets select sandbox mode and approval policy; an agent/profile choice is not part of `PresetSpec` yet.
- **`custom` is derived-only** — callers can switch away from an unmatched knob combination but cannot target or persist a named custom preset through this service.
- **The preset table is process-level** — configuration is fixed for the plugin lifetime; changing available presets requires reloading the plugin.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
