---
description: "runtime-diagnostics 组地图：针对运行中组合的包自有运行时不变式检查，供浏览本组的用户与维护者参考。"
kind: "package-group"
---

# rsh/Core/runtime-diagnostics

[English](README.md) | 中文

## 概述

运行时诊断检查由包拥有的持久事件和运行时关系。Native Host 负责安装、替换和清理，并将 invariant 失败归到拥有该关系的包。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`invariants`](invariants/README.zh.md) | 运行包自有运行时检查，并按所属包报告每次失败 | 注册到 `ctx.invariants` |
| [`native-runtime`](native-runtime/README.zh.md) | 解析并激活原生插件计划，提供作用域服务和所属资源清理 | 无 Cordis context |

-----

<a id="related-documentation"></a>
## 相关文档

- [运行时不变式子系统](../../Docs/subsystems/invariants.zh.md)——生成的服务参考：选择、installer 与配套入口约定。
- [不变式运行时约定 Agent Note](../../../.agents/notes/implemented/architecture/2026-07-19-package-invariant-runtime-contracts.zh.md)——运行时不变式可以断言什么，以及强制配套入口接线的机械门禁。
- [包约定](../../../AGENTS.md)——每个包都必须遵循的 `./invariant` 配套入口规则。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
