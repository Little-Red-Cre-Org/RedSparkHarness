---
description: "面向需要跨调用终端状态的 agent（智能体）的 6 个持久终端工具，带所有者隔离、有界结果与可选后台发送。"
kind: "package-reference"
---

# @redspark/rsh-tool-terminal

[English](README.md) | 中文

## 概述

当 agent 需要跨调用保留终端状态或提供交互式输入时，使用 `dsh-tool-terminal`。它可以打开、发送、读取、传递信号、关闭和列出终端会话，同时防止一个 agent 操作其他 agent 的会话。发送可以等待有界的前台输出，也可以返回供后续收集或中断的后台任务 job id。`maxResultBytes` 限制每个结果的大小，而结果会保留在会话历史中直到压缩（compaction）。指引会让模型对有界工作优先使用单次工具。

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

原生 `./native` 入口要求配置与选定后端匹配的 `type`，并注册六个终端工具。`maxResultBytes` 限制渲染输出；`enableRunInBackground` 默认 true，并在安装时要求原生 Jobs Provider。仅需前台执行的组合将其设为 false。前台取消会中断发送，后台工作仍由确切 Agent 持有，并通过 NativeJobs 结算。NativeJobs 直接接收清理后的 send 输出；`job_output` 读取保留的实时文本，不消费 send viewport。最终格式化输出替换实时文本并保留截断元数据。返回文本及发送展示元数据进入应用持有的 Session 结果。

Native profile 通过本包的 `./native` 入口注册工具。

当组合挂载了终端后端、且模型应当能跨调用使用终端状态时启用这些工具——使用调试器单步调试、在 REPL 中探索，或中断前台命令后回到 shell。指引章节会引导模型对有界操作使用单次 bash、read、write 与 edit 工具。

### 六个工具

| 工具 | 作用 | 结果 |
|---|---|---|
| `terminal_open` | 按后端类型创建限定所有者范围的会话 | 会话 id、名称、类型、pid、状态与有界启动输出 |
| `terminal_send` | 写入文本，可选地提交 Enter，并等待就绪——或启动后台任务 | 有界输出加等待与会话状态，或一个 job id |
| `terminal_read` | 不发送输入，读取一页有界保留输出 | 带行分页元数据的文本 |
| `terminal_signal` | 向前台进程组投递一个允许的信号 | `delivered` 加目标进程组 id |
| `terminal_close` | 关闭会话并等待其进程树结束 | 已关闭或正在关闭的结果 |
| `terminal_list` | 列出调用方的活跃会话 | 限定所有者范围的会话摘要 |

### 组合方式

```yaml
installations:
  - id: terminal
    plugin: '@redspark/rsh-terminal'
    scope: root
  - id: terminal-backend
    plugin: '@redspark/rsh-terminal-bash'
    scope: root
    config:
      type: shell
  - id: terminal-tools
    plugin: '@redspark/rsh-tool-terminal'
    scope: root
    config:
      type: shell
```

在提供 Native `agents`、`tools`、`subprocess` 和 `sandboxPolicy` 的 Host profile 中加入这些条目。启用后台发送时还需要 `jobs`；工具在 `promptSections` 可用时注册使用指引。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `type` | 必填 | `terminal_open` 接受的已注册后端类型 |
| `enableRunInBackground` | `true` | 公开并接受 `run_in_background`；设为 `false` 时移除 schema 字段并拒绝该参数 |
| `maxResultBytes` | `262144` | 每个完整终端结果的 UTF-8 上限（最小值 `64`）；在等待、会话、分页、截断与任务状态元数据全部加入后计算 |

[工具目录](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-terminal)列出模型实际看到的 schema。

### 后台发送

`terminal_send(run_in_background: true)` 立即返回任务 ID。Native Jobs Provider 发布增量输出和完成状态；取消任务会中止活跃的发送。禁用后台发送时，工具在写入前拒绝此参数。

### 可观察结果与失败

前台发送返回终端的新输出以及 `wait: <原因>` 与会话状态；`session_exit` 表示顶层 shell 已退出，而 `inferred_idle` 或 `timeout` 绝不证明前台命令已退出。用未注册的后端类型打开会话会失败。大于 `maxResultBytes` 的结果会在 UTF-8 边界处截断并附标记。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释工具背后的设计并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中说明。

### 设计理念

六个工具以执行调用的 Agent 作为会话所有者。读取、发送、发信号和关闭都在注册表中检查该 Agent 的所有权。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/native.ts`](src/native.ts) | 工具注册、会话操作和后台任务 |
| [`src/config.ts`](src/config.ts) | Native profile 配置字段 |
| [`src/render.ts`](src/render.ts) | 结果渲染与完整结果的 UTF-8 上限 |

### 结果上限

工具在 UTF-8 边界截断结果正文，能容纳时保留等待、会话与分页标记。创建应答保留分配的 ID。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从生成的 schema 进入服务约定、后端与后台任务接口面。

- [工具目录](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-terminal)——6 个生成的 schema 与结果形态。
- [终端子系统参考](../../../../Docs/subsystems/terminal.zh.md)——工具背后的服务约定与共享类型。
- [terminal 服务](../terminal/README.zh.md)——会话操作、所有者限制与清理语义。
- [terminal-bash 后端](../terminal-bash/README.zh.md)——提供会话的随附 shell 后端。
- [jobs 包映射](../../../../Engine/jobs/README.zh.md)——收集与停止后台发送的后台任务接口面。
- [持久 PTY Agent Note](../../../../../.agents/notes/implemented/feature/2026-07-16-persistent-pty-sessions.zh.md)——能力设计与暂缓边界。

-----

<a id="model-experience"></a>
## 模型体验

### 系统提示词

#### 模型看到什么

当 `promptSections` 可用时，插件提供以下指引。

##### 终端指引

```markdown
Use a terminal only for persistent state or interactive stdin. Close unused sessions. An inferred_idle or timeout result does not prove the foreground command exited.
```

#### Token 影响

插件活跃期间，每次请求都会产生少量固定输入成本。

#### KV Cache 影响

注册范围与指引文本不变时，前缀保持稳定。

### 工具 schema

#### 模型看到什么

6 个生成的 schema 列在 [`dsh-tool-terminal` 目录章节](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-terminal)中。此插件活跃时，请求中会包含它们的固定 schema token；按 agent 范围过滤工具时可能隐藏这些 schema。

#### Token 影响

工具可见的请求会产生固定的 schema 成本。

#### KV Cache 影响

工具可见性与定义不变时，前缀保持稳定。

### 工具结果与任务上下文

#### 模型看到什么

spawn 返回 id 与有界启动输出。发送与读取返回有界终端文本以及就绪与历史标记。后台模式返回通用 job id。每个终端自身的单文本结果都受 `maxResultBytes` 限制；结果保留在会话历史中直到压缩，增量任务读取不会重复已经消费的输出。

#### Token 影响

终端自身的结果随数据变化，并受 `maxResultBytes` 限制；每个返回结果都保留在历史中直到压缩。

#### KV Cache 影响

仅追加；新结果位于可复用请求前缀之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明缺失的面向模型接口面。它们是当前包约束，不是任务积压。

- **没有 TUI 或按键序列接口面**——具名按键序列、全屏 TUI 交互、BEL、调整大小与自动启动均未出现在任何 schema 中。
- **后台发送需要 Native Jobs Provider**。禁用后台发送时，工具不会接受 `run_in_background`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。这个无状态适配器只贡献工具与提示词指引；PTY 生命周期与后台任务关系仍由其组合的服务持有。
