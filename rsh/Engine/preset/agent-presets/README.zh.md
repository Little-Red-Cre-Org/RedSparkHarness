---
description: "按 preset cordis.yml 文件进行按会话的 agent（智能体）组装，供选择、配置或排查 agent preset 的用户与维护者阅读。"
kind: "package-reference"
---

# @redspark/rsh-agent-presets

[English](README.md) | 中文

## 概述

Agent Presets 提供按会话选择的工具、提示词和其他安装项。多个会话可以租用同一个已安装的 preset 代际。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

Native profile 安装 `@redspark/rsh-agent-presets` 并通过 `config.default` 选择新会话的默认 preset。CLI 先读内置目录，再读 `$RSH_HOME/.agent-presets`。重复 ID 使用内置定义。每个目录可包含 `preset.yml` 显示元数据和 `agent.native.json` 安装列表。

有权限的用户可把已就绪的模板复制到新的用户目录。复制保留目录内容，支持指定新名称，目标 ID 已存在时失败。用户可以移除自己的 preset，内置目录保持只读。已有会话在首次接受模型请求后锁定选定的 preset。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

[Native 注册表](src/native-registry.ts) 颁发精确到代际的租约。安装项卸载时关闭该代际的新租约，并等待所有归属会话释放租约。[目录管理](src/native-storage.ts) 校验文件和清理失败的复制。会话持久记录由 [选择事件](src/selection-events.ts) 定义。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [CLI profile](../../../Programs/CLI/README.zh.md#profiles)——作用域与安装项配置。

<a id="model-experience"></a>
## 模型体验

模型看到由所选安装项提供的工具 schema、提示词段和能力。

#### KV Cache 影响

活跃租约绑定同一个组合，其他会话选择不同的组合时不影响它的请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 文件校验仅检查持久配置。依赖注册和安装失败由 Host 在加载组合时报告。
- 已接受首个模型请求的会话不能改选 preset。

本包省略运行时不变量伴随模块。发现阶段验证 preset 目录，选定的安装世代由租约注册表持有。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护说明</summary>

无。

</details>
