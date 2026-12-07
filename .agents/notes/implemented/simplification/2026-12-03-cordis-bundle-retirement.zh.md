# Agent Note: 移除闲置的 Cordis 应用程序组合包

Status: implemented

[English](2026-12-03-cordis-bundle-retirement.md) | 中文

## 问题

CLI 配置已具备 Native 实现，Cordis 的 ACP、SDK 和终端组合包仍留有启动代码。已退役的最小 SDK 组合包、诊断桥接和本地文件引用提供方均没有应用程序消费者。

## 决策

CLI 通过 [Native 配置组合](../../../../rsh/Programs/CLI/README.zh.md) 启动 ACP、SDK 和终端会话。CLI 拒绝启动名 `sdk-minimal`。[Native 文件引用提供方](../../../../rsh/Modules/Official/fs/native-file-reference-local/README.zh.md) 提供本地文件补全。[Native 依赖检查](../../../../rsh/Scripts/verify/verify-native-dependencies.ts) 拒绝所有 Native 入口导入 Cordis。

Web 设置领域、模型页面、右侧栏注册表和主题包均未声明 Cordis 依赖。Schema 测试直接覆盖共享操作，右侧栏注册表返回自己的释放函数，主题样式测试通过启动和停止 Native Host 验证样式生命周期。

Native Host 目录选择器提供目录浏览和操作系统对话框两种能力。测试使用应用采用的同一套文件系统操作和 Native 提供方。

## 备选方案

保留兼容组合包会在受支持的 CLI 配置之外保留独立启动路径。

## 影响

[录制会话测试](../../../../rsh/Docs/testing.zh.md)验证 Native 应用的启动与运行行为。
