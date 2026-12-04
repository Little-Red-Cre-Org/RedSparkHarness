# Cookbook: adding an LLM adapter

English | [中文](adding-an-llm-adapter.zh.md)

How to connect a new model provider. Reference implementations: `rsh/Modules/Official/llm/llm-deepseek` (direct HTTP, SSE framed by `eventsource-parser`) and `rsh/Modules/Official/llm/llm-pi-ai` (wrapping an LLM library). Read the `StreamChunk` doc in `rsh/Engine/llm/llm/src/types.ts` first — it records the protocol conventions both adapters were verified against.

## Install a model Provider

```ts
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@redspark/rsh-llm/native'
import { NativeAdapterModel } from '@redspark/rsh-native-model-execution/native'
import type { NativePlugin } from '@redspark/rsh-native-runtime'

export function exampleModelPlugin(Adapter: new () => LlmAdapter) {
  return {
    apiVersion: 1,
    name: 'example-model',
    targets: ['host'],
    requires: [],
    provides: ['model'],
    resolve: () => context => {
      const model = new NativeAdapterModel(new Adapter(), context.signal)
      context.own(() => model.close())
      context.provide('model', model)
    },
  } satisfies NativePlugin
}

export type Stream = (options: GenerateOptions) => AsyncIterable<StreamChunk>
```

The profile selects the installation that provides `model`. The adapter receives the provider and model selected for the request. Resolve credentials through the selected credential service when a request needs them.

## Protocol obligations (the contract two implementations verified)

- Emit `usage` BEFORE `finish`; emit NOTHING after `finish`. The robust way: buffer finish/usage until the provider's end-of-stream marker, then flush (handles providers that send trailing usage-only chunks).
- Tool-call `arguments` are RAW JSON strings end-to-end; stream fragments as `argumentsDelta`. If your provider hands back parsed objects, re-stringify at `block-end`.
- Allocate block `index`es in first-seen stream order; reuse the index for every delta of the same block.
- Errors have exactly two sanctioned paths: THROW from `stream()` (transport and protocol failures — use `LlmError` with a stable code), or end the stream with `finish {kind: 'error' | 'aborted'}` (provider in-band failures). Consumers handle both; pick per failure class and document it.
- Honor `options.signal` (pass it to fetch / your SDK).
- A `GenerateOptions` field your provider cannot honor (e.g. a `stop` list on a provider without stop sequences): throw `LlmError(..., 'UNSUPPORTED_OPTION')` rather than silently dropping it.
- If the provider requires response ids, signatures, or other native metadata on follow-up calls, emit the minimal lossless-JSON projection as `finish.replayState`. Validate it when rebuilding history. `LlmRuntime` passes it only when the historical provider route and target provider route are currently owned by the exact same adapter instance; your adapter decides whether same-model, cross-model, or cross-provider restoration is legal. Never infer native replay from provider/model names alone when state is absent.

Provider-specific thinking-mode toggles remain in the adapter's Config. Exact model metadata uses one provider-neutral capability seam: implement `resolveModel()` with provider/model identity and optional `context` and `reasoning` fields, declare a configured `defaultEffort` only when one exists, and honor the resolver's optional `AbortSignal`. Reasoning efforts are ordered opaque ids mapped to provider requests by the adapter. Preserve the adapter's authoritative selectable list, including an adapter-defined `off` when supported, without exposing final wire spellings or clamping unsupported values; an id need not equal its wire representation.

## Implementation structure

Keep wire types, request serialization, transport parsing, chunk translation, and the adapter class as separate responsibilities; [`llm-deepseek`](../../Modules/Official/llm/llm-deepseek/README.md) is the reference layout.

## Verification

Follow the [repository testing policy](../testing.md), which owns adapter coverage, real-provider checks, and published-entry requirements.
