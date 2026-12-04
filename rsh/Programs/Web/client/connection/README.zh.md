---
description: "Native Host RPC、浏览器认证与连接代次恢复。"
kind: "package-reference"
---

# @redspark/rsh-client-connection

[English](README.md) | 中文

## 概述

Connection 将 Native Client 请求传给选定的 Web 或 Desktop Host，并发布 Client 连接状态。

## 目录

- [使用本包](#use-this-package)
- [浏览器认证与请求信任](#browser-authentication-and-request-trust)
- [连接代次](#connection-generation)
- [模型体验](#model-experience)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 Client profile 中选择 `./native`，提供 `clientConnection`。页面提供 RPC 传输时使用该传输。Web 默认使用 HTTP，Desktop 提供自己的传输。Native Host 使用 `./native-host` 提供 RPC 和精确匹配的 Fetch 注册表。Web 通过 `./native-http-bridge` 的 Node bridge 提供该注册表。

-----

<a id="browser-authentication-and-request-trust"></a>
## 浏览器认证与请求信任

Web Host 在分派前检查请求的主机地址、Origin 和浏览器会话 cookie。访问带认证的应用链接时，启动令牌会兑换成绑定主机名和端口的签名 cookie。本地凭据提供者持久化签名密钥。Web Host 配置 cookie 有效期和额外受信任的请求地址。

普通 RPC 调用发送带关联 ID 的 JSON 请求。`/api` 的浏览器流式请求共享一个下行 HTTP 响应。每次订阅和取消分别发送一个有限的 POST，每次订阅重新检查请求的主机地址、Origin 和 cookie。缓冲请求与缓冲订阅载荷使用同一套请求大小限制。

-----

<a id="connection-generation"></a>
## 连接代次

当前 Client 消费者注册代次来源并拥有重试循环。来源就绪后，Connection 发布该代次的数据。网络断开或该代次结束时收回数据。停止消费者时取消循环，卸载此安装时等待代次清理完成。

-----

<a id="model-experience"></a>
## 模型体验

无。传输层提供 Client 状态，不发送模型请求。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **重连策略由消费方决定。** Connection 处理所选代次的请求。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作笔记（点击展开）</summary>

无。

</details>

不发布不变量配套入口。Connection 注册表负责接收请求，并在所属安装释放时结束已接收的工作。HTTP 集成测试通过实际传输层验证注册表。
