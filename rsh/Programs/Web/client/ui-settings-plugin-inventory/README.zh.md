---
description: "Native Web 插件标签页的只读安装清单。"
kind: "package-reference"
---

# @redspark/rsh-client-ui-settings-plugin-inventory

[English](README.md) | 中文

## 概述

**插件列表**标签页展示当前 Native Host 的安装项。可按插件名称或条目 ID 搜索，展开卡片可查看完整标识和状态。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制和延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在设置中打开 **插件 → 插件列表**。首次选中标签页时读取经过认证的宿主安装清单。请求失败后可重试同一读取操作。

-----

<a id="understand-the-implementation"></a>
## 理解实现

[Native 入口](src/native-ui.tsx)注册本地化的 `settings.plugins.tab` 贡献项，通过 `clientSlots` 监听插槽的声明和移除，并在组件挂载时调用 `clientNativeSession.pluginInventoryList`。清单将已释放的安装项显示为停用。

-----

<a id="further-exploration"></a>
## 进一步阅读

- [Native Web Session 控制器](../../api/native-web-session-controller/README.zh.md)提供经过认证的安装清单。
- [Native 应用](../native-application/README.zh.md)负责设置导航与插件区域。

-----

<a id="model-experience"></a>
## 模型体验

无。标签页展示宿主的安装状态，不提供模型上下文。

#### KV Cache effect

读取安装清单不影响模型请求缓存。

## 已知限制和延后工作

<a id="known-limitations-and-deferred-work"></a>

- 每次挂载设置或重试时，标签页读取一份当时的安装清单。宿主清单不含预设装配。

<a id="dev-note"></a>
### 开发备注

标签页渲染单份宿主响应，因此不发布 invariant companion。
