---
description: "用于浏览器渲染订阅、翻译和 DOM 快照的测试辅助函数。"
kind: "package-library"
---

# @redspark/rsh-client-test-runtime

[English](README.md) | 中文

## 概述

这些辅助函数让 DOM 测试使用生产插槽渲染器和状态选择器。测试可传入词典并固定浏览器语言。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

从[共享入口](src/index.ts)导入 `createSlotRenderer`、`bindSnapshotSelector`、`makeTranslate` 或 `registerDomSnapshotSerializer`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

渲染辅助函数来自 [Native 渲染器入口](../../../Programs/Web/client/ui-renderer/src/native.ts)。[DOM 序列化器](src/snapshot.ts)去除快照类名中生成的 CSS Module 哈希。

-----

<a id="model-experience"></a>
## 模型体验

无。这些辅助函数在测试中使用。

#### KV 缓存影响

仅供测试的辅助函数不影响模型请求缓存。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 完整客户端和 Host 行为使用 [Native Web 用例](../../../Programs/Web/application/tests/native-scaffold.ts) 验证。

<a id="dev-note"></a>
### 开发备注

本包仅用于测试，因此不发布不变量伴随入口。

无。
