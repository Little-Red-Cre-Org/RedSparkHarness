---
description: "Native 登录流程、凭据提交与可重连的授权尝试。"
kind: "package-reference"
---

# @redspark/rsh-authorization

[English](README.md) | 中文

## 概述

Native 授权 Provider 管理需要人工参与的凭据登录流程。它发送通知和提示、接收提示回答，并限制每个凭据键只能有一个活动尝试。授权成功必须通过选定的凭据 Provider 提交一条新的凭据。Web 界面重连后可恢复活动尝试并重放交互消息。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

在拥有 `credentials` Provider 的 Native Host 中选用 `@redspark/rsh-authorization`。实现登录协议的插件声明需要 `authorization` 服务，为每个凭据键注册一个流程，并用 `context.effect()` 管理返回的异步注销函数。每个流程声明标签、支持的登录方式和执行函数。执行函数会收到选定方式与取消信号。把该信号传给凭据写入，使取消可以覆盖尚未提交的写入。

客户端调用 `begin({ key, method })`，通过 `attempt.frames()` 读取消息。省略登录方式时采用配置中的第一项。提示消息携带提示标识，用于 `answer()` 或 `decline()`。客户端重连后可通过 `current(key)` 找回活动尝试。`cancel()` 撤回尝试并等待其工作完成。中止消息读取只会结束该读取操作。

未注册的键、不支持的方法和重复尝试会在准入时失败。拒绝提示或取消尝试会得到 `cancelled`。执行函数完成后没有提交新凭据会失败并报告 `NOT_COMMITTED`。客户端通过 `attempt.outcome` 读取最终结果，消息流也会发送一次结算通知。

<a id="understand-the-implementation"></a>
## 理解实现

流程负责写入自己的凭据记录。Provider 观察活动键的提交，并在报告授权成功前核实记录存在。移除流程会停止准入、发出取消信号，并等待执行函数和已接纳的写入结束。结算释放旧尝试占用的键，再发送携带该尝试标识的事件。不变量检查会将该标识与当前所有者比较，允许同一键已由新的尝试占用。

| 文件 | 职责 |
|---|---|
| [native.ts](src/native.ts) | Native Provider、准入、消息重放、凭据确认和取消 |
| [types.ts](src/types.ts) | 登录方式、通知、提示、结果和可通过协议传输的条目 |
| [invariant.ts](src/invariant.ts) | 检查已结算的尝试是否释放它占用的凭据键 |

<a id="further-exploration"></a>
## 进一步阅读

- [凭据子系统](../../../../Docs/subsystems/credentials.zh.md)说明凭据标识和登录流程的所有权。
- [凭据包](../credentials/README.zh.md)定义用于提交凭据的存储。
- [凭据记录与授权流程](../../../../../.agents/notes/implemented/architecture/2026-08-13-credential-records-and-authorization-flows.zh.md)记录设计依据。

<a id="model-experience"></a>
## 模型体验

无。授权是面向人的设置交互，不向模型请求添加内容。

#### KV Cache 影响

授权不向模型请求前缀添加内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 尝试保存在单一 Host 进程内。重新连接到该进程可恢复活动尝试。
- 退出登录会删除本地凭据记录。凭据发行方的撤销由各 Provider 管理。

<a id="dev-note"></a>
### 开发备注

无。
