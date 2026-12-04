---
description: "为 Agent 预设注册前缀和后缀提示词。"
kind: "package-reference"
---

# @redspark/rsh-native-persona

[English](README.md) | 中文

## 概述

`dsh-native-persona` 在 Agent 预设作用域的提示词注册表上登记 persona 前缀和后缀。

## 目录

- [配置](#configuration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="configuration"></a>
## 配置

该行接受共享的 persona 配置：必需的 `prefix`、可选的 `suffix`，以及可选的 `complete` 和 `includeRuntimeContext`。它必须安装在能够读取 `promptSections` 的预设作用域里。Native 的 web 和 TUI 模板把它安装在 `standard` 和 `minimal` 作用域上。

前缀和后缀使用同名槽位覆盖该作用域的部署默认值。卸载后恢复上层槽位，并解除该预设对运行时上下文的抑制。

<a id="model-experience"></a>
## 模型体验

前缀和后缀成为该预设作用域内代理的 persona 系统提示词段落。消费方应用渲染它们并记录组装后的提示词。

#### KV Cache effect

修改前缀或后缀会改变该预设作用域渲染出的系统提示词。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- `complete` 会替换其余可见提示词段落。`native-headless` 把这段文本当作整份系统提示词。
- `includeRuntimeContext: false` 会抑制该 scope 及其后代 Agent 的系统提示词运行时上下文快照。

不发布 invariant 伴随包。提示词所有权仍属于消费方应用。

<a id="dev-note"></a>
### 开发备注

`promptSections` 提供段落名称和排序。预设的安装生命周期负责释放每项注册。
