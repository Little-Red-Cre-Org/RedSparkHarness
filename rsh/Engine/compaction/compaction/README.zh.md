---
description: "面向后端实现者与部署方的共享压缩约定：会话压缩做什么、何时使用，以及如何实现后端。"
kind: "package-reference"
---

# @redspark/rsh-compaction

[English](README.md) | 中文

## 概述

压缩服务定义为 Native Host 提供统一接口，支撑自动压力检测、服务商上下文溢出恢复和用户的 `/compact` 命令。Provider 通过 Program 当前的 Session 所有者写入。Session 日志保留被替换的历史，以及后续请求读取的摘要。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

挂载 [compaction-basic](../compaction-basic/README.zh.md) 获取压力压缩和溢出恢复，挂载 [command-compact](../command-compact/README.zh.md) 获取交互式空闲压缩。其他 Provider 实现 `NativeCompactionOperations`，并在 Host 作用域提供 `compaction`。可从 `@redspark/rsh-compaction` 或 `@redspark/rsh-compaction/native` 导入服务类型。客户端和传输代码可从 `@redspark/rsh-compaction/checkpoint` 导入检查点来源及类型。

<a id="understand-the-implementation"></a>
## 理解实现

`compactIfNeeded(owner, trigger, signal)` 在已打开的轮次内运行。`compactNow(owner, signal, sourceCommandId?)` 使用所有者的空闲 Session 操作，并在压缩尝试关闭后将其持久化。`exempt(scope)` 为指定作用域及其后代关闭两个入口。替换用的用户消息与事务事件携带相同的压缩标识。事件字段、持久化及错误码见[压缩子系统](../../../Docs/subsystems/compaction.zh.md)。

<a id="tool-pairing-boundaries"></a>
### 工具调用配对边界

`toolPairingBalancedBefore(session, seq)` 和 `toolPairingBalancedAfter(session, seq)` 要求序号指向当前呈现层节点，并拒绝孤立的工具结果。配对状态按 Session 的呈现层顺序缓存，替换后重建。只有能保留工具调用和结果配对的位置才适合切分。

<a id="runtime-invariants"></a>
### 运行时不变量

诊断用 Native Host 从 `@redspark/rsh-compaction/invariant` 调用 `registerInvariant(invariants, activeSessions)`。检查涵盖事务与命令标识、所属轮次、检查点来源，以及摘要和裁剪事件列出的早期节点顺序。诊断接入时会回放已有所有者，并用 `session/end-seed` 识别继承的未关闭事务。所有者分离时解除追加检查。

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面；它们从共享词汇逐步进入随附后端与决策证据。

- [压缩子系统参考](../../../Docs/subsystems/compaction.zh.md)——压缩词汇、结果与生成的 API。
- [压缩基础后端](../compaction-basic/README.zh.md)——自动与按需压缩的随附后端。
- [工具结果修剪器](../compaction-tool-result-pruner/README.zh.md)——先修剪超大工具输出的可选配套工具。
- [面向用户的 /compact 命令](../command-compact/README.zh.md)——按需触发压缩的入口。
- [Token meter](../../llm/token-meter/README.zh.md)——决定何时压缩的测量服务。
- [压缩能力 seam Agent Note](../../../../.agents/notes/implemented/feature/2026-06-18-compaction-capability-seam.zh.md)——拆分及 session/llm 依赖的依据。

-----

<a id="model-experience"></a>
## 模型体验

### 调用后端时的会话历史

#### 模型看到的内容

成功的后端会用一条 user 角色摘要检查点替换较早表层范围——一条携带 `surfaceOp: { op: 'replace', startSeq, endSeq }` 的 `user/message`。原始事件仍会记录，但不再出现在派生模型消息中；seam 本身不执行改写。

#### Token 影响

该 Service Definition 不会直接产生 token。后端用一份摘要换取多个原本保留的历史 token，并保持近期尾部不变。

#### KV Cache 影响

成功的后端替换会使从第一个被遮蔽的历史 token 起的复用失效；seam 本身不会改变请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明无论加载哪个后端，压缩都无法做到的事；它们是当前包约束。

- **面向用户的命令，而非模型工具**——压缩由 `/compact` 命令与自动压力触发；不会注册面向模型的压缩工具。
- **部分单元溢出不在约定内**——平衡摘要压缩无法拆分一个不可分单元。当闭合工具对中可移除的主要部分是承载文本的工具结果时，可选剪枝配套服务仍可修复该工具对；无法压缩大型非工具节点，或不可剪枝剩余部分过大的工具单元。
- **单独接近窗口大小的 envelope 不属于表层压缩工作**——压缩缩减派生历史，绝不缩减系统提示词、工具或会话前缀。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确不具权威性；已交付行为以上文、包代码与所链接的 Agent Note 为准。

- **面向模型的工具，尚未决定**——压缩目前仅限用户命令。面向模型的压缩工具仍是开放问题；它需要自己的 schema，并与现有命令路径协调。
- **模板与远程后端，尚未决定**——`SummaryResult` 约定已带有未标记的 `rawOutput` 变体，供不通过 选定的模型流 识别调用的摘要器使用，但此类后端尚未随附。
- **`/compact` 的范围参数，尚未决定**——无参数形式使各命令适配器的行为保持稳定；

</details>
