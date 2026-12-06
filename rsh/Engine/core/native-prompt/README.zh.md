---
description: "原生 profile 可在应用记录最终提示词前组装有序、可撤销的系统提示词 section。"
kind: "package-reference"
---

# @redspark/rsh-native-prompt

[English](README.md) | 中文

## 概述

`dsh-native-prompt` 为原生应用收集具名系统提示词 section。section 按数值顺序渲染，并以名称作为确定性的并列排序依据。应用决定结果文本出现的位置，并在 Session 中记录最终的模型可见提示词。

## 目录

- [配置](#configuration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="configuration"></a>
## 配置

`./native` 入口提供 `promptSections`，并接受可选的 `personaPrefix` 与 `personaSuffix`：存在时必须为非空字符串，且都经过严格的 `{{variable}}` 插值。它们注册为 `deployment:persona-prefix`（顺序 0）与 `deployment:persona-suffix`（顺序 10200）——即 Cordis 提示词注册表使用的名称，因此 Agent 预设注册同名区段即可替换部署人格。其他任何配置字段在加载时失败。同一注册作用域内重复 section 名称会在注册时失败。渲染选择消费作用域可见的贡献；后代同名 section 遮蔽祖先 section，兄弟作用域相互隔离。disposer 只移除创建它的 section，而 Provider 释放会移除所有剩余 section。`complete: true` 的 section 是唯一被渲染的文本；两个可见的 complete section 会使渲染失败。`suppressRuntimeContext(scope)` 隐藏该 scope 及其后代的系统提示词运行时上下文快照。

应用可以向 render(scope, context, additional) 传入请求 Agent 的 scope、可选的 NativePromptRenderContext，以及可选的额外 section。额外 section 仅在该 scope 尚未显示同名 section 时加入。其中的 allowedTools（若存在）是 Session 显式配置的工具 allowlist，并非完整的已发出 schema 集合。依赖模型可见工具的 section 应将此约束与自身作用域内的工具视图结合；没有 context 时，可以只使用该视图。存在 programSchemas 时，它是该操作精确捕获的 PTC 目录，section 必须使用它，而不能重新查询实时注册表。应用仍须在模型分发前记录组装后的文本。

<a id="model-experience"></a>
## 模型体验

注册表自身不发送文本。其 Consumer 在发出请求前渲染当前 section，并且必须先持久化完全组装的系统消息，才能让模型看到它。

#### KV Cache 影响

改变一个已渲染 section 会从首个变更 token 起改变系统消息前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- section 没有 locale 选择、用户界面展示或直接的 Session 写入者。
- 注册表不会自行加载旧提示词插件。

不发布 invariant companion，因为已渲染提示词的所有权仍归消费应用。

<a id="dev-note"></a>
### 开发备注

无。
