# 快速入门

[English](index.md) | 中文

请先[启动桌面端](../../../../README.zh.md#run)。通过 [Native Web 开发 profile](../../../../README.zh.md#development)运行时，操作步骤相同。

## 配置模型

打开**设置 → 模型**，输入 [DeepSeek API 密钥](https://platform.deepseek.com/)并保存。模型路由会立即可用，不需要重启服务器。

[模型配置指南](./providers.zh.md)介绍其他提供方和自定义 OpenAI 兼容端点。

## 选择工作区

点击**选择工作区**，添加并选中项目目录。选中工作区后即可使用会话输入框。

## 运行任务

启动一个会话并发送：

> Summarize this repository and identify its main packages.

Agent 可以读取和编辑工作区文件、运行命令、委派任务并维护计划。当前权限策略要求审批时，应用会先询问。

## 继续使用

- [配置模型](./providers.zh.md)
- [使用 Python SDK](./python-sdk.zh.md)
- [使用其他 CLI 模式](../../../Programs/CLI/README.zh.md)
- [开发插件](../develop/basic/index.zh.md)
