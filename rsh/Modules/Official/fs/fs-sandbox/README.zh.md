---
description: "强制沙箱的 `fs` 后端：面向把模型文件变更限制在会话工作区内的部署方与维护者。"
kind: "package-reference"
---

# @redspark/rsh-fs-sandbox

[English](README.md) | 中文

## 概述

Native 文件系统沙箱根据每次调用的有效策略限制写入和编辑。只读模式拒绝修改，工作区写入模式允许工作区或临时目录内的规范路径，完全访问模式允许任意路径。被拒绝的操作返回 `FS_SANDBOX_DENIED`。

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

当模型写入与编辑必须遵循会话沙箱模式、而读取保持不受约束时，选择此提供方替代 `fs-local`。围栏按调用生效：工具层把调用会话的模式与工作区根目录解析为与 bash runner 收到的相同策略，因此文件系统与 shell 两个能力族绝不会约束到不同根目录。

### Native profile 组合

Host 必须通过 `@redspark/rsh-native-sandbox-policy` 提供 `sandboxPolicy`。配置字段 `cwd` 和 `diffBasisMaxBytes` 与 [本地后端](../fs-local/README.zh.md) 相同。关闭时，Provider 停止接纳新操作，并等待已接纳的检查和操作完成。

### 围栏行为

有效模式来自调用会话的覆盖值或升级授权，两者都未生效时才回退到部署默认值。`read-only` 以结构化 `FS_SANDBOX_DENIED` 拒绝所有变更。`workspace-write` 只允许目标规范化后位于工作区根目录、平台临时区域（`/tmp`、`os.tmpdir()`）或 Host 额外授权目录之下的变更。`danger-full-access` 不加围栏直接委托。

### 可观察的成功与失败

读取、列出与元数据操作与 `fs-local` 完全一致。被拒绝的变更返回携带有效模式的 `FS_SANDBOX_DENIED` 错误；经工具，模型会看到 `[sandbox: file access denied under <mode> mode]` 及唯一一次获批更宽权限的重试提示，与 bash 的拒绝完全相同。获得批准升级的会话可以在该次调用中以严格更宽的模式重试同一操作。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释沙箱后端背后的设计决策，并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

围栏在可信代码中检查模型控制路径的策略。它在本地后端变更调用方目标前，重新验证包含关系和解析目标身份。不可信代码的内核级隔离仍由 `ctx.shell` 负责。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/native.ts`](src/native.ts) | Native Host 提供方，使用相同本地后端并要求 Native 策略 |
| [`src/policy.ts`](src/policy.ts) | 两个提供方入口共享的逐调用目标检查 |
| [`src/containment.ts`](src/containment.ts) | 祖先包含检查，带词法快速路径与基于身份的兜底 |

### 变更如何被围栏

每次变更先解析按调用策略（`danger-full-access` 原样返回调用方目标；`read-only` 抛出 `FS_SANDBOX_DENIED`）。在 `workspace-write` 下，共享检查重新解析展示路径，并要求目标位于某个 `writableRoots` 根目录之下。不同的 `targetKey` 会以 `FS_STALE_VERSION` 拒绝；调用方必须在重试前重新解析并授权新目标。身份未变时返回原 FsTarget 进行变更。该检查会在变更前拒绝已改变的目标标识。

### 威胁模型

目标位于 Host 额外授权目录下时，Provider 使用该授权对应的规范根目录，通过目录描述符发布。普通调用的审批提供 `publicationRoot` 时，[本地后端](../fs-local/README.zh.md)也会绑定发布目录。常规调用在交给本地后端前重新规范化目标，仍存在解析到系统调用间的竞态窗口。拒绝是结构化 `FsError`，而不是 stderr 推断——进程内围栏准确知道自己拒绝了什么。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从本后端逐步进入共享策略归属及其背后的隔离决策。

- [文件系统子系统](../../../../Docs/subsystems/filesystem.zh.md)——穷尽式提供方约定、策略事件与错误分类体系。
- [dsh-fs](../fs/README.zh.md)——本后端实现的 `fs` 约定。
- [fs-local](../fs-local/README.zh.md)——本后端扩展的本地后端。
- [native-sandbox-policy](../../sandbox/native-sandbox-policy/README.zh.md)——Native 逐会话策略提供方。
- [进程沙箱子系统](../../../../Docs/subsystems/sandbox.zh.md)——模式、逐调用策略与故障关闭错误。
- [跨能力族 fs 沙箱决策](../../../../../.agents/notes/implemented/feature/2026-07-14-cross-family-fs-sandbox.zh.md)——共享模式围栏及其升级编排。

-----

<a id="model-experience"></a>
## 模型体验

### 文件系统策略与拒绝

#### 模型看到的内容

文件工具以 `[sandbox: file access denied under <mode> mode]` 展示拒绝，并附带当前轮次可申请升权的提示。

#### Token 影响

拒绝时，工具结果会保留有上限的说明和升权提示。

#### KV Cache 影响

常驻策略发生变化时，会在保留的历史之后追加一份由归属方渲染、取代先前状态的运行时上下文快照；操作结果保持仅追加。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明沙箱后端何时不合适，或何时需要特别的运维注意。它们是当前包约束，不是通用沙箱对比或任务积压。

- **策略围栏，而非内核边界**：该检查是可信代码处理模型控制的路径，因此常规按路径调用在解析到系统调用之间残留的 TOCTOU 会被原位重新规范化缩小，但不会消除；对抗性宿主进程不在范围内。不可信代码的内核级隔离仍属于 `ctx.shell`。
- **围栏与 runner 的一致性由单一所有方派生**：可写集合来自 `writableRoots`，该函数与 Seatbelt profile 共享；在其他位置定义可写集合的 runner profile 会发生漂移。
- **需要 `sandboxPolicy`** — Host 在安装文件系统 Provider 前检查该策略是否可用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。这个无状态适配器把策略与文件系统关系委托给各自所属的 seam。
