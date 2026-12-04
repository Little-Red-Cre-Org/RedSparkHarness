# Web 客户端架构

[English](web-client.md) | 中文

Native Web 客户端展示由 Host 管理的会话。浏览器和桌面外壳运行同一客户端。[Native 应用](../../Programs/Web/client/native-application/README.zh.md) 通过客户端配置档组装对话、输入区、设置和会话导航。

## 分层与归属

| 层 | 负责模块 | 职责 |
|---|---|---|
| Host | [Native Web 会话控制器](../../Programs/Web/api/native-web-session-controller/README.zh.md) | 处理会话与工作区请求、实时轮次接纳、历史和授权文件操作 |
| 连接 | [Connection](../../Programs/Web/client/connection/README.zh.md)、[Native 会话客户端](../../Programs/Web/client/native-session/README.zh.md) | 传输请求与流、取消操作，并提供有类型的操作 |
| 展示 | [Native 应用](../../Programs/Web/client/native-application/README.zh.md)、[插槽](slots.zh.md) | 管理会话选择、视图和草稿状态，提供 React 渲染和可选功能入口 |

[Connection 包](../../Programs/Web/client/connection/README.zh.md) 将 Host 实现放在 `src/host/`，浏览器实现放在 `src/client/`。Host 程序使用其公开的 Host 入口和[共享 Session 协议导出](../../Programs/Web/client/native-session/README.zh.md)。Workspace 记录由 `workspace-protocol` 入口提供。

## 浏览器启动

Web 入口启动 Native 客户端配置档，并安装启用的插件。[Native Web Host](../../Programs/Web/host/native-web-host/README.zh.md) 提供应用和连接地址。[CLI 配置档模板](../../Programs/CLI/src/native-profile-template.ts) 列出默认的 Host 与客户端入口。

## 对话与展示

客户端在选中会话后读取持久化历史，并订阅已接纳的轮次以展示实时输出。它把事件折叠为对话和轨迹视图，再交给 React 渲染。Host 负责持久化消息和模型执行。[Web API 传输](../api-gateway.zh.md) 列出各路由的归属。

侧栏和布局通过可订阅状态共享面板选择。可选功能通过有类型的插槽扩展界面，由插槽拥有者提供渲染所需数据。渲染器订阅展示状态，并通过显式回调转发用户操作。

## 验证

[Native Web 浏览器用例](../../Programs/Web/application/tests/native-scaffold.ts) 使用交付的客户端、可控 Host 和回放数据。[桌面程序](../../Programs/Desktop/README.zh.md) 启动同一个 Native 应用外壳。
