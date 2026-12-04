---
description: "面向部署方与维护者的沙箱 PowerShell 执行器说明，用于选择、配置或排查受限 PowerShell 命令执行及其拒绝事实。"
kind: "package-reference"
---

# @redspark/rsh-pwsh-sandbox

[English](README.md) | 中文

## 概述

`dsh-pwsh-sandbox` 是沙箱消费型 PowerShell 执行器：每条命令都以全新的 `pwsh -Command` 进程运行，经选定的 sandbox 能力隔离，并在每个已结算的结果上标记所选模式、强制执行完整度与拒绝事实。`./native` 入口组合原生 subprocess、runner 与策略 Provider。在 Windows 上，沙箱 seam 解析到 ACL 受限令牌 runner 链；在 Linux 与 macOS 上则使用 bwrap、Landlock 或 Seatbelt。当没有 runner 能强制执行受限模式时，调用按失败关闭原则抛结构化 `SANDBOX_UNAVAILABLE` 错误，绝不无隔离地运行。它是 `dsh-bash-sandbox` 的 pwsh 对应实现，逐调用镜像。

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

在有 `subprocess`、`sandbox` 和 `sandboxPolicy` 的 Native 配置中挂载 `@redspark/rsh-pwsh-sandbox`，为 PowerShell 选择受限执行。进程的工作目录和超时在此安装项配置。默认模式和工作区由 `sandboxPolicy` 提供。

<a id="adjusting-budgets-at-runtime"></a>

-----

<a id="understand-the-implementation"></a>
## 理解实现

执行器使用本地进程控制器，并由沙箱 Provider 包装命令参数。受限模式在 runner 不可用时失败，后台结果记录让调用者区分 runner 错误和文件访问拒绝。当前策略与调用覆写在每次执行时解析。

本包省略运行时不变量伴生检查，因为子进程与沙箱 Provider 分别拥有生命周期和权限关系。

-----

<a id="further-exploration"></a>
## 进一步探索

当执行器约定不够用时阅读以下页面。它们从 seam 进入隔离后端与 pwsh 工具。

- [shell seam](../shell/README.zh.md) —— 本提供方实现的执行器约定，包括请求/spec 拆分。
- [bash-sandbox](../bash-sandbox/README.zh.md) —— 本执行器的 bash 孪生，共享拒绝与升权面。
- [pwsh-local](../pwsh-local/README.zh.md) —— 本执行器继承的进程机制。
- [sandbox-windows-acl](../../sandbox/sandbox-windows-acl/README.zh.md) —— Windows 受限令牌 runner 链。
- [Bash 执行器子系统](../../../../Docs/subsystems/shell.zh.md) —— 请求/spec 词汇、结果与完整的服务约定。
- [pwsh 执行器与工具笔记](../../../../../.agents/notes/archived/feature/2026-08-01-pwsh-tool-and-executor.md) —— pwsh 执行器与工具这一对背后的决策。

-----

<a id="model-experience"></a>
## 模型体验

### 隔离生效，拒绝以命令失败呈现

#### 模型看到的内容

受限命令自身的 stderr——例如 Windows ACL runner 下的 `Access to the path '...' is denied.`；工具层把分类后的拒绝转成标准权限拒绝面，与 bash 工具完全一致。

#### Token 影响

除命令 stderr 与工具层标准拒绝面外，无额外模型可见文本。

#### KV Cache 影响

无直接影响；拒绝呈现面属于工具层。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本执行器在 Windows 上只是不完整的边界。它们是当前包约束，不是路线图。

- **Windows 上读不受限**——ACL runner 只限写；读边界文档在 `@redspark/rsh-sandbox-windows-acl`。
- **Windows workspace-write 的临时权限按每个活跃的会话/工作区对私有**——无 agent（智能体）的调用每次都获得一个新的私有目录；环境临时根目录绝不会被授权，runner 会在 spawn 前将 `TMP`/`TEMP` 重写为该私有目录。
- **Windows read-only 不授予任何显式可写根目录，但仍为部分强制执行**——受限令牌必须保留 Everyone；DACL 向 Everyone 授予写访问的对象——包括以兼容方式打开的 NUL 设备——仍构成环境权限来源，而 PowerShell 的 `> $null` 重定向仍可工作，且不会打开 NUL。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
