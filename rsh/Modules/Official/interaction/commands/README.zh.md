---
description: "交互式 UI 的面向用户斜杠命令注册表：插件拥有的命令直接针对 agent（智能体）执行，不产生模型消息；供组合或扩展命令面的用户与维护者阅读。"
kind: "package-reference"
---

# @redspark/rsh-commands

[English](README.md) | 中文

## 概述

`dsh-commands` 让用户能在交互式 Harness UI 中运行 `/command [input]` 操作，且不会把命令或结果变成模型消息。命令可以展示输入提示、接受附件，并只针对一个 agent 生效，同时为其他 agent 保留同名的全局命令。每次通过准入的执行都会记录到接收 agent 的会话日志中，UI 则在模型历史之外渲染结算结果。它适合为 `dsh` CLI（命令行界面）或 Web 客户端提供直接面向用户的控制；无 UI 的演示与 ACP（Agent Client Protocol）自动化不提供此命令面。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当交互式 UI 希望用户用斜杠命令而非模型提示词驱动 agent 侧行为时，组合此服务。无 UI 的演示主干和 ACP 自动化不提供命令适配器，也不需要它。

### 注册与分派

Native 插件声明依赖 `commands`，通过 `context.require('commands').register(definition, context.scope)` 注册命令，并用 `context.effect` 持有注销函数。命令名称在一个作用域内唯一。嵌套作用域可以覆盖父级命令。调用 `list(scope)` 获取不含处理器的发现信息。 从 `./native-types` 导入服务类型和带品牌的标识符。

交互程序通过 `dispatch({ agent, session, line, attachments, signal })` 提交命令。程序负责在分派前接纳图片与文件引用，并保留选择顺序。声明 `input.attachments` 的处理器收到冻结的接纳数组。分派要求当前的根 Session 与确切 Agent。无效语法和未知名称返回 `undefined`。详细类型见[命令子系统](../../../../Docs/subsystems/commands.zh.md)。

### 取消与持久化

注册或 Session 所有者卸载时，服务取消在途调用并等待处理器清理。服务在处理器启动前持久化 `command/run`，在处理器结算后持久化配对的 `command/done`。命令的结果供直接界面显示。处理器可以显式提交后续 Agent 工作。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>展开实现细节</summary>

[`src/native.ts`](src/native.ts) 持有作用域注册与正在执行的调用。[`src/facts.ts`](src/facts.ts) 声明共享 Session 事件与客户端描述符。选择 `invariants` 的 Host 通过 [`src/invariant.ts`](src/invariant.ts) 检查命令事件的配对和上一领域事件引用。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从共享命令词汇逐步进入设计证据与相邻表面。

- [命令子系统参考](../../../../Docs/subsystems/commands.zh.md)——注册表语义、输入元数据与 Native 服务 API。
- [命令注册 Agent Note](../../../../../.agents/notes/implemented/feature/2026-07-19-plugin-command-registration.zh.md)——此服务背后的边界与分发约定。
- [交互组映射](../README.zh.md)——相邻的审批、权限与问答包。
- [Plan mode 包](../../plan/plan-mode/README.zh.md)——一个驱动模型可见工作的已交付命令生产方。

-----

<a id="model-experience"></a>
## 模型体验

### 直接面向用户的命令

#### 模型看到的内容

注册表自身不会提交任何内容。已知斜杠命令在 UI 命令平面执行，其 `CommandResult` 文本不会作为用户消息提交。已交付的适配器会拒绝未知斜杠命令输入，而不是将其变成模型提示词。命令生产方可以显式使用接收命令的 `Agent`；例如，[`dsh-plan-mode`](../../plan/plan-mode/README.zh.md#model-and-human-interactions)在选择 plan mode 后，会提交 `/plan [message]` 中的可选消息与有序附件。执行器只负责把附件准入为持久化对象，是否以及如何成为模型可见消息由声明接受的生产方决定。

#### Token 影响

命令发现、执行和 UI 输出不会增加模型 token。命令生产方显式安排的 agent 工作与相应 agent 输入具有相同的 token 影响。

#### KV Cache 影响

注册表元数据、命令输入和直接输出绝不会进入模型请求，也不会影响其缓存。发生变更的领域负责之后产生的所有缓存影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明注册表不提供什么。它们是当前包约束，不是 UI 积压事项。

- **仅支持非结构化文本输入**：表单、补全 schema 和类型化参数仍由各命令自行解析。
- **副作用采用协作式取消**：中止后，分发会停止等待；处理器必须遵循信号，才能停止已经进入外部系统的工作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
