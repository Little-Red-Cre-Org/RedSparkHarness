---
description: "preset 组地图：按会话从 preset 文件组装 agent，供浏览本组的用户与维护者阅读。"
kind: "package-group"
---

# rsh/Engine/preset

[English](README.md) | 中文

## 概述

预设组提供逐 Session 的 Agent 组合。Native 配置为各预设选择工具、提示词和技能，`native-persona` 管理各作用域的人设段落。`agent-presets` 管理预设目录的发现、挂载和复制。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`agent-presets`](agent-presets/README.zh.md) | preset 名单、对受信任根目录与用户根目录的发现、按 agent 组装、仅通过复制创建 preset | `ctx.agentPresets` |
| [`agent-preset-standing`](agent-preset-standing/README.zh.md) | 在已安装 scope 中注册一个常驻装配的原生 profile 贡献项 | — |
| [`native-persona`](native-persona/README.zh.md) | 用指定的前缀和后缀覆盖预设作用域内的人设 | — |

-----

<a id="related-documentation"></a>
## 相关文档

- [`AgentPresets` 参考](../../Docs/subsystems/core.zh.md#extension-points)——发现、挂载、继承与重组。
- [Scope 子系统](../../Docs/subsystems/scope.zh.md)——scope key，以及挂载接入 agent 时所用的父链。
- [系统提示词子系统](../../Docs/subsystems/system-prompt.zh.md)——preset 提示词段落如何注册与组装。
- [按会话组装 agent preset 的 Agent Note](../../../.agents/notes/implemented/architecture/2026-08-03-per-session-agent-presets.zh.md)——设计理由与备选方案。

部署交付的 preset 位于 [`agent-presets/presets/`](agent-presets/presets)——一个 preset 一个目录，那份目录列表就是名单；在这里再列一遍只会多出一份需要同步的名单。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
