---
description: "面向启用官方 DeepSeek 请求元数据的部署，增量上传规范会话日志。"
kind: "package-reference"
---

# @redspark/rsh-session-log-deepseek

[English](README.md) | 中文

## 概述

用于 DeepSeek 官方 LLM（大语言模型）API 请求的增量规范 Session 日志上传。Cordis 入口读取 `ctx.sessions`；Native Host 入口读取确切活动 Session 所有者。两者都贡献 `dsh_session_log`，并通过 `session-log-deepseek/delivery-accepted` 记录接受状态。仅当官方 API 需要接收 Session 日志后缀时才启用此贡献。

## 目录

- [配置](#configuration)
- [Native Host 入口](#native-host-entry)
- [请求字段](#request-field)
- [接受与重试](#acceptance-and-retry)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="configuration"></a>
## 配置

| 配置键 | 默认值 | 含义 |
|---|---:|---|
| `enabled` | `false` | 注册 `dsh_session_log` 贡献。将其设为 `true` 可选择启用会话日志上传。 |

随附 profile 会挂载该插件，让 overlay 可以启用它；默认配置不会注册请求字段，也不会追加接受水位。

<a id="native-host-entry"></a>
### Native Host 入口

包根入口和 `./native` 导出同一安装器。它要求 `deepseekLlmApiExtensions` 与 `activeSessions`。对于匹配的存活 `sessionId`，它读取该确切所有者的持久事件；HTTP 2xx 后，接受操作会通过同一所有者追加已上传水位并刷新。没有匹配活动 Session 的请求会省略该字段。

<a id="request-field"></a>
## 请求字段

对于携带存活 `sessionId` 的请求，插件会折叠该确切会话格式代的最大已接受水位，读取确切活动 owner 的日志，并发送水位之后的连续后缀。版本 1 字段包含 `sessionFormatVersion`、原始会话 header（仅 seeded Session 携带 `seedLength`）、数值型 `afterSeq` 与 `throughSeq`，以及每个已转换为原始数值 envelope 字段的完整规范事件。只有记录的会话 id 与格式代均匹配请求来源时水位才生效，因此 fork 会话会忽略从父会话继承的水位。表层事件必须携带 `surfaceOp`，替换范围使用数值型 `startSeq` 与 `endSeq`；仅 user 与 tool 事件可以携带 `sourceEventSeqs`。assistant 的来源保留在内嵌流中，只出现在日志中的事件不携带这两个元数据字段。

<a id="acceptance-and-retry"></a>
## 接受与重试

DeepSeek 适配器会在 HTTP 2xx 后、消费 SSE（Server-Sent Events）正文前调用已准备贡献的 `accept()`。接受操作会追加 `session-log-deepseek/delivery-accepted`，其中包含已上传的 `throughSeq` 与 `sessionFormatVersion`；省略格式字段的记录表示 v0。下一次请求再把该事件作为新后缀的一部分上传。传输失败与非 2xx 失败不会追加接受记录，因此后续请求会重发不确定范围。并发交付可能乱序得到接受；折叠匹配记录中最大的 `throughSeq` 可以防止游标回退。

服务端接受后、持久化水位前发生崩溃，可能让恢复后的进程重放已经接受的范围。这是至少一次交付的失败方向：不确定性会制造重复，绝不会跳过序列。适配器读取响应流前，由提交日志的 owner flush 水位。

缺少存活会话的直接请求会省略 `dsh_session_log`。普通 agent（智能体）、压缩（compaction）与会话标题调用都会携带存活会话 id。

### 运行时不变式

诊断 Native Host 通过 `@redspark/rsh-session-log-deepseek/invariant` 调用 `registerInvariant(invariants, activeSessions)`。检查在挂载时校验已有水位，并拒绝新水位指向其他会话、指向水位事件本身或其后事件。早期会话格式仍使用原有解释。

<a id="model-experience"></a>
## 模型体验

### 会话日志元数据

#### 模型看到的内容

无。`dsh_session_log` 是 DeepSeek 请求中模型输入字段的同级字段，不会插入 `messages`、系统提示词或工具 schema。

#### Token 影响

模型输入 token 为零；该字段只会增加 HTTP 请求字节数。

#### KV Cache 影响

无；模型可见请求前缀保持不变。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **崩溃窗口重复**——2xx 后、接受水位持久化前进程终止，会在恢复时触发保守重放。
- **缺少存活会话就没有字段**——直接调用或陈旧会话调用没有可供快照的规范日志；显式缺失语义仍暂缓处理。
- **没有独立请求大小上限**——完整交付采用 fail-closed 策略；提供方拒绝会保持游标不变，而非截断日志。


<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
