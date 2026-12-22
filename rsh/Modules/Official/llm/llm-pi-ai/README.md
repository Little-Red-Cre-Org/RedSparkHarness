---
description: "The pi-ai-backed multi-provider adapter for users and maintainers routing the harness LLM service through pi-ai catalogs and hand-declared gateways."
kind: "package-reference"
---

# @redspark/rsh-llm-pi-ai

English | [中文](README.zh.md)

## Summary

`@redspark/rsh-llm-pi-ai` routes model requests to multiple pi-ai providers, OpenAI-compatible gateways, or self-hosted servers from one configuration. Installed pi-ai providers supply endpoint, protocol, and model-catalog defaults; custom routes can declare those values without code changes. Profiles and credentials are resolved for each request, so settings changes take effect on the next request without a restart. Supported providers can use stored OAuth or interactive-key sign-in with cross-process refresh locking. The package may start with no routes and activate when user settings add them.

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

Mount this plugin when a composition routes model requests through pi-ai's provider catalogs or through gateways that pi-ai's installed catalog does not describe. The `providers` dictionary is the whole configuration surface: each key is the provider route name a request selects with `GenerateOptions.provider`.

### When to choose it

Choose this adapter when the same composition serves several providers, when a route needs pi-ai's catalog defaults with a few fields corrected, or when a hand-declared gateway must be reached through its own endpoint and protocol. Choose `dsh-llm-deepseek` for the direct DeepSeek route when the deployment needs no other provider. Both adapters can be mounted together because their route names do not collide; registering a route another adapter already owns fails plugin loading.

### Configure provider routes

Each profile may set a `retryPolicy`; omission uses normal mode with five retries. `apiKeyEnv` is a credential reference resolved per request through the harness credential seam, so no secret enters the configuration file; a reference that resolves to nothing fails the request with `MISSING_CREDENTIAL`. Omitting it leaves the route configured-but-keyless, which for an installed catalog route defers to pi-ai's provider-native ambient discovery.

In a native Host with a settings Provider, the `llm-pi-ai` namespace overlays the profile's provider routes. Valid file edits reach the next model request; a Host without settings keeps its configured routes.

```json
{
  "id": "llm-pi-ai",
  "plugin": "@redspark/rsh-llm-pi-ai",
  "scope": "root",
  "config": {
    "providers": {
      "openai": {
        "apiKeyEnv": "OPENAI_API_KEY",
        "baseURL": "https://proxy.example.com:8443",
        "reasoning": "high",
        "requestImagePixelBudget": 4194304,
        "requestImageMaxBytes": 1048576,
        "maxRequestImageBytes": 20971520,
        "retryPolicy": {
          "mode": "normal",
          "maxRetries": 3
        }
      },
      "anthropic": {
        "apiKeyEnv": "ANTHROPIC_API_KEY",
        "models": [
          {
            "id": "claude-sonnet-4-5",
            "contextWindow": 200000
          }
        ]
      },
      "acme-gateway": {
        "displayName": "Acme Gateway",
        "apiKeyEnv": "ACME_GATEWAY_API_KEY",
        "api": "openai-completions",
        "baseURL": "https://gateway.acme.example/v1",
        "compat": {
          "thinkingFormat": "deepseek"
        },
        "models": [
          {
            "id": "acme-think",
            "name": "Acme Think",
            "contextWindow": 262144,
            "reasoningEfforts": {
              "off": null,
              "high": "high"
            }
          }
        ]
      }
    }
  }
}
```

| Field | Default | Meaning |
|---|---|---|
| `apiKeyEnv` | absent | Credential reference resolved per request; omission defers to pi-ai ambient discovery |
| `displayName` | provider name | Label shown by selector surfaces |
| `api` | catalog protocol | Wire protocol; only needed for routes the catalog does not supply |
| `baseURL` | catalog endpoint | Endpoint of every model on the route |
| `models` | installed catalog | Replaces the route's catalog wholesale; each entry defaults from the installed model |
| `modelOverrides` | none | Reshapes individual installed-catalog models without replacing the rest |
| `compat` | catalog detection | Wire-compatibility switches for unrecognized endpoints |
| `defaultContextWindow` | `262,144` | Capacity fallback for undescribed models |
| `defaultMaxTokens` | `32,768` | Output-cap fallback for undescribed models |
| `requestImagePixelBudget` | `4,194,304` | Total-pixel budget for each deterministic request image |
| `requestImageMaxBytes` | `1 MiB` | Encoded-byte target for each request image before base64 expansion |
| `maxRequestImageBytes` | `20 MiB` | Aggregate base64 image-payload bound with oldest-first offload |
| `retryPolicy` | normal, 5 retries | Provider-owned retry policy executed by `dsh-llm-retry` |

