# Subagent

[English](subagent.md) | 中文

Agent 通过 [Native Subagent Definition](../../Engine/subagent/native-subagent/README.zh.md) 将任务委派给全新子级或继承会话历史的子级。[委派工具](../../Engine/subagent/tool-subagent/README.zh.md) 提交子级请求。Program 选择执行方式、持有子级 Session 写入器，并向 [`list_agents`](../../Engine/subagent/native-tool-subagent-list-agents/README.zh.md) 提供持久化后代。[控制工具](../../Engine/subagent/tool-subagent-control/README.zh.md) 可以发送后续消息或中断活动子级。

## 原生外部驱动

Native Host 可为一次性子任务选择一个外部产品驱动。适配器接收一个分离 DTO，其中绑定精确活跃父 Session 与调用根 Session 的 id 和 owner epoch；Program 与 Native Provider 保留 Agent、Session 和 writer 权威。驱动通过 `start()` 报告就绪，通过 `result` 报告终止输出，通过 `dispose()` 确认完整子任务进程范围已经静止。使用 Responses 的驱动可消费 Engine 所有的 `request.model` 能力：准入发生在 `subagent/external-start` 刷新后，最多预留 `maxSteps` 次实际出站尝试（包括重试），并在转发或交付前记录完整模型请求和结果。捕获工具目录只会从已记录的响应投影出一次性 grant；Engine 会在执行捕获的 Native 接受前持久化每次调用和完整工具结果，再持久化返回的 settlement 后才将其交还产品。settlement 刷新后，捕获的 Headless 附件服务会读取已接受图片引用对应的已验证字节，capture dispose 会排空这些读取。整批 settlement 完成前会阻止后续推理，或在 `concludesTurn` 后结束推理。Official Codex gateway 使用 Engine 从确切预备 Provider 代际捕获的 Responses transport；缺少 Provider transport 或无法执行父级 `maxTokens` 上限时，会在 child 启动前拒绝。嵌套调用继承进程内代际能力：路由匹配时复用预备 handle，provider/model 明确变化时只为 child 预备一个新 handle，且不改变 parent。`llm-pi-ai` 的 SIWC Provider 会在预备代际公开 `nativeResponses`。单独选择的 Claude Code driver 是不透明的兼容路径：它不消费 `request.model` 或 Native tool grant，SDK 自行处理内部模型请求和产品工具，父 Session 仅记录子任务生命周期与最终文本。它的受限 Native 入口会在启动前拒绝不支持的父级字段；详见 [Claude Code 包契约](../../Modules/Official/subagent/subagent-claude-code/README.zh.md)。没有选择外部 driver 的 Native composition 会使用其选定的进程派生路径。外部驱动的后台运行仍不受支持。确定性的 TypeScript 与 Python SDK 场景已验证全部六种 `subagent/external-operation` variant 的投影，以及 Native Session 的进程冷恢复；端到端 Native Codex 产品执行仍未验证。详见 [native 包契约](../../Engine/subagent/native-subagent/README.zh.md)、[所有权决策](../../../.agents/notes/implemented/architecture/2026-10-08-native-external-subagent-driver.zh.md)和[操作 broker 决策](../../../.agents/notes/implemented/architecture/2026-10-10-native-external-operation-broker.zh.md)。

### SDK 事件投影

[SDK Runtime 包](../../Engine/subagent/sdk-runtime/README.zh.md) 会从 [native-subagent](../../Engine/subagent/native-subagent/README.zh.md) 重导出 canonical `NativeExternalOperationEvent` union；六种 payload variant 由该包拥有。SDK Runtime 将 `NativeExternalOperationSessionEvent` 定义为 required-on-read `SessionEvent<'subagent/external-operation'>` envelope，TypeScript [Client](../../Programs/SDK/packages/client/README.zh.md) 则重导出这两个类型。

```ts type-equiv
/** One durable Native external-operation fact projected without field changes. */
type NativeExternalOperationSessionEvent = SessionEvent<'subagent/external-operation'>
```

