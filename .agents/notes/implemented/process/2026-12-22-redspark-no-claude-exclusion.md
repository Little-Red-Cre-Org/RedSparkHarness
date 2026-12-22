# Agent Note: NO CLAUDE exclusion for RedSpark evaluation material

Status: implemented

English | [中文](2026-12-22-redspark-no-claude-exclusion.zh.md)

## Problem

The [RedSpark evaluation license](../../../../LICENSE-REDSPARK-RESEARCH.txt) needs to reserve rights against defined Anthropic parties while retaining private evaluation as its sole grant. The conditions for a future release must carry that exclusion forward.

## Decision

The RedSpark license incorporates the exclusion and downstream obligations from the [pinned MITNC template](https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE) for material Little Red Cre has authority to license. The exclusion applies to the evaluation grant and to any future MIT-derived grant made under the [release conditions](../../../../LICENSING.md#conditions-for-a-future-release-on-mit-derived-terms).

## Alternatives considered

- **Adopt the full MITNC license.** Its grant would authorize uses outside private evaluation.
- **Retain a future grant under unmodified MIT.** That grant would give the excluded parties rights to use designated material.

## Consequences

The [ACP child package](../../../../rsh/Modules/Official/subagent/acp-child/LICENSE-REDSPARK-RESEARCH.txt) carries a byte-identical copy of the evaluation license under the [package license rule](2026-10-13-dsh-package-research-license-exception.md). The [licensing notice](../../../../LICENSING.md) defines how the evaluation license applies alongside upstream, package-specific, and earlier grants.

The [CLI package](../../../../rsh/Programs/CLI/LICENSE) and [Python client wheel](../../../../rsh/Programs/SDK/python/sdk/LICENSE) ship their independent MIT terms. The [ACP child index](../../../../rsh/Modules/Official/subagent/acp-child/LICENSE) and [Python runtime wheel index](../../../../rsh/Programs/SDK/python/sdk-runtime/LICENSE) identify the evaluation-covered portion and the separately licensed material. The runtime wheel describes its combined contents with a custom license reference and verifies the declared license payload byte for byte.
