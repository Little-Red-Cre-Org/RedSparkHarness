---
description: "Native Web 视图共用的对话类型、工具记录和中英词典。"
kind: "package-library"
---

# @redspark/rsh-client-ui-conversation

[English](README.md) | 中文

## 概述

使用共享记录类型统一对话和轨迹视图的数据。类型化词典提供对话操作与内容的标签。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

<a id="native-target-types"></a>
- [`./native-types`](src/native-types.ts) — 对话事件、记录、请求检查与输入触发器类型。
- [`./tool-records`](src/tool-records.ts) — 工具调用、结果及共享的消息图片加载类型。
- [`./conversation-copy`](src/conversation-copy.ts) — 中英对话词典。

-----

<a id="understand-the-implementation"></a>
## 理解实现

[Native 应用](../native-application/README.zh.md) 拥有输入区和对话视图。[轨迹包](../ui-trajectory/README.zh.md) 使用同一组类型，并维护自己的展示逻辑。视图通过所属模块提供的回调加载已授权的图片。

-----

<a id="model-experience"></a>
## 模型体验

无。这些导出提供记录与界面词典，不构建或发送模型请求。

#### KV Cache 影响

词典和记录类型不影响服务提供方的提示缓存。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 本库定义展示数据。草稿、消息提交和历史加载由 Native 应用负责。

<a id="dev-note"></a>
### 开发备注

本库只定义共享类型及界面词典，因此不发布不变量伴随入口。
