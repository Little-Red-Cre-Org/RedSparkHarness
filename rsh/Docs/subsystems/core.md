# Core

English | [中文](core.zh.md)

[Native Agent](../../Engine/core/native-agent/README.md) owns live Agent identity. [Native Headless](../../Engine/core/native-headless/README.md) implements root and delegated turns. All supported Programs install their selected services through the [Native runtime](../../Core/runtime-diagnostics/native-runtime/README.md).

<a id="the-agent-handle"></a>
## Agent and Session ownership

An active Agent defines contribution visibility. The [Session execution Provider](../../Engine/core/native-session-execution/README.md) exposes the exact Agent and Session through `activeSessions`; the Program owns the writer and publishes exact-root admission, maintenance, cancellation, and fork operations through `rootExecution`.

<a id="native-session-execution-policy"></a>
## Native Session execution policy

Policy on a Session records which route may execute it and the bounds that route must enforce. Headless validates a released policy before admitting the next model operation. The [execution policy](../../Engine/core/native-session-execution/src/execution-policy.ts) owns the durable payload; the [Session subsystem](session.md) describes replay.

## Extension points

The [prompt registry](system-prompt.md) assembles model-facing context. The [tool registry](tools.md) selects contributions and execution policy. The [model executor](../../Engine/core/native-model-execution/README.md) settles provider streams; the Program records model-visible inputs and outputs through its selected Session writer.

<a id="initiating-agent"></a>

<a id="interception-decisions"></a>
## Scoped execution

The Program supplies the exact executing Agent to tools and policy hooks. Tool and step admission contracts publish their outcomes before dispatch.

<a id="branded-ids"></a>
## Branded identifiers

Cross-package identifiers use the shared [brand package](../../Core/util/brand/README.md).
