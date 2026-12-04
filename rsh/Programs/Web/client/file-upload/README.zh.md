---
description: "按 Session 寻址上传浏览器文件，提供流式接收、进度、取消和供后续 prompt 使用的暂存凭证。"
kind: "package-reference"
---

# @redspark/rsh-client-file-upload

[English](README.md) | 中文

## 概述

本包为指定 Session 上传 `Blob`、精确字节或一次性的 `ReadableStream<Uint8Array>`，并返回供该 Session 后续 prompt、排队或引导请求使用的凭证。调用方可以取消正在进行的上传，并观察浏览器专用 Worker 报告的进度。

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

随发行的客户端 profile 安装 `@redspark/rsh-client-file-upload`，无需提供配置。Native 客户端插件可以要求 `clientFileUpload` 并调用 `upload(sessionId, body, name, signal, onProgress)`。Host 拒绝请求时，上传以带有 Host 错误码的 `NativeFileUploadError` 结束。带 `?fixture` 的页面需要提供自己的 `__RSH_FILE_UPLOAD__` 载体才能上传。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`clientFileUpload` 把所有请求体发往 `POST /api/native-session/file-upload`，并将精确字节包成 Blob。专用 Worker 通过 XMLHttpRequest 报告 Blob 上传进度，通过 Fetch 增量发送流。取消上传会终止 Worker，或将取消信号传给页面自有的 Fetch 载体。

客户端安装服务时只读取一次页面钩子。页面自有的 Fetch 载体接收请求体，不触发专用 Worker 的进度回调。[Native Web Session 控制器](../../api/native-web-session-controller/README.zh.md)负责凭证的准入和消费。

| 文件 | 职责 |
|---|---|
| [`src/types.ts`](src/types.ts) | 页面自有的 Fetch 钩子 |
| [`src/client/carrier.ts`](src/client/carrier.ts) | 专用 Worker 和页面自有的 Fetch 载体 |
| [`src/native.ts`](src/native.ts) | Native Session 上传和凭证验证 |

</details>

**运行时不变式：** 不发布伴生入口。本包在每次安装时选择一个载体，逐个验证收到的响应。Host 管理凭证标识和消费。

-----

<a id="further-exploration"></a>
## 进一步探索

- [Connection](../connection/README.zh.md)——认证 RPC、Host 精确路由与 connection generation。
- [Session Controller](../../api/native-web-session-controller/README.zh.md)——消费暂存凭证的 prompt 准入。
- [客户端组地图](../README.zh.md)——浏览器服务与 UI 功能包。

-----

<a id="model-experience"></a>
## 模型体验

无。本包只传输浏览器请求体，不提供模型输入。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下限制适用于传输操作本身。

- **上传不能断点续传**：失败或取消后的重试会从第一个字节开始。
- **stream 请求体只能使用一次**：转移 `ReadableStream` 会锁定调用方的对象，因此重试必须重新创建 stream。
- **stream 进度没有总量**：stream API 不携带字节长度，因此调用方只能收到已消费字节数。
- **浏览器 Worker 必须自包含**：其源代码由函数字符串生成。如果实现需要运行时 import，就必须迁移为由 tsdown 打包的独立 Worker 入口。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
