---
description: "供用户与维护者在组合或调试可继续子级控制功能时使用的全局 send_message、interrupt_agent 与 list_agents 工具。"
kind: "package-reference"
---

# @redspark/rsh-tool-subagent-control

[English](README.md) | 中文

## 概述

通过 `send_message` 向有权控制的相邻 Agent 发送后续消息，通过 `interrupt_agent` 请求停止活动后代的当前轮次。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

在安装了 Native Subagent Provider 的作用域内安装本包。工具与 Provider 使用同一个 Tools 注册表。使用独立的 [list_agents 工具](../native-tool-subagent-list-agents/README.zh.md) 查找可继续对话的子 Agent。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

安装项拥有两项工具注册。Subagent Provider 检查归属关系，决定向最近的步骤投递消息或恢复已暂停的子会话，并执行中断授权。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [Subagent 运行与控制](../../../Docs/subsystems/subagent.zh.md)——发布、继承和继续对话。

<a id="model-experience"></a>
## 模型体验

### 委派控制

#### 模型看到什么

[工具 schema](../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-subagent-control)列出两项工具。发送成功返回投递确认，中断返回接受确认。

#### Token 影响

可见时，每项工具的 schema 占用固定的请求空间。

#### KV Cache 影响

工具注册在同一作用域内稳定，消息确认按调用顺序写入调用方会话。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 投递确认只证明输入已被接受。子 Agent 的回答由其会话保存。
- 消息只允许在满足归属要求的直接父子 Agent 之间传递。

本包省略运行时不变量伴随模块。Subagent Provider 持有继续输入和取消操作及其持久事件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护说明</summary>

无。

</details>
