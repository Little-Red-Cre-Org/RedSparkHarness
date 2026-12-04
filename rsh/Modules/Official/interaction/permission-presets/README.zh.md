---
description: "面向用户的权限预设：供选择、配置或排查把沙箱模式与审批策略捆绑在一起的 Permissions 选择器的用户与维护者阅读。"
kind: "package-reference"
---

# @redspark/rsh-permission-presets

[English](README.md) | 中文

## 概述

权限预设让用户通过一个选择器同时应用沙箱模式和审批策略。部署可以配置具名预设以及新建会话的默认预设；更改该默认值不会影响现有会话，内置预设表包含 `workspace-write` 和 `danger-full-access`。如果当前组合不匹配任何预设，客户端会显示推导出的 `custom` 状态，但用户不能选择或持久化它；切换预设只会更改实际值不同的设置。`/permission` 命令用于报告或更改当前预设，而沙箱执行和审批处理仍由不同的执行机制负责。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在选定的 Native 根作用域挂载 `@redspark/rsh-permission-presets`，并提供活动 Session、Agent、沙箱策略和审批服务。配置中的 `presets` 表将名称映射为 `sandbox` 和 `approval` 设置，并可定义显示名称和描述。Web 的权限选择器提供当前选项。装有命令服务的组合也可使用 `/permission <preset>`；无参数时显示当前值和选项。

-----

<a id="understand-the-implementation"></a>
## 理解实现

写入只使用 Program 选定的可写根 Session。选择记录和变动的策略字段作为一组事件接收，然后统一持久化。旧 Session 仅补齐缺失的事实。以前配置过的预设名保留在日志中，当前值根据生效的策略推导。诊断伴生检查可复核历史中的选择标识，并拒绝写入不在当前预设表中的新选择。

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从预设词汇逐步进入执行旋钮与设计依据。

- [沙箱切换设计 Agent Note](../../../../../.agents/notes/implemented/feature/2026-07-06-sandbox.zh.md)——沙箱模式与审批策略如何组合与切换。
- [审批子系统参考](../../../../Docs/subsystems/approval.zh.md)——此服务捆绑的审批策略旋钮。
- [交互组映射](../README.zh.md)——相邻的命令、审批与问答包。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 `dsh-native-approval` 和 `dsh-tool-bash`：二者渲染由此服务的旋钮事件所选择的审批策略提示词、切换通知与经沙箱执行的工具结果；`permission/preset` 本身只写入日志。

#### KV Cache 影响

不会直接使缓存失效；具名消费方拥有所有请求前缀变更。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明预设服务不提供什么。它们是当前包约束，不是权限系统对比。

- **只组合两个机制级旋钮**：预设选择沙箱模式和审批策略；agent（智能体）／profile 选择尚未纳入 `PresetSpec`。
- **`custom` 只能推导得出**：调用方可以从不匹配的旋钮组合切换出去，但无法通过此服务选中或持久化一个名为 `custom` 的预设。
- **预设表是进程级配置**：配置在插件生命周期内固定；更改可用预设必须重新加载插件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
