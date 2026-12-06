---
description: "供 Native Web 客户端与 Host 使用的工作区文件与版本控制类型和有界文本分页。"
kind: "package-library"
---

# @redspark/rsh-api-workspace-files

[English](README.md) | 中文

## 概述

使用共享传输类型描述文件预览、目录列表和版本控制的状态与补丁。Host 可切出一个文本分页，无需保留其余文件内容。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

从 [`./native-types`](src/types.ts) 导入数据类型。从 [`./native-helpers`](src/native-helpers.ts) 导入文本分页函数。

-----

<a id="understand-the-implementation"></a>
## 理解实现

[Native Web 会话控制器](../native-web-session-controller/README.zh.md) 校验请求权限，再通过选定的文件系统读取。分页函数只保留请求的窗口和确认是否到达末尾所需的输入。

-----

<a id="model-experience"></a>
## 模型体验

无。本包发布数据类型和分页辅助函数。

#### KV 缓存影响

辅助函数不会向模型请求加入文本或元数据。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 文件系统路径解析、授权和上限由调用方 Host 负责。

<a id="dev-note"></a>
### 开发备注

本包仅提供传输类型和分页辅助函数，因此不发布不变量伴随入口。

无。