The [provider profile definition](src/config.ts) lists every field and its defaults.

### Sign in to a provider

A provider pi-ai ships a login for can be signed into through the harness authorization seam: the flow offers OAuth or an interactive key prompt (a key is typed into pi-ai's own login prompt, not into the settings form), and the resulting credential is stored in the harness credential store at `llm-pi-ai/<provider id>`. A native Host offers these flows when its optional `authorization` service is mounted. The stored sign-in authenticates its route beneath any `apiKeyEnv` override and refreshes itself under the store's cross-process lock; signing out deletes the stored record. The `openai-codex` route uses this app's separate Sign in with ChatGPT registration and accepts only that saved OAuth grant; it does not share Codex CLI credentials or accept API-key overrides. Its stable host ID is saved before opening the browser, and a client ID issued by the callback is saved before token exchange; interruption or cancellation retains those registration IDs for a later attempt. The OAuth grant and rotating refresh token remain in the `openai-codex` credential record, while registration metadata is not a configured provider or API key. A hand-declared route key outside the record grammar — a lowercase hyphenated identifier — cannot be signed into, because a record write for it refuses with `LlmError('UNSTORABLE_PROVIDER_ID')`; such a route authenticates through `apiKeyEnv` or ambient provider settings instead.

### Resolve the model catalog

`openai-codex` is the ChatGPT-plan subscription route. Its OAuth flow uses this app's SIWC registration and the same durable credential store as inference; it does not use Codex CLI credentials. The account's live `GET https://api.openai.com/v1/models` reply supplies visible slugs and display names, plus `context_window` when present; the catalog carries that value into model context metadata. Ordinary `stream()` calls send those slugs to the public Responses endpoint. A prepared Codex call also exposes `nativeResponses`, which maps system messages to developer, groups ungrouped tools under `harness`, and assigns that namespace only to replayed function/custom-tool calls without one, preserving existing namespace groups and call namespaces. The Engine captures this capability from the exact prepared call for external Responses operations. It sends complete projected requests to the same `https://api.openai.com/v1/responses` endpoint with the SIWC bearer and Harness attribution headers, then returns the raw HTTP response. Ordinary `stream()` and `nativeResponses.forward()` report quota headers and `codex.rate_limits` events under the request grant identity; native forwarding preserves response bytes. This transport rejects image input and reports output-token caps as unsupported. Login diagnostics include HTTP status and OAuth error codes, granted scope names, invalid credential field names, or jose verification codes and claims; they omit error descriptions and token values. Without a saved SIWC grant, the route does not advertise pi-ai's static Codex catalog. Context limits absent from the account reply, output caps, prices, and reasoning controls stay undisclosed rather than inheriting pi-ai's static Codex catalog. Other installed routes keep pi-ai's catalog behavior; [the model-selection upgrade guide](../../../../Docs/upgrade-guide/v0.1.5-rc.2/pi-ai-catalog/guide.md) explains restricted lists and the DeepSeek Flash ID. Replayed tool arguments use pi-ai's JSON object type without changing the durable replay format.

SIWC currently issues `name` and `email` claims but no `picture` claim. The Host shows an avatar only when a future ID token includes a valid HTTP(S) `picture` URL.

The [SIWC provider Agent Note](../../../../../.agents/notes/implemented/architecture/2026-10-08-codex-siwc-provider.md) documents the shared OAuth registration and credential owner. A real account login, live catalog refresh, and inference on both Responses routes still require credentialed validation.

A profile's `models` list replaces the route's installed catalog rather than extending it; each entry defaults its unset fields from the installed model of the same id, so narrowing a route to two models, correcting one capacity, or adding a model newer than the installed catalog are one-line edits. `modelOverrides` reshapes individual installed-catalog models without that cost — correct one model, keep the other thirty-seven — and is refused when set beside a `models` list, on a hand-declared route, or naming a model the catalog does not describe, because a silently unchanged model would be a typo someone hunts for later. `models[].tokenPrices` and `modelOverrides.<id>.tokenPrices` may store USD per million tokens. Specify `input` and `output`, optionally `cacheRead` and `cacheWrite`. Zero is a quoted rate and an omitted cache rate means no quote for that bucket.

### Run with reasoning and wire compatibility

`reasoningEfforts` declares a model's selectable thinking levels: each key is a level selectors offer, its value the spelling dispatch sends on the wire, so `max: ultra` renames a level for a gateway with its own vocabulary. Omitting the field keeps the installed catalog entry's capability; `false` declares a non-reasoning model. `compat` switches reshape the request for endpoints pi-ai cannot recognize — which role carries the system prompt, which field caps output, how a thinking level travels — configurable per route and per model. A model neither the entry nor the installed catalog sizes takes the route's `defaultContextWindow` and `defaultMaxTokens` fallbacks.

Reasoning models on generic custom Chat Completions endpoints send the system prompt as `developer` by default. Set `compat.supportsDeveloperRole: false` for gateways that require `system`. Known providers and recognized endpoint URLs use their own defaults.

For self-hosted Chat Completions endpoints, `thinkingTokenBudgetField` selects the reasoning-budget parameter, and `vllmPriority` sets an integer scheduler priority when the server enables priority scheduling. Template arguments accept `$var: thinking.budget`. `openai-responses` gateways can set `supportsMaxOutputTokens: false` to omit `max_output_tokens`. The ChatGPT-plan `openai-codex` route rejects unsupported controls such as output-token caps, temperature, prompt-cache retention, and WebSocket transport before dispatch.

The prepared call reports whether each requested `maxTokens` ceiling can be enforced for its resolved model and reasoning effort. The ChatGPT-plan route reports no output-cap support, so the shared LLM runtime rejects capped requests for that route.

### Change configuration at runtime

Profiles are re-read once per operation through the optional settings seam: the base and the user's `llm-pi-ai:` settings section merge per provider, so a user can add a route, override one field of a composition route, or point a route at another proxy, all effective on the next request with no restart. An invalid managed write is rejected before persistence. An invalid file edit leaves the last accepted routes active while the user repairs the document. The selected Provider publishes new routes and retry policies together after validating the changed profiles.

### Discover models from endpoints

The plugin answers "which models can this provider serve?" for a route a configuration surface is editing or drafting. A route the installed catalog ships is answered from that catalog with no network call, except `openai-codex`, whose account-scoped catalog is refreshed for `listModels` and fetched from `GET https://api.openai.com/v1/models` for configuration discovery with the same SIWC access token used for inference; only `models[]` entries with `visibility: "list"` are shown, using `slug` as the request id, `display_name` as its label, and `context_window` as context metadata when present. Other unlisted routes are interrogated over the wire: `openai-completions` and `openai-responses` use `GET {baseURL}/models` with bearer auth, while `anthropic-messages` uses native `GET /v1/models?limit=1000` semantics with `x-api-key` and `anthropic-version`. Network model-list requests use a 30-second deadline and honor cancellation. A named configured route supplies its stored credential and profile `headers` inside the Host, so deployment headers configured through `settings.yaml` or Native profile configuration reach model discovery without becoming discovery-request or Models-page fields; a key typed into the form still wins over the stored credential. The generic parser accepts either the standard `data` array or an enriched `models` map, normalizing each candidate's id, display name, capacities, and OpenRouter-compatible USD-per-token prices when disclosed. The reply is candidate metadata a surface may offer for adoption — nothing is stored, and `settings.yaml` remains the only thing that decides what a route serves.

### Catalog updates and historical estimates

This release installs pi-ai 1.8.0. The built-in chat catalog has 1,666 provider/model entries across 43 providers, with positive token rates for 1,538 entries. An empty model list uses the installed catalog. Existing Azure profiles under `azure-openai-responses` keep their route id and use the current Azure catalog. The SDK uses its canonical Azure identity on the wire so Responses tool-call ids replay consistently.

Context estimates use the installed price tier whose threshold is below the recorded prompt token count, including cache reads and writes. Saved per-model quotes take precedence. The [historical price data](src/retired-token-prices.ts) retains the last bundled rates for 298 entries absent from the current catalog. These entries support estimates for existing Sessions and stay out of the model picker. The data derives from the MIT-licensed pi-ai 1.0.0 package. [Upstream release](https://github.com/earendil-works/pi/releases/tag/v1.8.0) · [License](LICENSE.pi-ai-catalog.txt)

To regenerate the archive during an upgrade, obtain the old and new npm packages and verify their tarballs against the corresponding lockfile integrity values. For the 1.0.0 source, the SHA-512 integrity is `sha512-3/W1vdDaVtpeMd23ElvJC12HLA5yS/BGqqcXF+0SK082dN7cbgNcCwguTBRBC258Ke8SzSvUW1B75iAf8w8IxA==`. Extract the packages to separate directories with `tar -xzf <tarball> -C <directory>`. From the repository root, pass both extracted `models.generated.js` paths to the generator. It keeps prior archive entries that are still absent from the new catalog.

```sh
node --import tsx/esm rsh/Scripts/gen/gen-pi-ai-retired-token-prices.ts \
  old/package/dist/models.generated.js new/package/dist/models.generated.js
```

### Failures and recovery

A route pi-ai does not ship needs `api`, `baseURL`, and a non-empty `models` list; an unserviceable profile is refused where it is written, naming the route and model. Failures carry stable codes: a credential that cannot be used fails with `INVALID_CREDENTIAL` naming the route and reference, a route whose `apiKeyEnv` reference resolves to nothing fails with `MISSING_CREDENTIAL`, an unconfigured model fails with `UNKNOWN_MODEL`, and terminal provider failures distinguish `QUOTA` from transient `RATE_LIMIT`. `GenerateOptions.stop` is rejected with `UNSUPPORTED_OPTION` because pi-ai's common streaming UI cannot guarantee it across providers.

Settings writes strictly validate each new or changed provider after merging its composition and user layers. During namespace registration, stored catalog failures retain the namespace and provider rows, with the first available model diagnostic or route failure in `LlmConfigurableProvider.error`; unchanged failed providers do not block edits elsewhere. Serviceable models remain selectable, while unresolved models remain in the editable configuration and fail with `INVALID_CONFIG` before network I/O if requested directly. Repairing or deleting the offending configuration clears its diagnostic. Schema and self-contained profile errors still reject loading. Later external edits validate changed providers and retain the last accepted section on failure.

Changing `displayName`, `apiKeyEnv`, or `baseURL` without resolving the provider's model errors still rejects the save. For example, renaming an OpenRouter route whose model `111` needs an `api` cannot be saved on its own: repair or remove that model in the same editor draft, then save the complete provider configuration. Intermediate repairs remain in the draft until the whole provider validates; other providers can be saved independently.

-----

### Native installation

A valid browser callback receives a success page only after token and ID-token validation; exchange or validation failures receive generic text. Login closes the loopback listener and destroys its remaining connections before returning.

The `./native` entry publishes one selected Model Provider using the same PiAiAdapter, catalog, image serialization and credential helpers. It requires native credentials and launch environment services and optionally consumes attachments, Fs, settings, authorization, and the DeepSeek account Provider. When authorization is mounted, it registers the shared catalog login flows, including SIWC. A committed SIWC grant activates `openai-codex` from the account catalog; a committed `deepseek-account/default` grant activates the `deepseek-account` route with the account-owned `deepseek-flash` and `deepseek-v4-pro` models. Both routes appear in the model directory and configurable-provider list. Successful `openai-codex` Responses calls are checked for quota headers and `codex.rate_limits` events; the Host retains their snapshots in memory by grant issuer and subject. `accounts.usage()` returns `USAGE_PENDING` until a snapshot is observed, then returns the grant email, quota windows, optional credits and any plan reported by an event; snapshots do not survive a Host restart. If an account catalog request fails while the native host chooses an initial model, the authorization service logs the listener failure. The DeepSeek account token is resolved by its credential owner for the configured inference origin, and first-available account selection checks the current profile URL through that same owner. The route sends the token in `x-dsh-auth-token` and a Bearer `Authorization` header required by the Anthropic transport. When `deepseekAccount` is mounted, `accounts.list()` adds its profile state, `accounts.balance()` returns its CNY and USD wallets, and `accounts.signOut()` delegates local deletion and best-effort Platform logout. The Native consumer receives record updates from its selected `credentials` service. Updates for either supported account emit `accounts/changed`; record updates invalidate the adapter so the next catalog read uses the committed grant. During Host startup, account updates delivered while availability is being read are reconciled before model services are published, and settings are read again immediately before the non-replaying watch is installed. The native composition base is fixed at installation, and an installed settings Provider applies validated profile edits live; the Cordis entry resolves settings per request. Native composition resolution validates configured provider profiles, including Fetch header rules, before activation. Schema validation failures preserve their original Schemastery message for local diagnostics and attach a structured issue with a safe indexed path when one exists; dictionary keys use their position in the input. The SIWC callback waits at most ten minutes and closes on cancellation or timeout; token exchange, refresh, JWKS, and model-list requests use abortable 30-second deadlines. Metadata lookup and HTTP stream work use installation cancellation. Removal closes accepted iterators, drains their work, and waits for accepted credential refreshes to persist; transport close failures propagate only after credential resolutions and transports settle.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design behind the adapter; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The adapter is built on immutable snapshots and per-operation resolution. Each operation captures a whole snapshot — the profiles plus a `createModels()` collection holding the `Provider` each route built — before its first `await`, and a configuration change builds a new collection rather than mutating the one in use, so a request that started under one configuration never finishes under another. For ordinary routes, a route credential reference resolves through the harness seam and rides as the request's `apiKey` option, which pi-ai treats as the highest-priority auth override. The `openai-codex` subscription route instead obtains its SIWC grant through that collection's OAuth authority and rejects key, header, or endpoint overrides. The credential store holds login records and refresh rotations at `llm-pi-ai/<provider id>`, and the auth context answers ambient questions a provider asks while resolving. Both are stable across snapshots, so a configuration change rebuilds the collection without forgetting who is signed in.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Public adapter, Provider types and supported protocols |
| [`src/auth-core.ts`](src/auth-core.ts) | The credential store and ambient auth context over the harness credential plane |
| [`src/login-core.ts`](src/login-core.ts) | Authorization flows for the installed providers that ship a login |
| [`src/siwc.ts`](src/siwc.ts) | App-owned Sign in with ChatGPT OAuth registration, callback, verification, and refresh |
| [`src/native-responses.ts`](src/native-responses.ts) | Account-bound Native Codex Responses projection and raw HTTP transport |
| [`src/config.ts`](src/config.ts) | Profile schema, resolution, and serviceability checks |
| [`src/catalog.ts`](src/catalog.ts) | Installed-catalog integration and drift gates |
| [`src/configurable-providers.ts`](src/configurable-providers.ts) | Configurable provider directory projection |
| [`src/native.ts`](src/native.ts) | Native model, model-directory and model-settings Providers |
| [`src/provider.ts`](src/provider.ts) | The supported-protocol table and provider construction |
| [`src/context.ts`](src/context.ts) | Harness-to-pi-ai context conversion, image handling, replay restore |
| [`src/stream.ts`](src/stream.ts) | pi-ai event conversion into harness `StreamChunk` values |
| [`src/rate-limits.ts`](src/rate-limits.ts) | Parse and retain observed Codex subscription usage |
| [`src/replay.ts`](src/replay.ts) | Versioned `ReplayEnvelope` storage and validation |
| [`src/discovery.ts`](src/discovery.ts) | Endpoint interrogation for configuration surfaces |

### Registration and directory

The `openai-codex` route loads its account catalog on the first exact-model resolution in a fresh collection, so inference does not depend on a prior model-list request.

The plugin declares every installed catalog provider it can authenticate in the configurable-provider directory, joined with every route the current profiles declare, so configuration surfaces can offer the full catalog before any route exists. Active account credentials add their provider routes to the model directory; Codex models come from the signed-in account catalog, and DeepSeek account models come from the account route profile. Each entry carries `declared` — whether pi-ai ships nothing under that key — because only the adapter can distinguish a hand-declared route from a narrowed catalog route. Route registration is atomic: a candidate set that collides with another adapter leaves the previous routes serving. A bare mount with zero routes is the dormant posture: nothing registers until a settings section supplies profiles, and routes drop when it empties.

### Replay and vocabulary

Successful assistant responses store a versioned, lossless-JSON replay state beside the provider and model that produced them — response-level facts plus one per-block entry per streamed block. At request time, `LlmRuntime` passes replay state only when the same adapter instance owns both routes; the adapter validates it and restores native response ids, provider signatures, and optional `providerThinkingLevel` effort metadata, keeping absent effort metadata absent. Replay validates the requested model identity against the assistant source and separately restores an Anthropic response model when the provider resolved an alias or fallback. An unusable state degrades to provider-neutral content instead of failing the request. pi-ai tool-call arguments are parsed objects, so the adapter parses input and re-stringifies output to the harness raw-JSON convention; pi-ai in-stream error events map to terminal `finish` chunks.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the service contract to the twin adapter and the shared types.

- [dsh-llm service](../../../../Engine/llm/README.md) — the provider-neutral service this adapter registers on.
- [llm-deepseek adapter](../llm-deepseek/README.md) — the direct DeepSeek twin for the `deepseek-official` route.
- [LLM streaming subsystem](../../../../Docs/subsystems/llm-streaming.md) — the `StreamChunk` protocol and adapter contract.
- [llm-retry](../../../../Engine/llm/llm-retry/README.md) — the retry executor that applies each profile's `retryPolicy`.
- [Twin LLM adapters](../../../../../.agents/notes/implemented/architecture/2026-06-13-twin-llm-adapters.md) — why the DeepSeek route ships two structurally different adapters.
- [Provider profile definition](src/config.ts) — configuration fields and defaults.

-----

<a id="model-experience"></a>

The native `modelDirectory` uses this installation’s exact adapter and configured routes. Catalog failures are isolated per Provider, and an unadvertised model can still resolve through its actual route. `modelSettings.configurableProviders()` lists the configurable routes. `discover()` keeps a supplied `apiKey` scoped to the current call. Profile or `llm-pi-ai` credential-record changes emit `llm/adapters-updated`. The installed DeepSeek catalog contains `deepseek-flash` and `deepseek-v4-pro`. Removal drains accepted lookups, credential resolutions and Native Responses transports before releasing the adapter; a transport close failure is reported after both work groups settle.

## Model Experience

### Provider request through pi-ai

#### What the model sees

The selected catalog model receives one system prompt (`GenerateOptions.system`, otherwise the text of a leading `system` history message; a leading system message with empty text sends none), the remaining history, tools, and sampling fields supported by pi-ai's common streaming API. Each retained image is preceded by text naming its complete attachment id and actual request dimensions. When the current execution filesystem maps the attachment provider's host object, the text also carries a read-only normalized-object path and warns that normalization or request projection may have resized or re-encoded the upload. When accumulated base64 image payload exceeds the route's `maxRequestImageBytes`, each offloaded image keeps its own identity and currently resolved access in replacement text. Offloaded normalized attachments are not read or transformed. Provider-native replay metadata is restored only when the adapter validates it for the historical content.

#### Token effect

Provider tokenization governs exact input. Retained images add the stable attachment and coordinate descriptor; the offload placeholder replaces an omitted image's visual tokens. Replay metadata may let a native API reuse provider-side state.

#### KV Cache effect

Conversion preserves logical request order, while image handles and offload placeholders add model-visible text. A changed execution-world path rewrites a historical handle and can prevent reuse from that image even when attachment identity and request bytes stay stable. Changing adapter instance, provider, model, or another upstream token has the same suffix effect. Crossing the image bound replaces an earlier image with placeholder text, so reuse ends at that message until the offloaded prefix stabilizes.

### Provider response

#### What the model sees

pi-ai events become harness reasoning, text, tool-call, usage, and finish chunks. The adapter passes parsed tool arguments to the harness as raw JSON strings.

#### Token effect

Generated content affects later inputs only after the loop records it. pi-ai folds reasoning tokens into output usage when the provider does not report them separately, and preserves its exact `totalTokens` value unchanged. For Chat Completions, the adapter emits a usage chunk only when the response stream reports a usage object. A reported zero is carried into the Session as zero.

#### KV Cache effect

Recorded response content appends to the next request and does not invalidate its earlier reusable prefix. Unrecorded transport metadata and usage accounting do not affect cache identity.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define where the adapter stops and future work begins. They are current package constraints, not a general pi-ai comparison or a task backlog.

- **`maxRequestImageBytes` counts base64 image payload only** — text, tools, descriptors, and JSON structure ride outside the bound, so it must sit below the gateway's request-body cap with headroom. Offload is a deterministic request projection and is not recorded as a session event.
- **An authorization attempt lives only in the process that started it** — reloading the page mid-login abandons that attempt. The SIWC registration IDs remain durable across attempts, while signing out deletes only the stored grant record and does not tell the issuer.
- **Provider-native discovery answers through this plugin's ambient context** — a route naming no credential defers to the catalog provider's own resolution, which asks for environment values (`AZURE_OPENAI_API_KEY`, `AWS_PROFILE`, and each provider's own set) and for local credential files. Both questions are answered here: the credential seam is consulted before the process environment, and file existence is checked against the host process's filesystem with `~` expanded. What it cannot do is *read* a credential file's contents — a provider that parses `~/.aws/credentials` itself does so directly, outside the seam.
- **Settings can add or override routes, not remove composition routes** — the user layer merges over the composition base, so deleting a profile-provided provider is a composition change.
- **The layered merge has no delete for dict keys** — a `reasoningEfforts` level, `modelOverrides` entry, or `compat` field the base declares can be overridden but not removed by the user layer.
- **`headers` can carry a credential the redactor never sees** — profile resolution rejects names and values Fetch cannot represent, but the dict remains plain strings; store credentials as `apiKeyEnv` references.
- **Static route catalogs do not refresh themselves** — most catalogs are what `settings.yaml` and the installed provider describe; the ChatGPT-plan route is the exception and refreshes its account catalog when a consumer asks for models.
- **Real SIWC account behavior is not yet credential-validated** — composition fixtures cover the public catalog and Responses request wiring, but login, account-specific model visibility, and user inference still need a real signed-in account.
- **Anthropic discovery reads at most 1,000 models** — the request uses the API's maximum page size but does not traverse `has_more`; entries beyond the first page must be added by hand.
- **One wire protocol per route** — a mixed-protocol catalog route cannot host a model of the other protocol; splitting the provider across two route keys is the workaround.
- **A modality declaration is not verified** — a model declaring `image` its gateway does not serve is refused by the provider after prompt admission. The durable image remains in history and the same misdeclared model can fail again; switching to a text-only model remains possible because the shared LLM runtime projects image references into stable text for that request.
- **An unauthenticated route depends on its protocol** — a route naming no credential resolves as configured-but-keyless, but pi-ai's OpenAI-compatible implementation still requires an API key or an `Authorization` header, so a keyless local server needs a placeholder credential referenced by `apiKeyEnv` or an `Authorization` entry in `headers`.
- **`GenerateOptions.stop` is unsupported** — pi-ai's common stream options cannot guarantee stop-sequence behavior across providers.
- **Only a leading in-history `system` message becomes pi-ai's `systemPrompt`** — pi-ai has one system slot, so a later `system` message, or a leading one when `GenerateOptions.system` is also set, folds into a `user` message at its position; provider-specific placement of the prompt follows pi-ai rather than a harness-owned wire override. Images in system or assistant history, including the leading system message, fail with `UNSUPPORTED_CONTENT` on both conversion paths.
- **Provider HTTP status is unavailable** — pi-ai error events do not expose a stable HTTP status across providers.
- **Retry policy is provider-owned, not an SDK retry** — pi-ai SDK retries stay disabled so durable agent steps and `llm/retry` events own every visible attempt, and direct adapter stream calls remain single-attempt.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The offered protocol set is deliberately narrower than pi-ai's full API set. Bedrock, Vertex, and Azure authentication remain outside the key, endpoint, and header profile contract. The ChatGPT-plan route uses this app's SIWC grant and public Responses endpoint; its unsupported profile overrides are rejected.
- The `compat` switch set is pinned to pi-ai's compat types by drift gates; an upstream upgrade that adds a field, gives a further protocol a compat type, or widens a value union fails the build until someone classifies it.

</details>

**Runtime invariant:** No companion is published. This package exposes no independent event sequence or mutable data relation beyond contracts enforced at its owning seam.
