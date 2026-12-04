---
description: "为配合取消的工具调用设置协作式时间上限，并在超时流程完成后映射为清晰的模型错误，供选择或排查此插件的用户与维护者阅读。"
kind: "package-reference"
---

# @redspark/rsh-tool-call-timeout-policy

[English](README.md) | 中文

## 概述

Native 配置挂载此策略，为声明预算的工具启用协作式截止时间，并在工具结束后报告结构化超时。工具通过 Native 贡献项的 `timeoutMs` 声明预算。`run_code` 程序内的调用也经过同一注册表。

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

自定义配置在选定的 `tools` 注册表作用域内挂载 `@redspark/rsh-tool-call-timeout-policy`。安装项接受空配置。

-----

<a id="understand-the-implementation"></a>
## 理解实现

策略通过 `tools.aroundExecution` 收到冻结的工具声明，仅在工具声明预算时传入衍生的截止时间信号。若策略的截止时间率先生效，无论工具完成还是拒绝，均返回 `Error: tool call timed out after <ms>ms` 和 `{ name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' }`。调用方取消时遵循注册表原有的取消行为。先注册的执行策略包裹后注册的策略。

该策略没有不变量伴生检查，因为除了单次工具调用，它没有自有 Session 事件或可变关系。

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从工具调用流水线逐步进入超时库拆分、被执行的限时与 guard 组映射。

- [超时截止时间库 Agent Note](../../../../../.agents/notes/implemented/architecture/2026-07-06-timeout-deadline-library.zh.md)——时序／终止拆分以及截止时间为何只通知。
- [Web 工具配置](../../web/tool-web/README.zh.md#configuration)——策略所执行的 `dsh-tool-web` 的 `fetchTimeoutMs`／`searchTimeoutMs` 预算。
- [guard 组映射](../README.zh.md)——同组的 guard 包与循环卫生家族。

-----

<a id="model-experience"></a>
## 模型体验

### 条件工具结果

#### 模型看到什么

此插件不添加提示词或 schema。如果已声明的截止时间先到且下游取消完成，它会用 `Error: tool call timed out after <ms>ms` 与结构化 `TOOL_TIMEOUT` 错误替换提供方结果；否则原结果保持不变。永不完成的下游调用无法产生超时结果。

#### Token 影响

未超时的调用不会增加 token。超时会添加一条会被保留的简短错误结果，并可防止体积更大、较晚返回的提供方结果进入上下文。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明策略何时不合适。它们是当前包约束，不是任务积压。

- **协作式，绝不是硬终止**——截止时间只通过 衍生信号 通知；忽略该信号的工具不会在超时时停止，包装层仍停留在 `await next()` 内，模型要等下游完成后才可能收到超时结果。
- **没有统一预算**——只有声明 `timeoutMs` 并将其放在 `NativeToolContribution` 上的工具才会获得截止时间；未声明工具（随附的 `bash`、`read`、`write`、`edit` 有意不声明）没有注册表级默认值。
- **原生预算由各工具自行选择**——保留内部计时器但不声明 `timeoutMs` 的原生工具仍报告其自身的错误形态；`dsh-tool-fs-search` 在声明的预算之后保留内部计时器作为兜底。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：开放问题与尚未决定的探索方向。它明确不具权威性——已交付的行为、限制与既定理由以上文、包代码和相关 Agent Note 为准。


</details>
