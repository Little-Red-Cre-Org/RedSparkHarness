# 扩展 Web API

[English](adding-a-remote-api.md) | 中文

将 Web 操作加入负责该能力的 Native Host 模块。从 [Web API 传输参考](../api-gateway.zh.md) 可以找到会话、工作区和连接的归属。

由 Host 校验并接纳请求。界面需要该操作时，在 [Native 会话客户端](../../Programs/Web/client/native-session/README.zh.md) 提供有类型的入口。覆盖 Host 接纳和拒绝的情况，再用负责该用户交互的 Native Web 用例覆盖完整路径。

[Typert 设计记录](../../../.agents/notes/implemented/architecture/2026-08-02-typert-remote-method-calls.zh.md) 保留了已退役的 Cordis Remote 接口开发流程。
