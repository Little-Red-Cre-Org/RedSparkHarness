---
description: "Native 应用中的 Session 计划状态、/plan 与经人类审核的退出。"
kind: "package-reference"
---

# @redspark/rsh-plan-mode

[English](README.md) | 中文

## 概述

计划模式向模型提供由部署配置的规划指引，并在人类审核后退出该模式。Native 插件注册 `/plan` 与 `exit_plan_mode`，管理每个活跃 Session 的已记录模式和待应用选择。沙箱模式和审批策略独立管理工具权限。

## 目录

- [使用此包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

安装插件时需要 `tools` 与 `activeSessions`，并通过非空白的 `section` 提供规划指引。安装 `commands` 可启用 `/plan`，安装 `userQuestions` 可启用人类审核。参见[配置参考](../../../../Docs/subsystems/plan.zh.md#configuration)。

<a id="model-and-human-interactions"></a>
### 进入和离开计划模式

使用 `/plan` 进入，使用 `/plan off` 离开，或使用 `/plan <message>` 进入并提交下一步的用户消息。Web 模式控件采用相同的选择规则。轮次之间会立即提交变更。轮次内的变更在某个被接受的步骤生效。[计划模式参考](../../../../Docs/subsystems/plan.zh.md)介绍持久化状态和回放。

<a id="model-experience"></a>
## 模型体验

### 规划指引与审核退出

#### 模型看到的内容

[稳定的退出工具 schema](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-plan-mode) 接受含一级标题的完整 Markdown 计划。计划模式启用时，工具将计划送审。批准时返回 `{ approved: true }` 并安排静默退出。拒绝时将人类反馈返回模型。用户关闭审核时，工具报告对方收回了该轮。审核渠道不可用时，工具提示用户手动退出。

#### Token 影响

进入计划模式会将部署指引写入 Session 历史。审核参数和结果消耗常规的工具调用与结果 token。

#### KV Cache 影响

已记录的指引通知以用户消息进入下一次适用的请求。切换时，不可变的系统提示词和退出工具 schema 保持稳定。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- 等待步骤准入的选择保存在进程内。Session 回放恢复最近一次提交的模式。
- 使用审核工具时，选定的应用必须提供人类回答端。

本包省略运行时不变量伴随模块。执行所有者从 Session 日志中已接纳的策略事件推导授权。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

[Native 实现说明](../../../../../.agents/notes/implemented/architecture/2026-10-08-native-session-title-and-plan-mode.zh.md)介绍 Session 写入方与步骤准入的协调方式。

</details>

**运行时不变式：** 计划状态折叠器在读取持久化事件时校验 `plan/mode.active`。它没有需要伴生检查的独立状态权威。