```ts type-equiv
/** Detached input to one external child. It has no Agent, Session, Cordis Context, or writer. */
interface NativeExternalSubagentRequest {
  /** Identity minted by Native and persisted with this child's parent-owned lineage. */
  readonly id: NativeExternalSubagentId
  /** Exact live Native parent and invocation root selected during admission. */
  readonly parentSessionId: SessionId
  readonly rootSessionId: SessionId
  /** Private per-owner epochs distinguish replacements that reuse a Session id. */
  readonly parentEpoch: string
  readonly rootEpoch: string
  /** Current persisted delegation depth and configured child ceiling. */
  readonly parentDepth: number
  readonly maxDepth: number
  /** Parent-derived execution ceilings; the adapter may reduce but never raise them. */
  readonly limits: { readonly maxSteps: number; readonly maxTokens?: number }
  /** Capabilities resolved from the exact initiating parent Session. */
  readonly authority: NativeSessionDelegationAuthority
  /** Task label and exact Program-selected workspace. */
  readonly label: string
  readonly cwd: string
  /** Detached authored task only; parent conversation history is not transferred. */
  readonly prompt: readonly ContentBlock[]
  /** Engine-resolved route and explicit deployment overrides, never selected by the remote child. */
  readonly route: {
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: ReasoningEffortId
    readonly overrides: NativeExternalSubagentRouteOverrides
  }
  /** Engine-owned per-operation model admission and transcript writer callbacks. */
  readonly model: NativeExternalSubagentModelOperations
  /** Borrowed transport for a Responses product; the Engine alone closes it after product disposal and request drains. */
  readonly responses?: NativeResponsesTransport
  /** Already-resolved child restrictions from the Native deployment. */
  readonly persona?: string
  readonly toolFilter?: NativeToolRestriction
  readonly outputSchema?: ObjectJsonSchema
  /** Parent approval for the builtin writer, when the exact parent grant and sandbox allow it. */
  readonly approval?: NativeExternalSubagentApprovalRelay
}
```

```ts type-equiv
/** Terminal data returned by the external product after its real child has settled. */
interface NativeExternalSubagentOutcome {
  /** Final child output reported by the selected product. */
  readonly output: readonly ContentBlock[]
  /** Schema-valid product value when the request carries an output schema. */
  readonly structured?: unknown
  /**
   * Product-authored failure detail for a non-completed result. Products keep this
   * text free of tool inputs, file contents, environment values, credentials, and raw
   * protocol payloads. The engine limits it to 4096 UTF-8 bytes and omits it for a
   * completed result. Consumers present it separately from {@link output}.
   */
  readonly diagnostic?: string
  /** Product terminal reason after child execution settles. */
  readonly stopReason: NativeSubagentStopReason
}
```

```ts type-equiv
/** Product-owned run returned only after its actual readiness handshake. */
interface NativeExternalSubagentRun {
  /** Product-owned session/thread identity established by that handshake. */
  readonly remoteId: string
  /** Settle with the product terminal result or cancellation after the owned range stops. */
  readonly result: Promise<NativeExternalSubagentOutcome>
  /** Cancel if needed and resolve only after the complete owned process range is quiescent. */
  dispose(): Promise<void>
}
```

```ts type-equiv
/** Trusted product adapter mounted as a Native Module for one selected provider name. */
interface NativeExternalSubagentDriver {
  /** Exact name configured by the selected Native Subagent Provider. */
  readonly name: string
  /** Responses drivers receive a transport from the exact prepared Provider generation or fail before child startup. */
  readonly modelProtocol?: 'responses'
  /** Supported explicit route overrides; an unsupported field is rejected before launch. */
  readonly routeFields: readonly NativeExternalSubagentRouteField[]
  /** Optional request features that this product actually enforces. */
  readonly capabilities: {
    /** Whether the product applies the resolved persona. */
    readonly persona: boolean
    /** Whether the product applies the resolved tool filter. */
    readonly toolFilter: boolean
    /** Whether the product validates and returns the requested structured output. */
    readonly outputSchema: boolean
    /** Whether the product transports one-shot approval requests to the exact parent. */
    readonly approvalRelay?: boolean
  }
  /** Start the selected product child and return only after a genuine readiness handshake.
   * @param request - detached, resolved child input.
   * @param signal - Native cancellation for this child.
   * @returns the product-owned child after its readiness handshake.
   */
  start(request: NativeExternalSubagentRequest, signal: AbortSignal): Promise<NativeExternalSubagentRun>
}
```

### ACP policy 元数据

`@redspark/rsh-acp-protocol` 在 `com.deepseek.ai/dsh-native-subagent` 下定义版本 1 的 `_meta` 值。Client initialize metadata 声明是否支持权限中继；server metadata 报告 `maxSteps`、`maxTokens` 和支持的权限模式。Session policy 必须包含正安全整数 `maxSteps`、可选的正安全整数 `maxTokens`，以及 `permissionMode: 'deny' | 'parent-relay'`。Reader 会拒绝未知扩展字段和不支持的版本。本库只校验并编码 ACP metadata；消费它的 Program 会将已接受的 policy 转换为 Engine 持久化的 `execution/policy` 事件，并负责传输与强制执行。

```ts type-equiv
/** Permission behavior requested for a child Session over ACP. */
type NativeAcpSubagentPermissionMode = 'deny' | 'parent-relay'
```

```ts type-equiv
/** Session ceilings and permission mode accepted through ACP metadata. */
interface NativeAcpSubagentPolicy {
  readonly version: typeof NATIVE_ACP_SUBAGENT_PROTOCOL_VERSION
  readonly maxSteps: number
  readonly maxTokens?: number
  readonly permissionMode: NativeAcpSubagentPermissionMode
}
```

