---
description: "Tool-output trimming for deployments composing compaction: choosing size limits or debugging why oversized tool results get shortened."
kind: "package-reference"
---

# @redspark/rsh-compaction-tool-result-pruner

English | [中文](README.zh.md)

## Summary

The Native tool-result pruner keeps the head and tail of oversized text and preserves rich blocks in order. It replaces the current result and retains the original in the Session log. It uses no model calls.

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

Install `@redspark/rsh-compaction-tool-result-pruner` alongside [compaction-basic](../compaction-basic/README.md) with the same token meter in scope. After the compaction trigger qualifies, the Provider runs the pruner before choosing a summary range. The new measurement can bring a request below the pressure threshold without summarization.

The default `thresholdChars`, `headChars` and `tailChars` are 8192, 4096 and 1024 Unicode code points. The retained text and marker fit the threshold. Non-text blocks do not count against this budget. Code-point slicing can split a grapheme cluster. See the [configuration fields](src/types.ts) for validation.

<a id="understand-the-implementation"></a>
## Understand the implementation

`NativeToolResultPrunerOperations.pruneSession(owner)` appends one `compaction/prune` shadow price before each single-node replacement. The replacement keeps the original tool identity, metadata and source sequence. The token meter uses the shadow price to subtract the original. The Provider is synchronous, so prior replacements remain in the log if the owner rejects a later replacement. See the [compaction subsystem](../../../Docs/subsystems/compaction.md) for the event fields.

<a id="runtime-invariants"></a>
### Runtime invariants

No runtime invariant companion is published because the [compaction diagnostic](../compaction/README.md#runtime-invariants) owns verification of the replaced range. This Provider and the diagnostic consume the same persisted prune event.

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough; they move from the consuming backend to the shared seam and the pricing service.

- [Compaction basic backend](../compaction-basic/README.md) — the backend that trims oversized tool outputs before condensing.
- [Compaction seam](../compaction/README.md) — the condensation contract this package plugs into.
- [Compaction subsystem reference](../../../Docs/subsystems/compaction.md) — the condensation vocabulary, results, and service behavior.
- [Token meter](../../llm/token-meter/README.md) — the measurement service that decides whether trimming relieved pressure.

-----

<a id="model-experience"></a>
## Model Experience

### Pruned tool result

#### What the model sees

Once a compaction trigger qualifies, future requests see the retained head, `\n\n[... tool result middle pruned ...]\n\n`, and retained tail in place of the removed text. Rich blocks keep their order. The model does not see a second copy of the original.

#### Token effect

Each rewritten tool result has at most `thresholdChars` text code points. Pruning itself makes no model call; compaction-basic skips summarization when the remeasured request falls below pressure, otherwise the summarizer reads the pruned surface.

#### KV Cache effect

Replacing an earlier result invalidates reuse from the first changed token. The pruned prefix is eligible for reuse while its route, envelope, and preceding history remain identical.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when trimming is a poor fit or needs special care; they are the current package constraints.

- **Character budgets are not token budgets** — provider token density varies, so `tokenMeter` remains the authority for deciding whether trimming relieved request pressure.
- **Pruning is syntactic** — it retains the beginning and end without interpreting which middle lines are semantically important.
- **Grapheme clusters can split** — code-point slicing protects surrogate pairs but does not perform locale-aware grapheme segmentation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above, the package code, and the linked Agent Notes.

- **Semantic middle selection, undecided** — pruning keeps the head and tail blindly; interpreting which middle lines matter would need a model or structured heuristics, neither of which ships.
- **Token-based budgets, deferred** — budgets are Unicode code points; switching to token-based budgets would require an estimator contract the token meter does not expose.

</details>
