---
description: "The subagent package group: the delegation seam, its in-process and out-of-process backends, and the model-facing delegation tools."
kind: "package-group"
---

# subagent/ — subagent capability family

English | [中文](README.zh.md)

## Summary

The subagent package family lets an agent delegate a task to a child, continue the child's work, and discover every child it created. Choose a fresh in-process child for isolated work, a history-seeded in-process child when prior conversation matters, or an out-of-process child backed by ACP, Codex, Claude Code, or another Harness runtime. Model-facing tools also let agents message adjacent agents, interrupt work, and list child status. Each child remains visible to its parent whether it is running or stored; the package READMEs document provider-specific setup and limits.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role |
|---|---|
| [`native-subagent`](native-subagent/README.md) | Delegation and continuation through the selected Program |
| [`subagent-protocol`](subagent-protocol/README.md) | Durable child descriptors, results, and control messages |
| [`tool-subagent`](tool-subagent/README.md) | Model-facing delegation |
| [`tool-subagent-control`](tool-subagent-control/README.md) | Follow-up and interruption for adjacent Agents |
| [`native-tool-subagent-list-agents`](native-tool-subagent-list-agents/README.md) | Discovery of a parent’s persisted children |
| [`sdk-runtime`](sdk-runtime/README.md) | Typed SDK projection of child execution |
| [`acp-child`](../../Modules/Official/subagent/acp-child/README.md) | Selected ACP external driver |
| [`sdk-child`](../../Modules/Official/subagent/sdk-child/README.md) | Selected SDK external driver |
| [`codex-app-server`](../../Modules/Official/subagent/codex-app-server/README.md) | Selected Codex external driver |
| [`subagent-claude-code`](../../Modules/Official/subagent/subagent-claude-code/README.md) | Selected Claude Code external driver |

-----

<a id="related-documentation"></a>
## Related documentation

- [Subagent subsystem](../../Docs/subsystems/subagent.md) — the service contract, provider contract, and terminal result semantics.
- [Native SDK external child](../../Modules/Official/subagent/sdk-child/README.md) — the opt-in Native Module and its current authority limits.
- [Subagent capability seam](../../../.agents/notes/implemented/feature/2026-06-21-subagent-capability-seam.md) — the design record for the delegation capability family.
- [Continuable subagents](../../../.agents/notes/implemented/feature/2026-07-28-continuable-subagent-conversations.md) — durable children that accept follow-up turns.
- [tool-subagent-control README](tool-subagent-control/README.md) — the follow-up, interrupt, and listing surface.

<a id="dev-note"></a>
## Dev Note

None.
