---
description: "工具结果 spill 策略：部署如何用预览和可检索的 spill 文件把过大的纯文本工具结果挡在模型上下文之外。"
kind: "package-reference"
---

# @redspark/rsh-spill-policy

[English](README.md) | 中文

## 概述

当过大的纯文本工具结果不应进入模型上下文时，挂载本包。超过 `maxInlineBytes` 的结果会变成有界的首尾预览，并附带定位信息与取回指引；完整文本仍可通过已配置的 spill 后端访问。spill 失败时原始结果仍然可见，省略 `maxInlineBytes` 则会禁用该策略。同一上限也约束 `run_code` 子调用的持久日志副本，但不会改变程序收到的值。

浏览器可用的 `./notice` 导出负责格式化和识别持久 spill 通知。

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

把策略与 spill 后端一起挂载，以限制模型看到的工具纯文本结果大小。上限作用于工具运行后的最终结果；策略放过的结果仍会原样通过。

### 最小配置

以 UTF-8 字节计的 `maxInlineBytes` 预算加载策略，并同时挂载 spill 后端：

```json
[
  { "id": "spill-store", "plugin": "@redspark/rsh-spill-local", "scope": "root" },
  { "id": "spill-policy", "plugin": "@redspark/rsh-spill-policy", "scope": "root",
    "config": { "maxInlineBytes": 50000 } }
]
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxInlineBytes` | 省略 | 纯文本结果面向模型的上下文上限（UTF-8 字节）；省略时完全禁用该策略 |
| `toolInlineBytes` | 省略 | 按工具名设置的更低 UTF-8 字节上限。每个上限是 0 到 `maxInlineBytes` 的整数。被点名的工具在全文保存为已接纳文件时使用该上限。没有该文件时仍用 `maxInlineBytes`。 |

被点名的工具在格式化文本超过自己的上限时，用 `attachments.saveFile` 保存完整文本，并在同一次工具结果里把 `file` 块放在首尾预览旁边。请求组装会把该块投影成可读路径，`read` 只接纳这个附件。附件存储缺失或保存失败时保持 `maxInlineBytes`：不超过该上限的文本仍内联，只有超过它的文本才使用下面的 spill 通知。该 spill 路径不使用更低上限。没有单独上限的工具仍走 spill 路径。工具的规范值保持完整。前台 `bash` 或 `pwsh` 的规范输出已经带有收集器 spill 时，只要安装了附件服务，就不对这段尾部调用 `saveFile`，其内联文本仍使用 `maxInlineBytes`。嵌套 `run_code` 日志副本使用 `maxInlineBytes` 和 spill 存储。

### 模型看到什么

过大的纯文本结果会在同一预算内被替换为预览加通知，因此整个替换内容永远不会超过 `maxInlineBytes`：

```text
<retained head/tail preview>

(Omitted N bytes. Full formatted result stored at: /…/session-…/…-web_fetch.txt. Use read with offset/limit, or grep this path to search within it.)
```

当通知本身已占满预算（上限极小或定位信息很长）时，预览为空，只返回通知；如果连这也会超过上限，策略会保留原始内联结果——上限内的替换内容总比原始结果小。完整文本仍保留在 spill 文件中，成功的替换只改变面向模型的副本，绝不改变规范的程序化结果。

### 哪些结果会受影响

面向模型的策略限制最终纯文本结果的大小。嵌套调用和直接 `read` 的结果原样通过。文件保存的是工具实际返回的格式化文本。

### 尽力而为的故障行为

未配置存储或保存失败时，原始结果保留在内联内容中。

### 持久日志副本

嵌套 `run_code` 日志副本使用 `maxInlineBytes`，而不是按工具名设置的更低上限。程序仍会收到完整值。只有超过该上限的日志副本被替换为预览与定位信息。过大的 `read` 子调用结果在此同样设界，因为日志副本不是模型上下文。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释该策略背后的设计决策；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

该策略刻意保持狭窄：它只决定**何时** spill，并组合通知。它不注册服务、不负责存储、也不负责预览机制——`dsh-output-retention` 的 `TextRetainer` 负责构建首尾预览。两个不变式塑造了代码：面向模型的替换永远不会超过 `maxInlineBytes`（先为通知预留字节成本），且 spill 失败永远不会改变工具调用的结果。

### 两条分支

