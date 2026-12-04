# 用户命令

[English](commands.md) | 中文

[`dsh-commands`](../../Modules/Official/interaction/commands) 提供的用户命令注册表服务。交互式适配器用它发现插件拥有的命令，并针对确切的 agent（智能体）直接执行这些命令，而不创建模型消息。[命令 Agent Note](../../../.agents/notes/implemented/feature/2026-07-19-plugin-command-registration.zh.md) 负责分发与生命周期的决策依据；[包 README](../../Modules/Official/interaction/commands/README.zh.md) 负责组合方式与限制。

来源：[`index.ts`](../../Modules/Official/interaction/commands/src/native.ts)、[共享声明](../../Modules/Official/interaction/commands/src/facts.ts)与[解析器](../../Modules/Official/interaction/commands/src/parse.ts)。

## 输入元数据

该服务公开一个可选的非结构化输入描述符：提示文本加附件接受标志。命令的可用性由插件组合决定：每个消费注册表的适配器都会看到全部生效定义。

```ts type-equiv
/** Immutable metadata for a command's optional unstructured input. */
interface CommandInputDescriptor {
  /** Placeholder shown before the user supplies free-form input. */
  readonly hint: string
  /**
   * Whether composer attachments may accompany an invocation. Absent or
   * false = the executor rejects an invocation carrying attachments and capable
   * composers refuse the submission before dispatch. A declaring command's
   * handler receives the admitted durable blocks and owns every further
   * grammar decision, including rejecting sub-commands that cannot use them.
   */
  readonly attachments?: boolean
}
```

## 定义

`NativeCommandDefinition` 是由插件编写的注册定义。注册表会验证并冻结一份与原始注册对象脱离的生效定义。

```ts type-equiv
/** Scoped command definition; the handler never implicitly sends input to a model. */
interface NativeCommandDefinition extends CommandDescriptor {
  readonly recordInput?: boolean
  /**
   * Run one directly admitted human command.
   * @param invocation - exact owner and durable invocation identity.
   * @returns direct UI outcome, after domain effects finish.
   */
  handler(invocation: NativeCommandInvocation): Promise<CommandResult> | CommandResult
}
```

## 调用与结果

取消由适配器负责，适配器会传入确切的目标 agent。`rawInput` 紧接在解析后的名称之后，并保留适配器传入的分隔符与后缀。结果会直接呈现给 UI，而不是工具结果或会话事件。

```ts type-equiv
/** Handler input admitted only through the Program's explicit human command entry. */
interface NativeCommandInvocation {
  readonly commandId: CommandId
  readonly agent: NativeAgent
  readonly owner: NativeActiveSessionOwner
  readonly rawInput: string
  /** Blocks already admitted by the Program's selected attachment service. */
  readonly attachments: readonly (ImageBlock | FileBlock)[]
  readonly signal: AbortSignal
}
```

```ts type-equiv
/** Expected command outcome rendered directly by the dispatching UI. */
type CommandResult =
  | {
    readonly kind: 'success'
    readonly text?: string
    /** Earlier authoritative domain event that owns a richer presentation. */
    readonly sourceEventSeq?: SessionSeq
  }
  | { readonly kind: 'error'; readonly text: string }
```

`sourceEventSeq` 是可选字段，且只用于成功结果。存在时，它指向接收会话日志中更早的一条非命令事件；`command/done` 会持久化同一引用，让客户端能够将命令生命周期与该领域投影合并，而无须解析 `text` 或依赖相邻行。

## 发现与解析视图

作用域解析后，适配器会获得不含处理器的不可变描述符。`parseCommand()` 在注册表解析前返回 `ParsedCommand`；语法有效的输入仍可能指向不可用的命令。

```ts type-equiv
/** Handler-free immutable command view returned to UI adapters. */
interface CommandDescriptor {
  /** Stable plugin-owned identity; absent for definitions without identity-based client behavior. */
  readonly definitionId?: CommandDefinitionId
  /** Lowercase command name without the leading slash. */
  readonly name: string
  /** Human-readable summary used in discovery UI. */
  readonly description: string
  /** Optional free-form input hint advertised to capable clients. */
  readonly input?: CommandInputDescriptor
}
```

```ts type-equiv
/** Syntactically valid slash command before registry resolution. */
interface ParsedCommand {
  /** Lowercase command name without the leading slash. */
  readonly name: string
  /** Exact text following the command name. */
  readonly rawInput: string
}
```

## 会话记录

命令在处理器执行前提交并持久化 `command/run`，完成后提交配对的 `command/done`。诊断插件检查重复标识、没有待完成调用的结果以及不属于此前领域事件的引用。进程中断可能留下只有 `command/run` 的记录，读取时继续接受该前缀。