```ts type-equiv
/** Capabilities a Native ACP client advertises during initialize. */
interface NativeAcpSubagentClientCapabilities {
  /** Whether the client can relay permission requests to its owning Session. */
  readonly permissionRelay: boolean
}
```

```ts type-equiv
/** Capabilities a Native ACP server advertises during initialize. */
interface NativeAcpSubagentServerCapabilities {
  /** Whether permission requests carry exact Native Session, approval, tool and call identities. */
  readonly permissionRequestIdentity: true
  /** Whether the server enforces maxSteps on each accepted turn and retains it across Session restore and fork. */
  readonly maxSteps: true
  /** Whether the server validates output-token ceilings against the selected route and refuses unsupported limits. */
  readonly maxTokens: true
  /** Permission modes implemented by this server. */
  readonly permissionModes: readonly NativeAcpSubagentPermissionMode[]
}
```

## Native ACP 子进程运行时

Official [ACP child 适配器](../../Modules/Official/subagent/acp-child/README.zh.md)使用 Native 外部子 agent driver API。该包声明 `NativeAcpChildRuntime*` Service Definition，CLI 则提供固定子进程 launcher。此 ACP 路由是不透明的：它不使用 `request.model` 或 `responses`，也不发布六类 `subagent/external-operation` broker 事实。该包 README 说明路由协商、权限中继、文件 policy 与进程清理。

```ts type-equiv
/** Exact selected child route and policy passed to the fixed CLI launcher. */
interface NativeAcpChildRuntimeRequest {
  /** Exact live parent Session whose authority bounds the child. */
  readonly parentSessionId: SessionId
  /** Workspace selected by the parent Session. */
  readonly cwd: string
  /** Selected child provider route. */
  readonly provider: string
  /** Selected child model id. */
  readonly model: string
  /** Selected child reasoning effort, when one is configured. */
  readonly reasoningEffort?: ReasoningEffortId
  /** Non-secret provider configuration needed to reproduce the selected route. */
  readonly providerProfile: Readonly<Record<string, unknown>>
  /** Only the selected route credential, under its configured environment name. */
  readonly environment: Readonly<Record<string, string>>
  /** Fixed child-profile instruction; the parent conversation prompt is never copied here. */
  readonly systemPrompt: string
  /** Accepted maximum model steps per child turn. */
  readonly maxSteps: number
  /** Optional accepted output-token ceiling per model request. */
  readonly maxTokens?: number
  /** Permission mode negotiated with the child Native ACP server. */
  readonly permissionMode: 'deny' | 'parent-relay'
  /** Native builtin tools admitted by the exact parent authority. */
  readonly builtinTools: readonly ('read_file' | 'write_file')[]
  /** Complete allowed-tool list for the fixed child profile. */
  readonly allowedTools: readonly string[]
  /** Exact workspace root for Native file writes, only when parent write authority permits them. */
  readonly workspaceWriteRoot?: string
  /** Exact parent execution policy; launchers may enforce a stricter policy. */
  readonly parentPolicy: SandboxExecutionPolicy
}
```

```ts type-equiv
/** Started, managed Native ACP process and its private RSH_HOME cleanup. */
interface NativeAcpChildRuntime {
  /** Whole-range-owned child and ACP stdio streams. */
  readonly child: ChildConnectionHandle
  /** File-effect enforcement reported by the selected sandbox backend. */
  readonly enforcement: SandboxEnforcement
  /** Close stdin and settle the complete managed process range. */
  shutdown(): Promise<void>
  /** Confirm shutdown, then remove the launcher's private RSH_HOME. */
  dispose(): Promise<void>
}
```

```ts type-equiv
/** CLI-owned launcher for the fixed, same-version Native ACP profile. */
interface NativeAcpChildRuntimeLauncher {
  /**
   * Start one exact ACP profile under a policy derived from the parent Session.
   * @param request - selected route, limits, tools, credential and owner policy.
   * @param signal - cancellation for startup and process lifetime.
   * @returns a managed process; its private home is removed only after caller teardown.
   */
  launch(request: NativeAcpChildRuntimeRequest, signal: AbortSignal): Promise<NativeAcpChildRuntime>
}
```


## 子级 Session 的延续

Program 通过持久化的 Session 父子关系发现子级，并在 `subagent/descriptor` 中记录路由和模式。共享的 [Subagent 协议](../../Engine/subagent/subagent-protocol/README.zh.md) 在读取已发行日志时识别历史事件 `subagent/catalog`。可继续的子级通过已存储的描述符和事件日志恢复。作为后台任务委派的单次子级通过选定的 Native 路由执行，并可独立于父级 turn 结束。
