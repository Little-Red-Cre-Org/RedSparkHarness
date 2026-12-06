# Agent Note: Native 文档入口

Status: implemented

[English](2026-12-06-native-documentation-entrypoints.md) | 中文

## 问题

产品 README、贡献者指南和 Web 参考描述了不同的启动及扩展路径。旧验收报告和迁移调查可能把读者引向已删除的 Cordis 应用。

## 决策

[根 README](../../../../README.zh.md)以桌面端为首要入口。[开发指南](../../../../rsh/Docs/development.zh.md)负责构建前置条件和编译布局。[Web Client 参考](../../../../rsh/Docs/subsystems/web-client.zh.md)引导读者了解 Native Connection、slot 和会话展示。包 README 链接这些参考，并记录自己的安装及导出方式。文档站把未收录文件和编辑入口指向 RSH 仓库，使读者能找到指南对应的源码。 [贡献说明](../../../../CONTRIBUTING.zh.md)邀请外部 PR，并使用本仓库的 Issues 收集报告、提案与模块分享。

移除入口已无活跃调用方的开发说明。保留 [Native 配置迁移参考](../../../../rsh/Docs/native-config-migration.zh.md)，因为启动器诊断仍引用它，已有的 Harness home 也仍可使用其中的恢复办法。[桌面端产品决策](../architecture/2026-11-21-desktop-only-retires-browser-web.zh.md)记录了应用划分。

## 考虑过的替代方案

**保留退役入口的并行开发指南。** 读者必须自行判别哪套说明适用于当前检出。故障复盘和归档 Agent Note 保留事件及决策证据。

## 后果

文档站、中英文 README 和贡献者指南指向相同的 Native 入口。今后变更应用或传输时，同步更新负责该主题的参考页和关联入口。
