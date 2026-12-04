---
description: "jobs 组地图：后台任务控制——Native 注册表与面向模型的任务工具，供浏览本组的用户与维护者阅读。"
kind: "package-group"
---

# jobs/：后台任务能力家族

[English](README.md) | 中文

## 概述

后台任务由 [Native 任务注册表](../core/native-jobs/README.zh.md)按 Agent 管理。选定的 `native-tool-jobs` 提供查询、等待和取消工具。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | 服务 |
|---|---|---|
| [`native-tool-jobs`](native-tool-jobs/README.zh.md) | 向选定的原生工具注册表公开由 Agent 所有的任务 | 原生 `tools` |

-----

<a id="related-documentation"></a>
## 相关文档

- [后台任务运行时子系统](../../Docs/subsystems/jobs.zh.md)——任务类型、快照字段与 Native 注册表 API。
- [通用长时间运行工具运行时 Agent Note](../../../.agents/notes/implemented/architecture/2026-06-20-generic-long-running-tool-runtime.zh.md)——后台任务运行时背后的设计。
- [任务注册表 seam Agent Note](../../../.agents/notes/archived/architecture/2026-07-26-job-registry-seam.md)——按所有者隔离的注册表约定及其理由。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
