---
description: "面向模型的 subagent 委派工具，供用户与维护者配置、组合或排查基于 subagent 提供方的委派。"
kind: "package-reference"
---

# @redspark/rsh-tool-subagent

[English](README.md) | 中文

## 概述

`subagent` 把任务委派给新子 Agent。配置了完成轮次继承的 `subagent_fork` 可利用发起会话已有的上下文。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

本包依赖 Native Subagent Provider 与 Tools 注册表。部署为每个安装项指定 `toolName`、`maxDepth` 和所需的 `backgroundMode`。可用于一次性前台任务、归调用者所有的后台任务，或可继续对话的子 Agent。

`inheritCompletedTurns: true` 启用上下文继承，只复制已完成的轮次。通过 `allowedModels` 明确可选的子任务路由。模型要切换路由时必须同时提交 `provider` 与 `model`。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

工具把已获准执行的调用交给同一作用域中选定的 Provider。一次性后台任务由匹配的 Jobs 注册表管理。可继续对话的子任务使用同一个 Tools 注册表中的控制工具。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [Subagent 子系统](../../../Docs/subsystems/subagent.zh.md)——调用归属、执行与持久记录。

<a id="model-experience"></a>
## 模型体验

### 委派请求

#### 模型看到什么

[工具 schema](../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-subagent)说明任务描述、提示词和可用参数。前台调用返回子 Agent 的可见结果。后台调用返回任务或子会话的标识。

#### Token 影响

可见的 schema 增加固定开销。子任务运行产生的中间内容留在子会话中。

#### KV Cache 影响

继承已完成轮次的子 Agent 可复用原会话符合条件的前缀。工具结果追加到调用方会话。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 继承轮次需要进程内 Provider，且委派为一次性执行。
- 一次性后台结果由 Jobs 控制工具读取。可继续对话的子任务通过相邻消息跟进。

本包省略运行时不变量伴随模块。所选 Subagent Provider 持有子任务生命周期和持久委派记录。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护说明</summary>

无。

</details>
