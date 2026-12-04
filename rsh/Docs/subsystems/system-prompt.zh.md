# System Prompt

[English](system-prompt.md) | 中文

[Native 提示词注册表](../../Engine/core/native-prompt/README.zh.md) 排列活动 Agent 可见的区段。贡献可提供完整区段、文本变量和运行上下文。模型可见消息写入日志之前，所有已配置变量均完成解析。

## 模型请求

[Headless](../../Engine/core/native-headless/README.zh.md) 在派发前捕获选定的工具架构和已接纳的上下文。系统提示词更新和运行上下文记录在 [Session](session.zh.md) 中，模型请求可通过该日志重建。
