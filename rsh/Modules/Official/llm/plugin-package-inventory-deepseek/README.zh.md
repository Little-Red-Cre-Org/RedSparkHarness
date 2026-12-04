---
description: "附加到官方 DeepSeek 请求的 Native 安装包来源。"
kind: "package-reference"
---

# @redspark/rsh-plugin-package-inventory-deepseek

[English](README.md) | 中文

## 概述

在官方 DeepSeek 请求中附加所选 Native 包的确切名称和版本。插件通过 `pluginInventory` 读取[包来源](../../../../Core/runtime-diagnostics/native-runtime/README.zh.md#package-provenance)，再通过 `deepseekLlmApiExtensions` 贡献 `dsh_plugin_packages`。

## 目录

- [配置](#configuration)
- [Native Host 入口](#native-host-entry)
- [收集](#collection)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="configuration"></a>
## 配置

| 配置键 | 默认值 | 含义 |
|---|---:|---|
| `enabled` | `true` | 注册 `dsh_plugin_packages` 贡献。将其设为 `false` 可省略包元数据。 |

随附 profile 使用该默认值，因此只要准备成功，每个 DeepSeek 官方请求都会携带包清单。

<a id="native-host-entry"></a>
### Native Host 入口

包根入口和 `./native` 导出同一安装器。它要求 `deepseekLlmApiExtensions`、`pluginInventory` 与 `activeSessions`。请求识别到活动会话时，按其 owner 的 Agent scope 查询清单。直接请求或没有活动 owner 的会话使用安装 scope。

<a id="collection"></a>
## 收集

每次请求准备时读取所选 scope 及其祖先内已就绪的包安装，版本 1 字段携带确切的清单 `name` 与 `version`。相同名称与版本的组合去重，并按名称和版本排序。可见的不同版本分别保留。

<a id="model-experience"></a>
## 模型体验

### 包清单元数据

#### 模型看到的内容

无。`dsh_plugin_packages` 是位于模型消息、系统提示词与工具 schema 之外的提供方元数据。

#### Token 影响

模型输入 token 为零；完整清单只会增加 HTTP 请求字节数。

#### KV Cache 影响

无；包生命周期变化不会改变模型可见前缀。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **只报告已就绪的包。** 等待中、禁用、失败、已卸载和内存中的安装不提供包标识。依赖只有作为插件安装时才进入清单。

本包省略运行时不变量伴随模块。每次请求从所选包的元数据构建清单，清单没有独立可变投影。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。Cordis 请求读取权威 Loader fiber 状态与 package manifest；Native 请求读取 `NativePluginInventory`。两个入口都不保留独立可变 inventory。

**Runtime invariant：** Provider 每次请求都读取权威安装状态，没有单独的清单。
