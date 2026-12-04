---
description: "Automatic, bounded routing of explicit architecture and diagram delivery requests to the pinned Archify Skill for users and maintainers configuring or debugging RedSpark Harness."
kind: "package-reference"
---

# @redspark/rsh-archify

English | [中文](README.zh.md)

## Summary

Archify routes explicit requests to deliver architecture and workflow diagrams to a hidden Skill and pinned CLI. Automatic loading requires matching action and diagram phrases within the configured scan limit. Users can also request `/archify` on profiles with the manual Skill consumer.

Install `./native` in a Host profile that provides `skills`, `shellEnv`, and `requestContexts`.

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

Shipped Native profiles include the plugin and route eligible requests.

### When to choose it

Keep the default when agents should create a typed architecture or runtime-flow artifact only after the user clearly asks to generate, draw, export, or deliver one. Ordinary explanation, code, and discussion requests stay outside the route. Use `/archify` for an explicit load when the request deliberately omits the route's action or diagram words; patch `autoInvoke: false` when a deployment wants manual invocation only.

### Minimal configuration

The shipped Native profile uses the default routing settings. Profile configuration can override the trigger phrases and text limit.

```yaml
- id: archify
  plugin: '@redspark/rsh-archify'
  scope: root
  config:
    autoInvoke: true
```

| Field | Default | Meaning |
|---|---|---|
| `autoInvoke` | `true` | Automatically inject Archify instructions after a matching direct user request. |
| `maxUserTextChars` | `4096` | Maximum direct-user characters the automatic route can observe completely; longer input is ineligible for automatic loading. |
| `requestPhrases` | built-in list | Action phrases that qualify a request for automatic loading. |
| `diagramPhrases` | built-in list | Diagram-domain phrases that must accompany one action phrase. |


### Observable success and failures

Loaded instructions enumerate the installed JSON schemas and examples and require shell-based resource discovery before authoring. `RSH_ARCHIFY_SKILL_DIR` belongs to the shell environment, not `run_code`'s `process.env`. Self-contained Bash and PowerShell examples read package resources and execute the CLI while keeping candidate and output paths in the user workspace. Delegated diagram tasks must carry the same resource guidance. A missing PATH command does not mean the bundled CLI is unavailable.

A match contributes one `archify-auto-invocation` instruction message. The hidden Skill appears through manual invocation during direct user requests. Its instructions guide the Agent through creating and validating JSON and HTML artifacts and delivering them with `present`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers one bundled `archify` provider and lazily reads the installed `@tt-a1i/archify-dsh@0.1.0` `SKILL.md` body after stripping its frontmatter. The provider advertises `{ modelInvocable: false, userInvocable: true }`, so existing direct invocation can load it while the generic model catalog cannot advertise it. It contributes the resolved upstream directory to existing shell tools as managed `RSH_ARCHIFY_SKILL_DIR`; rendered instructions use that variable instead of exposing an absolute install path.

The Native request-context provider scans direct user text up to `maxUserTextChars`. It loads the scoped Skill only when the complete input contains an action phrase and a diagram phrase. The `/archify` gesture is handled by the manual Skill consumer.

The `./native` entry is a Host plugin that installs the same provider and shell environment contributor. When `autoInvoke` is enabled, its `requestContexts` provider applies the same complete-observation rule, resolves the skill with the request scope, owner Session cwd, and abort signal, then returns a user message with the same source type. Nonmatching requests do not load the upstream Skill body.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Routing configuration and durable source type |
| [`src/native.ts`](src/native.ts) | Native installation and request-context provider |
| [`src/shared.ts`](src/shared.ts) | Shared config schema, hidden provider, resource guidance, and bounded matcher. |
| [`src/types.ts`](src/types.ts) | Public automatic-invocation message source type. |
| — | No runtime invariant companion is published because this plugin emits one sourced instruction only after checking the same claimed direct-user message that it records; there are no independently observed relationships that can diverge. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Skill subsystem reference](../../../../Docs/subsystems/skills.md) — provider precedence and invocation policy.
- [tool-skill package](../tool-skill/README.md) — the generic model catalog and direct `/name` loading path.
- [Present tool](../../fs/tool-present/README.md) — durable delivery of generated workspace files.
- [Archify upstream](https://github.com/tt-a1i/archify) — the reused schemas, validation, renderer, viewer, and CLI.

<a id="model-experience"></a>
## Model Experience

### Conditional Archify instructions

#### What the model sees

An automatic match adds the rendered upstream `<skill_content name="archify">` block to the Session as an `archify-auto-invocation` message.

#### Token effect

Unmatched requests add zero Archify tokens. A matched request adds the full pinned upstream instructions once for that admitted user batch; direct `/archify` loads the same body through `dsh-tool-skill` instead.

#### KV Cache effect

Unmatched requests preserve the prior request prefix. A matched or direct invocation adds an append-only user instruction message, so its request uses a different prefix from that point; a changed upstream dependency or route configuration can change later matching requests.

## Known Limitations and Deferred Work
<a id="known-limitations-and-deferred-work"></a>

These limits define the current routing and delivery boundary.

- **Phrase routing is intentionally strict** — a request that lacks one configured action or diagram phrase, or exceeds the complete-observation limit, remains outside automatic routing; use `/archify` or configure the phrase lists when a deployment needs another controlled trigger.
- **Delivery remains agent-mediated** — the package injects instructions but does not run Archify or present every generated path; the agent must complete validation and use the existing `present` tool.
- **Upstream visual assurance remains human-owned** — the pinned CLI validates typed artifacts, but visual polish still requires the upstream visual-check flow and human review where that flow is unavailable.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
