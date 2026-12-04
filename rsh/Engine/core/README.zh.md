---
description: "core 分组地图：构成产品 API 主干的会话日志、系统提示词组装、工具注册表、agent（智能体）词汇与默认循环。"
kind: "package-group"
---

# rsh/Engine/core

[English](README.md) | 中文

## 概述

使用 core 包可以构建或扩展能够记录持久会话历史、组装系统提示词、提供工具、选择默认模型并运行模型轮次的 agent。这些包定义每个组合都会使用的共享 API，而可执行的产品组合位于 [Native CLI profile](../../Programs/CLI/README.zh.md#profiles)。开发 agent 行为或替换其中一项能力时请选择本分组；需要默认可运行组合时，请从 [Native Web 组合](../../Programs/CLI/composition.md) 开始。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 |
|---|---|
| [`session`](session/README.zh.md) | 只追加 Session 日志与派生历史 |
| [`native-agent`](native-agent/README.zh.md) | 活动 Agent 身份与贡献生命周期 |
| [`native-session-execution`](native-session-execution/README.zh.md) | 精确活动 Session 所有者与根操作 |
| [`native-headless`](native-headless/README.zh.md) | 根任务与委派任务的 turn 执行 |
| [`native-prompt`](native-prompt/README.zh.md) | 模型可见提示词区段与变量 |
| [`native-tools`](native-tools/README.zh.md) | 工具注册和作用域派发 |
| [`native-model-execution`](native-model-execution/README.zh.md) | 模型流与尝试结算 |

-----

<a id="related-documentation"></a>
## 相关文档

- [Core 子系统](../../Docs/subsystems/core.zh.md)——逐包循环图与 `Agent` 句柄约定。
- [会话子系统](../../Docs/subsystems/session.zh.md)——会话事件词汇与派生历史。
- [系统提示词子系统](../../Docs/subsystems/system-prompt.zh.md)——提示词段、动态上下文与工具 schema 类型。
- [工具子系统](../../Docs/subsystems/tools.zh.md)——工具执行流水线与呈现词汇。
- [作用域注册子系统](../../Docs/subsystems/scope.zh.md)——这些注册表所依赖的作用域层原语。
- [架构](../../Docs/architecture.zh.md)——轮次流与新行为归属。
- [Native Web 组合](../../Programs/CLI/composition.md)——默认产品组合。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
