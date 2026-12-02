# Web API 传输

[English](api-gateway.md) | 中文

Native Web 和桌面端使用相同的 Host 路由处理对话、工作区、设置和文件访问。客户端将用户操作转换为发往已连接 Host 的请求。Host 校验请求所指向的会话或工作区，再调用当前运行时的服务。

## 请求与流的归属

[Native 会话客户端](../Programs/Web/client/native-session/README.zh.md) 通过共享的 [Connection](../Programs/Web/client/connection/README.zh.md) 发出调用。[Native Web 会话控制器](../Programs/Web/api/native-web-session-controller/README.zh.md) 管理会话与工作区路由，使用有界的会话历史读取，并通过单独接纳的事件流发送实时输出。

[Web 客户端架构](subsystems/web-client.zh.md) 说明界面状态存在哪里，以及 Host 和客户端如何组装。[Typert 参考](subsystems/typert.zh.md) 描述兼容包使用的声明与生成工具。

## 兼容历史

Cordis API Gateway 和 API Remotes 组装包与调用它们的旧 Web 入口一同退役。[原 Gateway 设计](../../.agents/notes/implemented/architecture/2026-08-02-typert-remote-method-calls.zh.md) 保留了旧版请求与流协议。
