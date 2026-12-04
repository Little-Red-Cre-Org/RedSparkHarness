---
description: "面向组合压缩（compaction）部署场景的工具输出修剪：选择大小限制或排查超大工具结果为何被缩短。"
kind: "package-reference"
---

# @redspark/rsh-compaction-tool-result-pruner

[English](README.md) | 中文

## 概述

Native 工具结果裁剪器保留超大文本的头尾，并保持富内容块的相对顺序。它替换当前结果，同时在 Session 日志保留原始结果。裁剪不调用模型。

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

将 `@redspark/rsh-compaction-tool-result-pruner` 与 [compaction-basic](../compaction-basic/README.zh.md) 一同挂载，并在作用域内使用同一个 token 计量器。压缩触发条件满足后，Provider 先裁剪再选择摘要范围。重新测量后，请求可能无需摘要便降至压力阈值以下。

`thresholdChars`、`headChars` 和 `tailChars` 默认分别为 8192、4096 和 1024 个 Unicode 码点。保留文本和标记共用上限，非文本块不计入。按码点裁剪可能拆分字素簇。校验规则见[配置字段](src/types.ts)。

<a id="understand-the-implementation"></a>
## 理解实现

`NativeToolResultPrunerOperations.pruneSession(owner)` 在每次单节点替换前写入一个 `compaction/prune` 事件，记录被替换节点的计量值。替换保留原有的工具标识、元数据和来源序号。token 计量器使用该数值扣除原节点开销。Provider 同步运行，若所有者拒绝后续替换，此前的替换仍保留在日志中。事件字段见[压缩子系统](../../../Docs/subsystems/compaction.zh.md)。

<a id="runtime-invariants"></a>
### 运行时不变量

本包省略运行时不变量伴生检查，因为[压缩诊断](../compaction/README.zh.md#runtime-invariants)负责校验被替换的范围。Provider 与诊断使用同一个持久化裁剪事件。

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面；它们从消费后端逐步进入共享 seam 与定价服务。

- [压缩基础后端](../compaction-basic/README.zh.md)——在压缩前修剪超大工具输出的后端。
- [压缩 seam](../compaction/README.zh.md)——本包接入的压缩约定。
- [压缩子系统参考](../../../Docs/subsystems/compaction.zh.md)——压缩词汇、结果与服务行为。
- [Token meter](../../llm/token-meter/README.zh.md)——判定修剪是否缓解压力的测量服务。

-----

<a id="model-experience"></a>
## 模型体验

### 已剪枝的工具结果

#### 模型看到的内容

一旦满足压缩触发条件，后续请求看到的将是保留的头部、`\n\n[... tool result middle pruned ...]\n\n` 和保留的尾部，而非被移除的文本。富内容块保持原有顺序。模型不会看到原文的第二份副本。

#### Token 影响

每个已改写工具结果最多包含 `thresholdChars` 个文本码点。剪枝本身不会发起模型调用；重新测量的请求低于压力阈值时，compaction-basic 会跳过摘要，否则摘要器会读取已剪枝的表层。

#### KV Cache 影响

替换较早的结果会使从第一个改变的 token 起的复用失效。当其路由、envelope 与之前的历史保持一致时，已剪枝前缀可以复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明修剪何时不合适，或何时需要特别注意；它们是当前包约束。

- **字符预算不是 token 预算**——不同提供方的 token 密度各异，因此 `tokenMeter` 仍负责判定修剪是否缓解了请求压力。
- **剪枝只基于语法**——它保留开头与结尾，不解释中间哪些行在语义上重要。
- **字素簇可能被拆分**——按码点切片可保护代理项对，但不会执行考虑区域设置的字素簇分割。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确不具权威性；已交付行为以上文、包代码与所链接的 Agent Note 为准。

- **语义化中间选择，尚未决定**——剪枝盲目保留头部与尾部；判断中间哪些行重要需要模型或结构化启发式，两者都未随附。
- **基于 token 的预算，暂缓**——预算以 Unicode 码点计；改为基于 token 的预算需要 token meter 未暴露的估算器约定。

</details>
