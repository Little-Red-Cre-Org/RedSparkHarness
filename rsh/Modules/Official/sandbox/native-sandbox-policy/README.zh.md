---
description: "原生 profile 可为每个感知 Session 的文件系统变更选择显式 sandbox mode 和工作区根目录。"
kind: "package-reference"
---

# @redspark/rsh-native-sandbox-policy

[English](README.md) | 中文

## 概述

Native 策略 Provider 为文件写入和受限进程解析当前 Session 的模式与工作区。配置必须提供明确的默认模式和绝对工作区路径。记录 `sandbox/mode` 覆盖后，下次调用即采用该模式。

## 目录

- [配置](#configuration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="configuration"></a>
## 配置

`mode` 和 `workspaceRoot` 均为必填。`workspaceRoot` 必须为绝对路径，未知字段会拒绝 profile 激活。原生服务提供 `sandboxPolicy`；sandboxing 文件系统 Provider 会在激活前要求它。`explicitSandboxMode(session)` 返回最新记录的 `sandbox/mode`；该 Session 从未记录时不返回值，也不用部署模式代替。

一次性 [Headless 应用](../../../../Engine/core/native-headless/README.zh.md#configuration) 可为当前根 Session 绑定额外可写目录。无 Agent 调用和委派 Session 各自解析策略。绑定生效期间，Session 沙箱模式保持固定，直至应用释放绑定。

<a id="model-experience"></a>
## 模型体验

该策略不直接发送文本。Consumer 工具或文件系统将被拒绝的变更映射为面向模型的结果，并由所属应用记录该结果。

#### KV Cache 影响

该包不添加或重排请求内容。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 部署模式是 profile 级的。Session 的 `sandbox/mode` 事件会替换之后的读取结果，本包不写入该事件。
- 它只限制文件系统 bridge 决策，不是操作系统隔离机制。

不发布 invariant companion，因为策略解析只有一个所属 Provider，且没有独立持久化观测。

<a id="dev-note"></a>
### 开发备注

无。
