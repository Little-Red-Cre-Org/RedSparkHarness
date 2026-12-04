---
description: "通过经过身份验证的 RPC 和实时计划更新，向浏览器提供 Native 定时任务元数据。"
kind: "package-reference"
---

# Native 定时任务控制器

[English](README.md) | 中文

## 概述

Native Web 应用可以列出计划中、已暂停、已完成和失败的定时任务，并跟随已提交的变化。计划行不包含任务提示或捕获的执行配置。应用必须安装任务调度器和本控制器。

## 目录

- [参考](#reference)
- [不变量](#invariants)
- [开发备注](#dev-note)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

<a id="reference"></a>
## 参考

Native Web profile 会在 `task-scheduler` 之后安装本控制器。它需要 Host Connection、Native 调度器和 Web 会话控制器。

`schedules/list` 返回尚未删除的计划。`schedules/follow` 是经过身份验证的 POST Fetch 路由，会发送 SSE 基线，随后发送已变化的行和删除通知。数据流读取已提交的调度器状态；其中不含任务提示或执行配置。

`schedule` 包含已保存的 RFC 3339 开始时间；对重复任务，还包含固定的经过时间间隔。`timeZone` 将该时间戳中的显式 UTC 偏移保留为 `UTC±HH:mm`；对 `Z` 和 `+00:00` 使用 `UTC`。已完成的一次性计划会保留在清单中，以便查看回执。

`schedules/options` 提供可用的工作区会话及编辑器支持的功能。`schedules/detail` 通过任务所属会话的工作区路由加载计划及回执。`schedules/create`、`schedules/edit`、`schedules/pause`、`schedules/resume` 和 `schedules/delete` 沿用该路由与调度器的会话归属校验。编辑请求携带最近加载的计划修订号。`schedules/open-run` 校验已结束的运行回执，然后将执行会话关联到计划的工作区以便打开。Client Consumer 是 [Native Session](../../client/native-session/README.zh.md) 提供的 `clientNativeSchedule`。

<a id="invariants"></a>
## 不变量

所有读写均使用调度器的计划与执行回执，因此不发布运行时不变量伴随包。

<a id="dev-note"></a>
## 开发备注

任务调度器拥有持久化和计划执行。本包拥有经过身份验证的浏览器投影。

<a id="model-experience"></a>
## 模型体验

### 原生 Host

#### 模型看到的内容

`schedules/create` RPC 保存供以后执行的指令。定时 Agent 的指令通过调度器的常规 Session 执行发送给模型。

#### Token 影响

无。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- Goal 的指令与续跑由现有 Goal 生命周期管理。编辑器支持修改提醒和 Agent 定时任务。
