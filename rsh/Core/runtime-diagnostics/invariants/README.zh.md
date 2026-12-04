---
description: "用于实时组合的运行时不变量检查：运行包自有检查的注册表服务，供用户和维护者选择、配置或排查。"
kind: "package-reference"
---

# @redspark/rsh-invariants

[English](README.md) | 中文

## 概述

`dsh-invariants` 在 RedSpark Harness 组合中运行包自有的运行时检查——不变量：任何包都可以发布一个 `./invariant` 配套入口，在组合运行期间验证其自身的持久关系（权威事件流与可变快照）。检查自动运行，失败的检查会报告归因到拥有被违反关系的包的 `InvariantError`。需要带全局开关与包名过滤器的自检诊断时选择它；标准 agent（智能体）组合已挂载它及四个核心配套入口，而单独加载服务不会安装任何检查。

仅 Host 的 `./native` 入口在原生 profile 上提供 `invariants`。它使用同一套 `enabled`、`package_allowlist` 和 `package_blocklist` 规则，错误的模式会在 profile 解析时失败。原生 installer 拿到的是注册期结束时一并释放订阅和资源的 host，而不是 Cordis 子 context。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>

## 使用本包

当 profile 选用运行时诊断时，安装 Native 插件。包的伴随模块导出 `registerInvariant`，并使用提供的 Host 订阅观察值和管理资源清理。

<a id="understand-the-implementation"></a>

## 理解实现

注册表预留一个包名、解析选择过滤器，并在注册项或其 Host 关闭时释放资源。参见[不变式子系统](../../../Docs/subsystems/invariants.zh.md)。

<a id="model-experience"></a>
## 模型体验

无。作为观察者，本包验证请求但从不改写其上下文。

#### KV Cache 影响

检查只观察已组装的请求与持久状态，不修改请求内容，因此提供方缓存复用与底层组合产生的结果完全一致。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明注册表何时不合适或需要特别运维。它们是当前包约束，不是任务积压。

- **过滤器在服务生命周期内固定**——`enabled`、`package_allowlist` 与 `package_blocklist` 在启动时编译一次；更改它们需要执行 Cordis 插件重新加载。
- **仅实时配套入口会遗漏重载前的操作**——只观察实时操作的配套入口无法重建自身重新加载前开始的操作；由会话支撑的配套入口从持久事件重建 baseline。
- **请求重建只覆盖 loop 构建的请求**——`dsh-agent-loop` 配套入口只重建 loop 显式构建的请求；直接一次性 LLM 调用即使由调用方冻结或附加会话 id，仍不在此约定内。
- **没有配套入口就没有检查**——注册表自身不携带产品检查；只挂载服务的组合观察不到任何行为。

本包省略运行时不变量伴随模块。注册表执行各包持有的检查，自身不持有独立的产品状态。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
