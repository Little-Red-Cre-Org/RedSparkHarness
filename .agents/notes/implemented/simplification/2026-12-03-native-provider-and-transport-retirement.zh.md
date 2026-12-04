# Agent Note: 可选提供方与 ACP、SDK 服务端仅使用 Native

Status: implemented

[English](2026-12-03-native-provider-and-transport-retirement.md) | 中文

## 问题

SQLite 存储、全消息会话标题和 Perplexity 搜索在 Native 提供方之外各自维护一套 Cordis 注册。应用配置采用 Native 服务端后，ACP 和 SDK 仍发布 Cordis 服务端。

## 决策

SQLite、全消息标题和 Perplexity 包发布 Native 提供方。SQLite 保留存储格式和数据库所有权，标题提供方保留持久标识并在发送请求前记录模型输入，Perplexity 保留从启动环境读取密钥以及取消搜索的能力。

ACP 和 SDK 配置使用 [Native ACP 服务端](../../../../rsh/Programs/ACP/packages/native-acp/README.zh.md) 和 [Native SDK 服务端](../../../../rsh/Programs/SDK/packages/native-server/README.zh.md)。对应的 Cordis 服务端退出工作区。

Web 构建和监视流程生成 Native 浏览器资产。Cordis 浏览器外壳、静态路由插件与浏览器热更新插件退出工作区。构建检查保留仍发布兼容工厂的包所需的模块标识清单。

Native 外部应用提供方将应用目录、图标和启动处理程序挂载到 Host 路由表。回环测试覆盖路由接入、请求拒绝、连接断开与卸载。

会话遥测直接构建其服务定义与记录。Host 构建不再运行 Typert 生成器。Workspace Files 发布 Native 记录与辅助函数入口。

录制会话测试使用 Native 场景适配器。闲置的 Cordis ACP 回放启动器及其补丁已移除。快照元数据、已提交的会话代际与共享夹具规范化保留原路径。

Native Web 资源提供方通过 `clientNativeResources` 注册。Slot 钩子读取共享注册表，卸载贡献方时释放其流注册。

浏览器模块包保留清单解析器和模块表。退役的 Loader 图 Host 与注册插件退出构建。

## 备选方案

保留兼容入口会为受支持的 CLI 配置无法选用的启动路径继续维护独立注册和测试。

## 影响

[Native ACP 生命周期测试](../../../../rsh/Programs/ACP/packages/native-acp/tests/lifecycle.e2e.ts) 覆盖自动化协议和资源清理。[Native SDK 文本轮次回放](../../../../snapshots/native-sdk/text-turn.snapshot.ts) 检查会话持久化以及携带父子会话标识的通知。已提交的会话代际数据保留在原路径。
