---
description: "The runtime-diagnostics group map: package-owned runtime invariant checks for live compositions, for users and maintainers navigating the group."
kind: "package-group"
---

# rsh/Core/runtime-diagnostics

English | [中文](README.zh.md)

## Summary

Runtime diagnostics run package-owned checks of durable events and runtime relationships. The Native Host owns installation, replacement, and cleanup. It attributes invariant failures to the owning package.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`invariants`](invariants/README.md) | Runs package-owned runtime checks and reports each failure by owning package | registers on `ctx.invariants` |
| [`native-runtime`](native-runtime/README.md) | Resolves and activates native plugin plans with scoped services and owned cleanup | no Cordis context |

-----

<a id="related-documentation"></a>
## Related documentation

- [Runtime invariants subsystem](../../Docs/subsystems/invariants.md) — the generated service reference: selection, installer, and companion contract.
- [Invariant runtime contracts Agent Note](../../../.agents/notes/implemented/architecture/2026-07-19-package-invariant-runtime-contracts.md) — what a runtime invariant may assert and the mechanical gate enforcing companion wiring.
- [Package conventions](../../../AGENTS.md) — the `./invariant` companion rule every package follows.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
