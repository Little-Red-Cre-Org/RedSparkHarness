---
description: "面向 Web 下载与 Native Host 消费者的会话日志 ZIP 导出，可提供包含会话树与附件的规范归档流。"
kind: "package-reference"
---

# @redspark/rsh-session-log-export

[English](README.md) | 中文

## 概述

在 Web 中输入 `/export` 可把当前会话、子会话与引用的附件下载为 ZIP。Native Host 调用方可打开同一格式的字节流。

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

Web profile 加载 `@redspark/rsh-session-log-export`。其他 Native Host 可选装同一提供方，并提供会话查询、持久化、附件与活动会话服务。

### 何时选择

为 Web 下载或自行管理流目标位置的 Native Host 调用方选择它。Native API 返回文件名和字节流；HTTP、文件或其他传输方式由调用方负责。归档从规范持久化句柄读取，因此各类已挂载后端使用同一格式。

### 组合

提供方注册 `sessionLogExport`。调用 `createArchive(sessionId, { includeDescendants, signal })` 会在根会话存在时返回文件名与 ZIP 字节流。Web 连接启用时，提供方注册经认证的下载路由。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `compressionLevel` | `6` | 每个 ZIP 条目的 DEFLATE 级别，范围为 0 到 9。 |

### 命令约定

| 输入 | 结果 |
|---|---|
| `/export` | 记录用户命令的生命周期；提交命令的浏览器下载 `GET /api/session.export?sessionId=<id>&includeDescendants=true` |
| `/export <path>` | 错误；浏览器下载通过浏览器的普通下载行为选择目标位置 |

### 预期行为

下载之前，浏览器使用 `HEAD` 检查根日志是否可读。导出在读取活跃会话前刷写其确切所有者。归档内的日志使用当前代的规范文件名（v0 为 `session.jsonl`，其他版本为 `session.vN.jsonl`）。图片路径为 `media/<attachmentId>.<ext>`，通用文件路径为 `files/<digest-prefix>/<digest>/<name>`。通用文件以有界块读取和压缩。

### 失败

根日志准备失败时，程序化调用会拒绝，Web 预检会返回错误。收到 ZIP 流后，子会话与附件读取失败由浏览器下载管理器报告。提供方释放时取消并等待已接纳的读取和生产任务。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释本包如何接入导出控件，并指出实现它的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计拆分

[`src/native.ts`](src/native.ts) 注册归档服务、Web 路由和命令，并拥有导出的生命周期。[`src/archive.ts`](src/archive.ts) 读取规范日志并有界生成 ZIP。

### 下载流程

Web 在命令记录完成后先请求 `HEAD /api/session.export`。预检成功后，浏览器下载管理器请求 GET 并接收 ZIP 流。每个会话的并发预检共享同一请求。

Connection 检查 Host、Origin 和浏览器会话授权。本包校验查询字段，并在流式读取期间保留确切的活动会话所有者检查。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从 Web 控件逐步进入 Host 端点及相关的命令与会话接口。

- [dsh-client-connection](../../client/connection/README.zh.md)——Host 端点使用的认证 Fetch 路由载体。
- [命令子系统参考](../../../../Docs/subsystems/commands.zh.md)——`/export` 命令注册的用户命令注册表。
- [dsh-client-ui-commands](../../client/ui-commands/README.zh.md)——渲染并确认 `/export` 的浏览器命令界面。
- [会话查询包映射](../../../../Engine/session-query/README.zh.md)——本包所属的检索包族。
- [Native 活动会话协议](../../../../Engine/core/native-session-execution/README.zh.md)——Native 归档读取前 flush 的确切活动所有者。

-----

<a id="model-experience"></a>
## 模型体验

### 用户 `/export` 控制

#### 模型看到什么

无。`/export` 留在用户命令平面，ZIP 下载不会进入模型历史。

#### Token 影响

为零。该命令不创建模型轮次。

#### KV Cache 影响

无。仅日志命令生命周期与浏览器下载不会改变派生请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本包何时不合适，或何时需要特别的运维注意。它们是当前包约束，不是任务积压。

- **流，而非目标位置写入器**——Native 调用方选择传输或路径，浏览器选择下载位置。
- **预检只报告流式传输前的失败**——浏览器接受 GET 后发生的子会话或附件读取失败由浏览器下载管理器报告。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：开放设计问题与尚未决定的探索方向。它明确不具权威性——已交付的行为、限制与既定理由以上文、包代码和相关页面为准。

#### 未来：浏览器之外的导出目标

下载刻意限定在浏览器范围；Host 路径或原生文件夹导出需要新的端点约定，并决定 ZIP 的落盘位置。

</details>

**运行时不变式：** 不发布伴生入口。Connection 与命令注册表持有两个注册，每次导出均读取权威的 Session 服务。
