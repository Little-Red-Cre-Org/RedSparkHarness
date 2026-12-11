---
description: "面向模型的 bash 工具，供选择、配置或排查一次性命令执行、后台任务与沙箱升权的使用者与维护者阅读。"
kind: "package-reference"
---

# @redspark/rsh-tool-bash

[English](README.md) | 中文

## 概述

`dsh-tool-bash` 让 agent 运行一次性 `bash` 命令，并查看 stdout、stderr 与退出状态。每次调用都使用全新 shell，并收到受管 `RSH_*` 事实。沙箱升权需要更宽策略、理由和用户批准。

`./native` 入口通过原生 shell 执行前台命令；安装原生任务服务后，也支持由 Agent 持有的后台任务。它在为单次调用应用更宽策略前请求应用审批。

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

Native 配置将 `@redspark/rsh-tool-bash` 与选定的 `shell` Provider、`tools` 注册表和 `shellEnv` 一起挂载。每次调用启动新的 Bash 进程。`workdir` 用于指定工作目录，`timeoutMs` 用于申请更短的前台截止时间。

后台执行需要挂载 `@redspark/rsh-native-jobs` 和 `@redspark/rsh-native-tool-jobs` 中对应的控制工具。工具配置中的 `enableRunInBackground: false` 会移除后台参数。用 `job_output` 读取实时或最终输出，用 `job_kill` 停止任务。

受限 shell 需要 `sandboxPolicy`。审批策略为 `ask` 的安装项提供 `sandbox_permissions` 和 `justification`。放宽权限的命令须等选定的 Program 批准后才会启动。

-----

<a id="understand-the-implementation"></a>
## 理解实现

工具相对 Session 工作区解析工作目录，并通过 `shellEnv` 收集受管环境。前台结果含有受限长度的 stdout 和 stderr、退出与超时信息，以及适用的沙箱结果。非零退出仍作为工具结果返回。后台调用返回 Native 任务 ID，取消和清理由 Jobs 注册表管理。选定的 Program 持久化调用和响应。

本包省略运行时不变量伴生检查，因为 Shell Provider 与 Jobs 注册表负责进程执行和任务结束之间的关系。

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从 shell 家族逐步进入执行器 seam、任务运行时，以及行为背后的决策笔记。

- [shell 包映射](../README.zh.md)——bash 能力家族及其角色。
- [Bash 执行器子系统](../../../../Docs/subsystems/shell.zh.md)——请求／spec 词汇、结果与后台进程。
- [shell-env](../shell-env/README.zh.md)——每次调用都会收到的受管 `RSH_*` 环境。
- [native-tool-jobs](../../../../Engine/jobs/native-tool-jobs/README.zh.md)——后台运行的 `job_output`、`job_list` 与 `job_kill` 控制。
- [沙箱 Agent Note](../../../../../.agents/notes/implemented/feature/2026-07-06-sandbox.zh.md)——升权与模式切换的理由。
- [生成的工具目录](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-bash)——`bash` 参数 schema 的确切内容。

-----

<a id="model-experience"></a>

原生后台任务向 `job_output` 发布实时 stdout 和带标记的 stderr；结束后使用既有丢失、溢出及沙箱提示替换实时尾部输出。

在[一次性 Headless 交付](../../../../Engine/core/native-headless/README.zh.md#configuration)中，若 Session 带有额外可写目录，此工具会验证所选 shell，并拒绝启动后台作业和申请沙箱提权。

## 模型体验

### 工具 schema

#### 模型看到什么

模型会看到生成的 [`bash` schema](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-bash)。在原生 profile 中，仅当同时选定任务注册表及其控制工具时才会出现 `run_in_background`；选定 shell 约束命令且原生审批策略为 `ask` 时才会出现 `sandbox_permissions` 和 `justification`。按 agent 作用域限制工具可以移除该 agent 的定义。

#### Token 影响

工具可见的每个请求都会产生固定 schema 开销；沙箱支持会增加升权字段及其条件说明段落。

#### KV Cache 影响

只要可见性、后台支持与执行器沙箱能力不变，前缀就保持稳定。限制、配置或执行器发生变化时，可能从首个变化的工具定义开始使复用失效。

### 前台结果

#### 模型看到什么

renderer 输出依数据而定的 stdout 尾部，再输出可选的 `[stderr]` 和 stderr 尾部。没有输出时，它精确输出 `(no output)`。条件行精确为 `[output truncated; full output: <path-or-(unavailable)>]`、`[sandbox: file access denied under <mode> mode]`、`[timed out after <timeoutMs>ms]`、`[killed by signal: <signal>]` 与 `[exit code: <exitCode>]`；沙箱升权与 runner 故障行原文列于 [`dsh-bash-sandbox`](../bash-sandbox/README.zh.md)。安装了附件存储、前台规范结果带有收集器 spill、且所选文本仍是这次渲染时，结算会流式写入该输出。预览包含退出标记，并使用 spill-policy 的工具上限；没有该策略时为 8192 字节。被截断但没有 spill 的流保留这次渲染。

#### Token 影响

调用前的结果 token 为零。每条流的输出有界，每个已输出行则会保留在历史中，直至压缩（compaction）。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

### 后台任务上下文与结果

#### 模型看到什么

启动会精确返回 `started background job <jobId>`。本生产方会向通用任务运行时提供增量进程输出、可选的 `[some output was dropped from memory; full output: <paths-or-(unavailable)>]`、沙箱事实，以及 `exit code: <exitCode>` 或 `signal: <signal>` 等终止详情。[`rsh-native-tool-jobs`](../../../../Engine/jobs/native-tool-jobs/README.zh.md) 负责模型可见的状态行、完成通知、列表和取消响应。

#### Token 影响

启动确认很短且会保留；收集到的输出依数据而定，并受执行器流缓冲区限制。消费式读取不会重复先前输出。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

### 工具错误

#### 模型看到什么

验证与策略失败统一为 `Error: <message>`。本包的稳定消息包括 `invalid command: expected a non-empty string`、`invalid description: expected a non-empty string`、`invalid timeoutMs: expected a positive number, got <value>`、升权配对失败、`run_in_background is disabled for this deployment (enableRunInBackground: false)`、`sandbox_permissions is not available in this composition (no sandboxing executor to escalate)`、审批不可用／拒绝／取消变体，以及 `tool call aborted`。

#### Token 影响

只有失败调用会增加这些保留 token；升权被拒时命令不会运行，因此不会添加命令输出。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明工具何时不合适或需要特别小心。它们是当前包约束，不是任务积压。

- **回放的退出 pill 从结果文本解析**——输出最后一行恰好是 `[exit code: N]` / `[killed by signal: …]` 时，会话回放会显示错误的 pill 并从卡片正文丢失该行，因为解析把它当作要消费的标记；这是仅影响显示的已知残留。
- **`bash` 工具不参与 `timeout-policy` 预算**——它保留执行器自有的 `BASH_TIMEOUT` 路径，见[工具调用超时策略 Agent Note](../../../../../.agents/notes/implemented/architecture/2026-07-07-tool-call-timeout-policy.zh.md)。
- **后台进程没有执行器超时**——工作不再需要时，调用方必须使用 `job_kill`，或依赖持有者／服务的释放。
- **原生后台输出在任务结束时保存**——任务运行期间，`job_output` 不报告进程输出；原生任务注册表持有完成输出、状态与取消操作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
