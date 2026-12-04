---
description: "面向部署方与维护者的默认 POSIX Bash 执行器说明，用于选择、配置或排查基于 shell seam 的非隔离命令执行。"
kind: "package-reference"
---

# @redspark/rsh-bash-local

[English](README.md) | 中文

## 概述

在 POSIX 上以全新的非登录 `bash -c` 进程运行命令，并配置工作目录、超时与输出上限。前台运行区分超时与取消；后台句柄提供增量输出和受管终止。选择 `./native` 可通过原生 `subprocess` Provider 使用相同控制器。两个入口都以 harness 进程权限运行，不限制命令；在受限策略下允许模型编写的命令之前，必须使用受限执行器与具备审批能力的工具。输出溢出时可通过 spill 文件恢复。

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

在 Native 配置中挂载 `@redspark/rsh-bash-local`，并提供 `subprocess`。该安装项用 Bash 执行命令，适用于明确允许本地无隔离进程的部署。安装项提供 `cwd`、`timeoutMs`、`maxTimeoutMs`、输出、溢出和进程结束等待时间配置。使用 `bashPath` 选择可执行文件。

<a id="adjusting-budgets-at-runtime"></a>

-----

<a id="understand-the-implementation"></a>
## 理解实现

调用方用 `resolve()` 应用安装项设置，再调用 `run()` 或 `start()`。前台结果保留退出、超时与取消状态。后台没有命令级超时，子进程 Provider 在结束时等待清理。

本包省略运行时不变量伴生检查，因为子进程 Provider 拥有进程执行和结束之间的关系。

-----

<a id="further-exploration"></a>
## 进一步探索

当执行器约定不够用时阅读以下页面。这些页面从 seam 讲到提供隔离的同级包及其底层机制。

- [shell seam](../shell/README.zh.md) —— 本提供方实现的执行器约定，包括请求/spec 拆分。
- [bash-sandbox](../bash-sandbox/README.zh.md) —— 需要沙箱能力时，应改为组合此隔离执行器。
- [tool-bash](../tool-bash/README.zh.md) —— 基于本执行器的面向模型 `bash` 工具。
- [Bash 执行器子系统](../../../../Docs/subsystems/shell.zh.md) —— 请求/spec 词汇、结果与完整的服务约定。
- [subprocess-local](../../../../Core/subprocess/subprocess-local/README.zh.md) —— 本执行器背后的 managed-range 机制。

-----

<a id="model-experience"></a>
## 模型体验

通过 `dsh-tool-bash` 间接影响；该工具会渲染本执行器有界的 stdout/stderr 尾部、后台进程增量、spill 文件路径与基础设施失败。

#### KV Cache 影响

不会直接导致 KV Cache 失效；请求前缀的任何变更由具名消费方负责。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本执行器何时不合适。它们是当前包约束，不是路线图。

- **自身不提供隔离**——命令以 harness 进程的权限运行；需要隔离的部署组合 `dsh-bash-sandbox`，每次调用的 allow/deny/ask 策略则属于工具的 `pre-execute` waterfall（瀑布式事件）。
- **没有持久 shell 或 PTY**——每次调用都启动全新的非登录 `bash -c`；仅持久化 cwd 与交互式终端会话均继续延期，直到真实工作流需要它们。
- **仅支持 POSIX**——`bash` 二进制已硬编码，底层服务的进程组语义也是 POSIX 的；不支持 Windows。
- **后台提供方失败提示只交付一次**——`SubprocessHandle.done` 可能在目标命令开始执行前或后被拒绝，因此执行器把不声明失败阶段的 `subprocess failed before reporting an outcome: …` 注入恰好一个 `readOutput()` 增量；丢弃了该增量的读取方无法再恢复它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

原生与兼容配置均接受 `bashPath`。拥有者解析器在省略时显式选择 `bash`，并拒绝空可执行文件值；显式私有运行时路径直接作为 argv 传入，不修改全局 PATH 或替换系统安装。Shell 选择不授予文件系统访问权限，也不改变沙箱策略。
