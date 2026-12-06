# RedSpark Harness Architecture

English | [中文](architecture.zh.md)

The [Native Host](../Core/runtime-diagnostics/native-runtime/README.md) installs the plugins selected by a profile. Installations declare their required and provided services, scopes, and release callbacks.

## Native runtime

The Host owns installation order, scope visibility, admitted operations, and teardown. Plugins register contributions through the selected service and tie each disposer to their installation or Agent lifetime.

## Package ownership

[Core, Engine, Modules, and Programs](../README.md#package-groups) own infrastructure, Agent execution and durable data, capability implementations, and application composition respectively. Engine uses published Definitions from Modules. A Module that combines a Definition with an installation identifies its shared exports with `dsh.runtime.definitionExports`. [The production source check](../Scripts/verify-source-import-graph.ts) resolves the Host and Client compiler graphs and checks actual workspace dependencies, including type imports.

## Profiles and overlays

A named profile selects the installations under the Harness home. Its `rsh.profile.json` declares scopes and installation rows. Each `--patch` applies a JSON overlay in command-line order, replacing a row’s complete config or adding a row by installation id.

`native-web` can set `dsh.profile.configReload: live` to watch its Host profile and explicit JSON overlays. Headless, SDK, ACP and terminal profiles load configuration at startup. Run `dsh --profile native-web --dump-config` to inspect the effective installation rows. The [CLI profile reference](../Programs/CLI/README.md#profiles) defines composition and configuration.

## Application launch

Every supported Node application starts at the `dsh` CLI with a named profile. The shipped applications are `dsh --profile native-web`, `dsh --profile headless`, `dsh --profile sdk`, and `dsh --profile acp`; the browser-only `web` name and `dsh web` alias fail with a migration pointer. The TypeScript SDK resolves its same-version `dsh` dependency and selects `sdk`; custom plugin composition remains a profile plus ordered patch files, not another executable or inline application tree. The launcher refuses the name `sdk-minimal`; use `--profile sdk`. Existing directories are not rewritten.

Vendored CLIs, build-only and test-only executables, and direct in-process plugin mounting are not Harness application launchers. [`verify-application-entrypoints`](../Scripts/verify-application-entrypoints.ts) keeps every package bin, executable source, and root demo in an explicit class and rejects a Node application path that bypasses `dsh`.

The Python SDK follows the same application architecture. Its runtime wheel packages the normal `dsh` CLI as `redspark-harness-sdk-runtime-<platform>-<arch>`, and the client launches `dsh --profile sdk` with an explicit Harness home by default. The minimal example also selects `sdk`. Python exposes profile selection and ordered patch files rather than a complete Cordis tree; persistent external plugins are installed into the profile with the package manager. The removed private direct-config carrier has no compatibility bin or fallback parser.

## Desktop application

The [Electron desktop application](../Programs/Desktop/README.md) carries its exact dsh production runtime in signed application resources. The reserved `$RSH_HOME/profiles/desktop` contains external plugins and links to host-owned packages; compatible upgrades retain plugin files and refresh these links without installing core dependencies. CLI profiles share supported product data under `$RSH_HOME`, while executable packages, plugin activation, lockfiles, and package-manager state remain separate.

Electron starts the private Desktop Host package under its bundled upstream Node.js process; that package loads the bundled dsh backend and matching client graph together with enabled profile plugins. Unary RPC, Remote streams, and version-matched client assets cross versioned framed byte pipes with Node IPC reserved for lifecycle control, then reach the renderer through the secure `dsh-app://` protocol; the desktop composition opens no Web server or loopback port. Only shell-owned UI can run plugin transactions through the bundled pnpm and its private `$RSH_HOME/desktop/pnpm/store`.

## Core packages

| Package | Responsibility |
|---|---|
| [Native Agent](../Engine/core/native-agent/README.md) | Live Agent identity and scoped ownership |
| [Session](subsystems/session.md) | Append-only facts and derived model history |
| [Native Session execution](../Engine/core/native-session-execution/README.md) | Exact active Session ownership and Program execution operations |
| [Native Headless](../Engine/core/native-headless/README.md) | Root and delegated turn execution |
| [Native prompt](subsystems/system-prompt.md) | Model-facing sections and runtime context |
| [Native tools](subsystems/tools.md) | Scoped tool contributions and execution policy |
| [Native model execution](../Engine/core/native-model-execution/README.md) | Provider streams and model attempt settlement |

## Events

[Session events](subsystems/session.md) record durable facts. [Native runtime events](event-producer-consumer.md) coordinate live plugins. A plugin publishes and subscribes through the selected Host scope.

<a id="turn-flow"></a>
## Turn flow

A **step** is one model request and the tools it calls. The Program owns the inbox and records the turn and step lifecycle.

Before dispatch, [Headless](../Engine/core/native-headless/README.md) resolves the selected model route, captures visible tool schemas, prepares instructions and context, and applies step admission. It persists the accepted request state before deriving and dispatching the model request. The [model executor](../Engine/core/native-model-execution/README.md) returns streamed responses and failure facts to the Program. Tool calls run through the [execution pipeline](tool-execution-pipeline.md). The writer flushes settlement before the Program reports completion.

A new Session appends required-on-read `native-turn/executor` in the same batch as its first `turn/start` after the current platform addon loads. That fact selects the in-process Rust controller, which admits each step and yields sampling, exact tool settlement, compaction, and stop. Headless still streams the model, runs tools and approvals, and is the only Session writer. A Session whose own events already contain a turn without the fact stays on the TypeScript loop. A new Session or a recorded Rust fact refuses before the prompt is admitted when this platform's addon cannot load, and that new Session records no fact. Published Linux payloads link glibc 2.28. The release matrix supplies `linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, and `win32-x64` under `native/<platform>-<arch>/turn-control.node`, with the Apache-2.0 `LICENSE` and upstream `NOTICE`. This checkout verified the Linux x64 payload.

The [sequence diagram](agent-lifecycle.md) shows the ordering of durable writes and model and tool operations.

## Session log

The log is the source of model-visible history. Extend `SessionEventMap` whenever an admitted fact must survive replay. [Session projections](../Engine/session/session-projection/README.md) fold exact event cuts into typed state and client values. The [format reference](session-format-status.md) defines released generations and their migration rules.

## Capability seams

A **seam** is a swappable capability with three roles: a **Service Definition** declaring the interface, a **Service Provider** implementing it, and a **Consumer** using it, commonly a model-facing tool. A package may combine roles, but one role alone is not a seam; adding a capability means designing all three ([capability graph](capability-seams.md)).

Seams are why one provider swap changes the whole product. Filesystem and subprocess providers share one execution world, so pointing them at a remote sandbox moves Bash, PTY, and LSP with them, with no provider forks. [Subagent providers](subsystems/subagent.md) vary just as widely behind one interface, from a fresh child agent to a delegated turn in another product.

[Experimental Agent Teams](subsystems/agent-team.md) is a published opt-in coordination seam provided as `agentTeams` on the Native runtime, with a durable roster, task board, and mailbox layered over continuable subagents.

## Where new behavior goes

| Change | Extension point |
|---|---|
| Add a model provider | [Native model adapter](cookbook/adding-an-llm-adapter.md) |
| Add a model-facing tool | [Native tool contribution](cookbook/adding-a-tool.md) |
| Select capabilities per Session | [Agent preset](../Engine/preset/agent-presets/README.md) |
| Add shell or terminal execution | [Shell and terminal Providers](subsystems/shell.md) |
| Add a human command | [Command registry](subsystems/commands.md) |
| Start a Session from a webhook | [Authenticated webhook rules](subsystems/webhook.md) |
| Add model-facing context | [Prompt and request context](subsystems/system-prompt.md) |
| Store Session history | [Session persistence Definition](subsystems/persistence.md) |
| Add a Chat node | [Conversation node and renderer](subsystems/conversation.md) |
