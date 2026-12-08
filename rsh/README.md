---
description: "The RedSpark Harness package workspace: how the npm packages under rsh/ are grouped, what each group owns, and the conventions that bind them."
kind: "package-group"
---

# Packages

English | [中文](README.zh.md)

## Summary

Use this map to find the group that owns a capability. Core supplies runtime infrastructure, Engine executes Agent turns and records Sessions, Modules provide selectable capabilities, and Programs assemble Desktop, the Web renderer, and other profile applications. Each group’s README maps its packages.

## Table of Contents

- [Package groups](#package-groups)
- [Release expectations](#release-expectations)
- [Dependencies](#dependencies)
- [Package README contracts](#package-readme-contracts)
- [Dev Note](#dev-note)

-----

<a id="package-groups"></a>
## Package groups

Every package lives in exactly one group; new packages join existing groups, and a new group updates its own README and this table.

| Group | Role |
|---|---|
| [`core/`](Engine/core/README.md) | Product API spine: sessions, prompts, tools, agent services, and the concrete loop |
| [`api/`](Programs/Web/api/README.md) | Native Web and Desktop Host routes and shared file types |
| [`goal/`](Engine/goal/README.md) | Same-session goal persistence and lifecycle |
| [`schedule/`](Engine/schedule/README.md) | Session-local scheduled follow-ups |
| [`automation/`](Modules/Official/automation/README.md) | Persistent plans with independent scheduled Agent executions |
| [`feedback/`](Modules/Official/feedback/README.md) | Human feedback capture and command |
| [`identity/`](Core/identity/README.md) | Shared anonymous identity |
| [`llm/`](Engine/llm/README.md) | LLM capability: Engine services and [official provider packages](Modules/Official/llm/README.md) |
| [`e2b/`](Modules/Official/e2b/README.md) | E2B remote-runtime providers |
| [`subprocess/`](Core/subprocess/README.md) | Subprocess API and process-tree provider |
| [`core/settings/`](Core/settings/README.md) | Core Settings definitions |
| [`shell/`](Modules/Official/shell/README.md) | Bash executor, local implementation, and tools |
| [`terminal/`](Modules/Official/terminal/README.md) | Persistent PTY capability family: owner-scoped sessions, local implementation, model-facing tools |
| [`code-runtime/`](Modules/Official/code-runtime/README.md) | Code-execution capability family: Service Definition + worker-thread provider + PTC mode Consumer |
| [`sandbox/`](Modules/Official/sandbox/README.md) | Process-confinement seam; bwrap/Landlock/Seatbelt backends |
| [`fs/`](Modules/Official/fs/README.md) | Filesystem capability family: seam, local impl, model-facing file tools, discovery tools |
| [`lsp/`](Modules/Official/lsp/README.md) | LSP capability family: seam, generic stdio provider, and the `lsp` tool |
| [`ide/`](Modules/Official/ide/README.md) | Native IDE: Code OSS provider for `native-ide` |
| [`skill/`](Modules/Official/skill/README.md) | Skill capability family: provider registry, local provider, model-facing catalog/loader |
| [`compaction/`](Engine/compaction/README.md) | Compaction capability family: Service Definition + basic provider + command Consumer |
| [`context/`](Engine/context/README.md) | Model-visible request context: workspace instructions, time context, references |
| [`subagent/`](Engine/subagent/README.md) | Subagent capability family: provider-registry contract and model-facing delegation tools |
| [`jobs/`](Engine/jobs/README.md) | Generic background-job runtime and model-facing job control tools |
| [`experimental/`](Modules/Community/experimental/README.md) | Private prototypes and internal-only plugins |
| [`workflow/`](Engine/workflow/README.md) | Workflow seam, worker-thread engine, and model-facing `workflow`/`ralph` tools |
| [`webhook/`](Modules/Official/webhook/README.md) | Verified external events, trusted rules, and fire-and-forget Workspace Sessions |
| [`web/`](Modules/Official/web/README.md) | Web capability family: seam, search/fetch providers, model-facing web tools |
| [`mcp/`](Modules/Official/mcp/README.md) | MCP client: attach external Model Context Protocol servers so their tools are callable as native tools |
| [`computer-use/`](Modules/Official/computer-use/README.md) | Local window discovery, observation and approved background input |
| [`attachment/`](Modules/Official/attachment/README.md) | Durable attachment identity, validation, local content-addressed storage |
| [`spill/`](Modules/Official/spill/README.md) | Spill capability family: storage seam, local impl, tool-result spill policy |
| [`todo/`](Modules/Official/todo/README.md) | The model-facing `todo_write` tool |
| [`plan/`](Modules/Official/plan/README.md) | Plan collaboration state with a direct entry command and reviewed exit |
| [`preset/`](Engine/preset/README.md) | Per-Session Agent composition from `agent.native.json` presets |
| [`guard/`](Modules/Official/guard/README.md) | Loop-hygiene guards: advisory repeat-call reminders + the `tools/execute` deadline enforcer |
| [`hooks/`](Modules/Official/hooks/README.md) | Hook bridges + the shared Claude Code / Codex wire-protocol library |
| [`session/`](Engine/session/README.md) | Durable session data plane: persistence seam + backends, projection seam, log-backed titles, session reporting |
| [`session-query/`](Engine/session-query/README.md) | Session retrieval family: logical corpus, bounded reads, lineage, semantic filtering, SQLite full-text search |
| [`settings/`](Modules/Official/settings/README.md) | User-settings seam + file-backed provider |
| [`credentials/`](Modules/Official/credentials/README.md) | Credential-reference and credential-record seam + env-over-`.env` provider + authorization flows that ask a human |
| [`storage/`](Core/storage/README.md) | Non-session storage hub + backends + domain form |
| [`workspace/`](Modules/Official/workspace/README.md) | Workspace entity |
| [`sdk/`](Programs/SDK/packages/README.md) | Out-of-process SDK: JSON-RPC protocol and TypeScript client/server |
| [`acp/`](Programs/ACP/packages/README.md) | Automation-only Agent Client Protocol server |
| [`cli/`](Programs/CLI/README.md) | Profile-only command-line application launcher |
| [`tui/`](Programs/TUI/README.md) | Native terminal and presentation |
| [`interaction/`](Modules/Official/interaction/README.md) | Human-collaboration plane: approval/interaction seams, permission preset, commands, ask-user tool |
| [`host/`](Programs/Web/host/README.md) | Native Web HTTP listener, Client assets, and Host integrations |
| [`client/`](Programs/Web/client/README.md) | Native Client shared by Desktop and the Web development profile |
| [`test-support/`](Tests/test-support/README.md) | Support infrastructure (testkits, invariants, replay, Loader smokes) |
| [`runtime-diagnostics/`](Core/runtime-diagnostics/README.md) | Runtime diagnostics: package-owned invariant checks and reports |
| [`util/`](Core/util/README.md) | Low-level zero-dependency utilities shared across groups (`Branded<B>`, home/path helpers, timeout, retention) |

-----

<a id="release-expectations"></a>
## Release expectations

Public APIs are pre-stable. [Session format status](Docs/session-format-status.md) defines persistence release and migration rules. The [Desktop README](Programs/Desktop/README.md) covers the desktop runtime and packaging.

-----

<a id="dependencies"></a>
## Dependencies

The dependency graph is generated: [rsh/Docs/generated/module-graph.md](Docs/generated/module-graph.md) (`pnpm run gen-module-graph`, freshness-gated in CI).

Extension plugins declare the Native services they consume. Program profiles select providers and scope their installations. Capabilities separate Service Definition / Service Provider / Consumer roles when they evolve independently; see [capability seams](../.agents/notes/implemented/architecture/2026-06-13-capability-seams.md). `dsh.runtime` records a package's RSH role; the runtime-layer constraint check rejects Core-to-product dependencies and concrete Provider coupling while preserving reviewed composition and transition edges.

-----

<a id="package-readme-contracts"></a>
## Package README contracts

Every package README covers purpose, configuration, extension points, and [Model Experience](Docs/cookbook/adding-a-package.md#4-write-the-package-readme) unless the model-agnostic [omission allowlist](Scripts/verify/verify-package-readme-model-experience.ts) exempts it. It also carries `## Known Limitations and Deferred Work` or uses its [allowlist](Scripts/verify/verify-package-readme-limitations.ts). Package conventions — exports, service access, invariants, tests — live in [rsh/AGENTS.md](AGENTS.md).

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
