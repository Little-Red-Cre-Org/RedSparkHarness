---
description: "面向部署方与后端作者的会话遥测捕获 seam 说明，用于选择上报后端、挂载脱敏规则或实现后端约定。"
kind: "package-library"
---

# @redspark/rsh-session-telemetry

[English](README.md) | 中文

## 概述

会话遥测让部署方发送会话活动的有序副本用于上报，同时保留权威会话日志。部署方选择一个上报后端，并可在投递前脱敏每个外发副本；如果没有脱敏规则，捕获的数据将原样离开进程。交接以非阻塞方式完成，因此上报不会延迟会话处理。投递采用尽力而为方式；如果进程崩溃，队列中的记录可能丢失。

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

挂载一个提供 `sessionTelemetry` 的 Native 后端。[OpenTelemetry Provider](../session-telemetry-otel/README.zh.md) 接收持久化反馈提交，并将获准导出的日志前缀交给 SDK。

### 共享披露

<a id="the-sharing-disclosure"></a>

`sharing` 报告配置的模式。`/feedback` 回执确认 Session 写入。可通过导出器观察 collector 的投递结果。

### 脱敏记录

<a id="the-redact-waterfall"></a>

在拥有脱敏策略的 Native 作用域注册 `session-telemetry/record` 监听器。调用 `next()` 合并后续变换。监听器抛出异常时，Provider 暂不交接该记录。脱敏作用于副本，保留权威 Session 日志。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 公开类型导出 |
| [`src/types.ts`](src/types.ts) | 共享记录类型 |
| [`src/native-definition.ts`](src/native-definition.ts) | Native 服务和记录脱敏事件 |
| [`src/records.ts`](src/records.ts) | 日志事件副本投影和本会话反馈检查 |

日志记录携带事件正文、序号、时间戳及 Session 身份，包括分叉的继承长度。助手事件保留紧凑流。投影将记录的工具和轮次失败标为 `error`，脱敏策略可以指定 `warn`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当 seam 约定不够用时阅读以下页面。它们从随附后端逐步进入子系统参考与决策证据。

- [OpenTelemetry 遥测后端](../session-telemetry-otel/README.zh.md)——部署方加载的随附后端，含模式与导出器配置。
- [会话遥测子系统](../../../Docs/subsystems/session-telemetry.zh.md)——能力拆分与类型声明。
- [会话遥测复活决策](../../../../.agents/notes/implemented/feature/2026-07-23-session-telemetry-otel-revival.zh.md)——理由、权衡与被否决的替代方案。
- [会话包映射](../README.zh.md)——相邻的持久化、投影、标题与遥测包。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该 seam 观察会话流并把脱敏后的副本交给外部；它不注册任何面向模型的内容。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


- **投递保证** 由所选后端和 SDK 决定。OpenTelemetry Provider 在进程内跟踪交接，无持久化投递回执。
- **脱敏规则** 由部署方提供。作用域没有策略时，记录原样通过。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 本包投影副本，不拥有独立的 Session 或导出器状态，因此不发布伴生检查。
