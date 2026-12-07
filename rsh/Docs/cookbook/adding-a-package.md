# Cookbook: adding a workspace package

English | [中文](adding-a-package.zh.md)

Use this checklist to add a workspace package. Start from an existing Native package with the same role and compiler target.

## 1. Create the package

Choose the nearest group in the [package map](../../README.md). Use the [Native Tools manifest](../../Engine/core/native-tools/package.json) for a Host plugin or the [Web renderer manifest](../../Programs/Web/client/ui-renderer/package.json) for a Client plugin. Keep the package version aligned with the workspace, use ESM, and name the package `@redspark/rsh-<name>`. See the [package rules](../../AGENTS.md) for exports, dependencies, and invariant wiring.

For a Native plugin, export `plugin` from a published entry and declare the matching `dsh.native` metadata. Declare required, optional, and provided services in the Native entry. A library declares the exports consumers import. The [Native plugin guide](../user/develop/basic/index.md) shows an installation and reversible contribution.

Keep cross-package imports on published package specifiers. Use explicit `.ts` extensions for in-package source imports. Include runtime assets and declaration files used by the published exports.

## 2. Register the compiler projects

| File | Change |
|---|---|
| `tsconfig.base.json` | Add a source alias when the package or subpath does not resolve through an existing workspace pattern. |
| `tsconfig.host.json` or `tsconfig.client.json` | Reference the leaf configuration for the package’s runtime. For a split package, register each leaf with its matching aggregate. See [TypeScript project layout](../development.md#typescript-project-layout). |
| `package.json`, `pnpm-workspace.yaml`, and `rsh/Scripts/shared/workspace-manifest-globs.ts` | Extend discovery patterns when adding a group outside the covered directories. |

Client leaf projects use `tsconfig.base.client.json`. Select the Client target under `dsh.native` when the package supplies a Native Client plugin. See the [Client authoring rules](../../Programs/Web/client/AGENTS.md).

<a id="name-the-role-that-exists"></a>

## 3. Choose package and service names

Choose names that describe what callers use: a Registry owns dynamic registrations, a Store owns a data set, a Controller admits or orchestrates requests against a domain, and a Provider implements a capability. Use distinct names for distinct Host and Client services.

Separate Service Definition, Service Provider, and Consumer when those roles evolve independently. See [capability seams](../capability-seams.md).

## 4. Write the package README

Keep package-specific service API, config, events, extension points, and design notes first. Choose the frontmatter `kind` from the four kind labels in the [dsh-doc metadata reference](../../../.agents/skills/dsh-doc/references/metadata-links-i18n.md#the-kind-system) — group, reference, library, or bundle — matching the package's repository position and entry shape; each kind selects one README template. The limitations section records durable consumer gaps and non-obvious maintainer constraints owned by this package; ordinary cleanup stays in its source TODO or Agent Note. An indirect Model Experience sentence may name the consumer that surfaces this package's contribution, but it does not restate that consumer's implementation. End a package README with this canonical sequence:

````markdown
## Model Experience

### Request context and condition

#### What the model sees

The exact data-dependent fields, an anchored generated-catalog link, or an introduction to the verbatim literal below.

##### Verbatim text for this field, when needed

```markdown
Stable system-prompt prose of any length, or another long non-generated literal, copied exactly from source.
```

#### Token effect

Fixed, conditional, retained, replaced, capped, or zero-direct token effect.

#### KV Cache effect

Append-only, prefix-stable, replacing, or independent behavior, including the exact conditions that may invalidate reuse.

## Known Limitations and Deferred Work

- **Consumer-visible gap** — exact missing operation or case, its consequence, and any maintainer constraint.
````

Fill Model Experience from the implementation. Use one H3 per direct, conditional, capped, lifetime, or auxiliary model-context entry, with the three ordered H4 fields shown above and one prose paragraph under each. Quote stable text owned by the package: system-prompt prose goes in a titled H5 plus `markdown` fence under the field that introduces it—normally `What the model sees`—other short literals stay inline with named placeholders, and other long literals use the same nested form. Summarize only data-dependent or provider-owned text. A tool-schema entry links its anchored section in the generated [tool catalog](../generated/tool-catalog.md) and states only deltas absent there. Keep prompt and schema entries separate when scoping can hide one without the other. In `KV Cache effect`, distinguish append-only growth, a stable repeated prefix, replacement of earlier request tokens, and an independent model request, then name the package-owned changes that can invalidate reuse. “Does not invalidate” means the package preserves an already-reusable prefix; provider cache availability and eviction remain outside the package contract. The [prose standard](../../../.agents/skills/dsh-prose-standard/SKILL.md) governs completeness and ownership; the verifier enforces the required section structure.

A package with no context effect or one consumer-owned path uses the audited `None, as ` or `Indirectly, through ` sentence in [`SENTENCE_MODEL_EXPERIENCE`](../../Scripts/verify/verify-package-readme-model-experience.ts), followed by a `KV Cache effect` H4 and one non-empty paragraph; a model-agnostic generic package may instead join `NO_MODEL_EXPERIENCE_SECTION`. Do not expand either case into a description of another package's work. The limitations [allowlist](../../Scripts/verify/verify-package-readme-limitations.ts) is independent. The [Model Experience Agent Note](../../../.agents/notes/implemented/process/2026-07-12-package-model-experience-contract.md) records the rationale.

## 5. Verify

```sh
pnpm install        # registers the workspace
pnpm run doc-sync
pnpm run constraints && pnpm run typecheck && pnpm run lint
pnpm run build && pnpm run hygiene
```

Follow the [repository testing policy](../testing.md) for the behavior-specific checks and coverage required by the new package.
