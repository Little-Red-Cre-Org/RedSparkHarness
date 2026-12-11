---
description: "面向模型的 pwsh 工具，供选择、配置或排查 Windows 上一次性 PowerShell 执行、后台任务与沙箱升权的使用者与维护者阅读。"
kind: "package-reference"
---

# @redspark/rsh-tool-pwsh

[English](README.md) | 中文

## 概述

`dsh-tool-pwsh` 通过已挂载的 shell 执行器运行 PowerShell 命令。`./native` 入口基于原生 shell、任务、审批和环境服务注册同一工具。每次调用都启动全新 pwsh 进程；`run_in_background` 创建受管理的后台任务。命令使用原生 `C:\...` 路径与 `$env:NAME` 变量。每次调用都接收受管 `RSH_*` 环境。在沙箱执行器下，工具向模型说明 Windows 语言模式和命名管道限制。请与 PowerShell 执行器及 `dsh-shell-env` 一起挂载。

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

Native 配置将 `@redspark/rsh-tool-pwsh` 与选定的 `shell` Provider、`tools` 注册表和 `shellEnv` 一起挂载。每次调用启动新的 PowerShell 进程。`workdir` 用于指定工作目录，`timeoutMs` 用于申请更短的前台截止时间。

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

当包级约定不够用时阅读以下页面。它们从 shell 家族逐步进入执行器 seam，以及 Windows 行为背后的设计笔记。

- [shell 包映射](../README.zh.md)——bash 能力家族及其角色。
- [Bash 执行器子系统](../../../../Docs/subsystems/shell.zh.md)——请求／spec 词汇、结果与后台进程。
- [shell-env](../shell-env/README.zh.md)——每次调用都会收到的受管 `RSH_*` 环境。
- [native-tool-jobs](../../../../Engine/jobs/native-tool-jobs/README.zh.md)——后台运行的 `job_output`、`job_list` 与 `job_kill` 控制。
- [pwsh 工具与 bash 对齐 Agent Note](../../../../../.agents/notes/implemented/feature/2026-08-02-pwsh-tool-bash-parity.zh.md)——为什么工具镜像 bash 工具。
- [Windows ACL 受限令牌沙箱 Agent Note](../../../../../.agents/notes/implemented/feature/2026-08-08-windows-acl-restricted-token-sandbox.zh.md)——语言模式与命名管道约定。
- [生成的工具目录](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-pwsh)——`pwsh` 参数 schema 的确切内容。

-----

<a id="model-experience"></a>

原生后台任务向 `job_output` 发布实时 stdout 和带标记的 stderr；结束后使用既有丢失、溢出及沙箱提示替换实时尾部输出。

在[一次性 Headless 交付](../../../../Engine/core/native-headless/README.zh.md#configuration)中，若 Session 带有额外可写目录，此工具会验证所选 shell，并拒绝启动后台作业和申请沙箱提权。

## 模型体验

### 工具 schema

#### 模型看到什么

模型会看到生成的 [`pwsh` schema](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-tool-pwsh)。按 agent 作用域实施的工具限制可以移除该 agent 的定义。

#### Token 影响

工具可见的每个请求都会产生固定 schema 开销。

#### KV Cache 影响

只要可见性与工具定义不变，前缀就保持稳定。限制或配置变化可能从首个变化的 token 开始使复用失效。

### 前台结果

#### 模型看到什么

渲染器输出依数据而定的 stdout 尾部，再输出可选的 `[stderr]` 和 stderr 尾部。条件行精确为 `[output truncated; full output: <path-or-(unavailable)>]`、`[sandbox: file access denied under <mode> mode]` 加升权提示 `[sandbox: escalation available — …]`（仅在组合声明升权时）、`[timed out after <timeoutMs>ms]`、`[killed by signal: <signal>]` 与 `[exit code: <exitCode>]`（仅非零退出）；空正文渲染为 `(no output)`。安装了附件存储、前台规范结果带有收集器 spill、且所选文本仍是这次渲染时，结算会流式写入该输出。预览包含退出标记，并使用 spill-policy 的工具上限；没有该策略时为 8192 字节。被截断但没有 spill 的流保留这次渲染。

#### Token 影响

调用前的结果 token 为零。输出按流设界，而每行已发出的内容在压缩（compaction）前保留于历史。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

### 后台结果

#### 模型看到什么

后台启动精确渲染为 `started background job <id>`；随后的读取与状态经由通用 `job_output`／`job_kill` 工具流转，包括内存截断丢弃未读字节时的有损读取 spill 通知。

#### Token 影响

确认是一行固定的短文本；任务输出按每次读取设界。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

### 工具错误

#### 模型看到什么

验证与基础设施失败统一为 `Error: <message>`。本包的稳定消息包括 `invalid command: expected a non-empty string`、`invalid description: expected a non-empty string`、`invalid timeoutMs: expected a positive number, got <value>`、升权配对失败、`sandbox_permissions is not available in this composition (no sandboxing executor to escalate)`、共享升权失败（未严格加宽／无审批服务／无 agent 可路由／无审批通道／用户拒绝／已取消）、`run_in_background is disabled for this deployment (enableRunInBackground: false)`，以及 `tool call aborted`。

#### Token 影响

只有失败调用会增加这些保留 token；被中止的调用不会添加命令输出。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明工具何时不合适或需要特别小心。它们是当前包约束，不是任务积压。

- **Windows 沙箱下的语言模式与命名管道捕获**——在 [Windows ACL 沙箱](../../sandbox/sandbox-windows-acl/README.zh.md)下，只读 pwsh 以 ConstrainedLanguage 启动，因为其临时目录写入被拒绝，导致 PowerShell 的 AppLocker 探测失败并按拒绝处理：`Add-Type`、非核心 .NET 静态调用（`[System.IO.*]::`、`[math]::`）、COM 对象与反射会以 "only core types" 错误失败，且该模式无法从内部解除。workspace-write 的私有临时目录让探测完成，因此除非宿主策略另有规定，它保持 FullLanguage。两种受限模式都拒绝命名管道打开，因此受限命令内部的管道 stdio spawn 会以 EPERM 失败。工具描述把两条约定都教给模型；完整限制以后端 README 为准。
- **没有持久 shell**——每次调用都启动全新的 `pwsh -Command`；持久 shell 对应物是 [`@redspark/rsh-tool-pwsh-persistent`](../tool-pwsh-persistent/README.zh.md)，它跨调用保持一个按所有者隔离的 pwsh 存活。
- **PowerShell 方言约定**——模型必须编写 PowerShell（原生路径、`$env:` 变量），而不是 bash；没有方言翻译。
- **会话 cwd 身份未规范化**——workdir 基准就是会话头部 cwd 原样，不像 bash 工具那样以沙箱根规范化身份为准。在约束执行器下，策略的 workspace root 确实被规范化（由共享策略服务完成），因此当原始会话 cwd 与其规范形式不同时，workdir 与约束根可能分叉——这是推迟到共享 shell 工具基座抽取的对齐差距。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
