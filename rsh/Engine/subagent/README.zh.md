---
description: "subagent 包组：委派 seam、其进程内与进程外后端，以及面向模型的委派工具。"
kind: "package-group"
---

# subagent/：subagent 能力家族

[English](README.md) | 中文

## 概述

subagent 包家族让 agent（智能体）将任务委派给子 agent、继续其工作，并发现自己创建的每个子级。隔离工作可选择全新的进程内子级；需要既有对话时可选择带父级历史的进程内子级；也可选择由 ACP（Agent Client Protocol）、Codex、Claude Code 或另一 Harness 运行时支持的进程外子级。面向模型的工具还让 agent 能够向相邻 agent 发送消息、中断工作并列出子级状态。无论子级正在运行还是已存储，父级都能看到它；各包 README 说明各提供方特定的设置与限制。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 角色 |
|---|---|
| [`native-subagent`](native-subagent/README.zh.md) | 通过选定的 Program 委派和继续子任务 |
| [`subagent-protocol`](subagent-protocol/README.zh.md) | 持久化子级描述符、结果和控制消息 |
| [`tool-subagent`](tool-subagent/README.zh.md) | 面向模型的委派 |
| [`tool-subagent-control`](tool-subagent-control/README.zh.md) | 向相邻 Agent 发送后续消息和中断 |
| [`native-tool-subagent-list-agents`](native-tool-subagent-list-agents/README.zh.md) | 发现父级的持久化子级 |
| [`sdk-runtime`](sdk-runtime/README.zh.md) | 子任务执行的类型化 SDK 投影 |
| [`acp-child`](../../Modules/Official/subagent/acp-child/README.zh.md) | 可选的 ACP 外部驱动 |
| [`sdk-child`](../../Modules/Official/subagent/sdk-child/README.zh.md) | 可选的 SDK 外部驱动 |
| [`codex-app-server`](../../Modules/Official/subagent/codex-app-server/README.zh.md) | 可选的 Codex 外部驱动 |
| [`subagent-claude-code`](../../Modules/Official/subagent/subagent-claude-code/README.zh.md) | 可选的 Claude Code 外部驱动 |

-----

<a id="related-documentation"></a>
## 相关文档

- [Subagent 子系统](../../Docs/subsystems/subagent.zh.md)——服务约定、提供方约定与终态结果语义。
- [Native SDK 外部子任务](../../Modules/Official/subagent/sdk-child/README.zh.md)——opt-in Native Module 及其当前权限边界。
- [Subagent 能力 seam](../../../.agents/notes/implemented/feature/2026-06-21-subagent-capability-seam.zh.md)——委派能力家族的设计记录。
- [可继续的 subagent](../../../.agents/notes/implemented/feature/2026-07-28-continuable-subagent-conversations.zh.md)——接受后续轮次的持久子级。
- [tool-subagent-control README](tool-subagent-control/README.zh.md)——后续消息、中断与列举接口。

<a id="dev-note"></a>
## 开发备注

无。