`tools/post-execute` waterfall（瀑布式事件）监听器（以 `prepend` 注册、通过 `next()` 委托）约束面向模型的结果；`tools/ptc-dispatch-log` 监听器约束每个 `run_code` 子调用的持久日志副本。两者共享同一个替换辅助函数，因此两个投影字节一致。post-execute 分支跳过 `read` 以避免 read → spill → read 循环；dispatch-log 分支约束 `read` 子调用，因为日志副本不是模型上下文。

<a id="shared-notice-ownership"></a>
### 共享通知的所有权

浏览器安全入口 `@redspark/rsh-spill-policy/notice` 同时负责生产方使用的 `formatSpillNotice(omitted, ref)` 和展示消费方使用的 `hasSpillNotice(text)`。格式化与识别共用通知分隔符；省略信息通过现有的 `describeOmitted` 格式化函数校验，而非复制一套文案。识别支持预览之后或单独出现的完整末尾通知，并保留持久化通知的原有拼写。它只读取已记录的文本，不改写文本。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/native.ts`](src/native.ts) | Native 配置校验、结果与日志投影、统一的预览规则 |
| [`src/notice.ts`](src/notice.ts) | 浏览器安全的通知格式化与识别，以 `./notice` 发布 |
| — | 不发布运行时不变式伴生入口；除在所属 seam 处强制执行的约定外，本包不公开独立的事件序列或可变数据关系。 |

### 故障模式

存储失败或通知超过预算时，两种投影都保留原文。安装时拒绝负数或小数形式的 `maxInlineBytes`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。

- [spill 存储服务](../spill/README.zh.md)——策略替换背后的 `saveText` 约定。
- [dsh-spill-local](../spill-local/README.zh.md)——保存 spill 文本的本地后端。
- [dsh-output-retention](../../../../Core/util/output-retention/README.zh.md)——策略组合的预览机制（`TextRetainer`）。
- [工具输出 spill 决策](../../../../../.agents/notes/implemented/architecture/2026-07-08-tool-output-spill-files.zh.md)——能力边界与设计依据。

-----

<a id="model-experience"></a>
## 模型体验

### 过大的纯文本结果

#### 模型看到什么

不超过 `maxInlineBytes` 的结果保持内联，嵌套结果、`read` 结果、被阻止的决策与包含非文本块的结果也是如此。被点名的工具超过 `toolInlineBytes` 且 `attachments.saveFile` 成功时是例外：模型看到该更低上限内的首尾预览和已接纳的文件。该保存缺失或失败时，不超过 `maxInlineBytes` 的文本保持内联。超过 `maxInlineBytes` 的文本会变成有界的首尾预览，后面附加 `(Omitted <bytes> bytes. Full formatted result stored at: <locator>. <retrievalHint>)`。Spill 存储或归属失败时原始结果仍然可见。已由收集器持有 spill 的 `bash` 或 `pwsh` 不属于这个命名文件例外：本策略让这段尾部仍受 `maxInlineBytes` 约束，工具再流式写入收集器文件。

#### Token 影响

Spill 替换最多为 `maxInlineBytes` 个 UTF-8 字节。被点名工具的预览最多为其自身上限，投影出的文件引用另计。两种替换都保留在历史中直到压缩（compaction）；已存储的全文不会重新发送给模型。

#### KV Cache 影响

仅追加；新可见内容位于可重用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明策略在哪些情况下无法提供帮助。它们是当前的包约束。

- **文本识别无法认证输出来源**——工具也能打印相同的通知文本；`hasSpillNotice` 识别的是文本约定，不能证明策略保存过结果。
- **只能对最终纯文本结果执行 spill**——混合内容结果、阻止反馈与 `read` 会原样通过；此前已经发生的提供方截断或工具自有保留无法在此恢复。
- **通知无法容纳时会禁用该次调用的替换**——上限极小或定位信息很长时，后端已经保存了无引用的 spill，但过大的原始结果仍留在内联位置。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：开放方向。它明确不具权威性。

#### 未来：逐工具选择退出

按工具名设置的更低上限是 `toolInlineBytes`。让某个工具退出 spill，或让一个工具使用自己的策略，仍然延期。内置的 `read` 跳过已覆盖已知循环。

#### 未来：更早的 spill

该策略只能看到最终格式化文本，因此已被提供方截断或只以运行时产物形式存在的内容（例如 bash 流或 subagent 展开）仍在触达范围之外；通过 `spillStore` 实现的工具自有早期 spill 仍然延期。

</details>
