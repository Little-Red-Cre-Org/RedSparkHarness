---
description: "Native Client 的 React 挂载与作用域插槽渲染。"
kind: "package-reference"
---

# @redspark/rsh-client-ui-renderer

[English](README.md) | 中文

## 概述

Native Client 渲染器把选定的应用挂载到 React 根节点，并为 Client 插件提供插槽运行时。

## 目录

- [使用这个包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 Native Client profile 中选用该包。`./native` 入口提供 `clientSlots` 和 `clientRenderer`。UI 插件通过 `clientSlots` 注册根插槽和子插槽。应用通过 `clientApplication` 提供渲染函数，Client 启动代码将其与挂载容器传给渲染器。

应用提供共享的 React、React DOM 和 `@redspark/rsh-client-ui-slots`。Client 测试可从 Native 入口导入 `createSlotRenderer` 与 `bindSnapshotSelector`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

挂载返回幂等的卸载函数。如果首次渲染抛出异常，渲染器会先释放 React 根节点，再传播错误，使其他组合仍可使用该容器。

插槽贡献接收插槽所有者声明的作用域数据与操作。渲染器将可观察源提供为 selector hook。等待可能稍后出现的插槽时，将返回的清理函数注册为 Native effect。贡献所有者一旦发出取消信号，关闭流程便会取消等待中的注入。

-----

<a id="further-exploration"></a>
## 进一步探索

- [插槽定义与作用域类型](../ui-slots/README.zh.md)
- [Native Web Client 架构](../../../../Docs/subsystems/web-client.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

无。该包只挂载 Client 视图，不注册模型输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **视图需要已注册的 Client 插槽。** 已安装的 Client 贡献提供 Host 请求和模型输出。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作笔记（点击展开）</summary>

无。

</details>

不发布不变量配套入口。插槽运行时负责接收贡献并管理 React 根节点，渲染测试直接观察插槽和根节点的清理。
