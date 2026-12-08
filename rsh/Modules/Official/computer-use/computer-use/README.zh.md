---
description: "内建 Native 窗口发现、无障碍读取、截图和控件后台输入。"
kind: "package-reference"
---

# @redspark/rsh-computer-use

[English](README.md) | 中文

## 概述

Desktop 和本地交互式 `rsh`、`native-tui` 配置自带 Computer Use。你可以请模型操作运行中的应用，并在当前会话中逐次批准请求。发现操作会列出匹配的窗口，观察操作会读取指定窗口，执行操作可点击或向最近一次观察中的控件输入文本。

## 目录

- [可用性与审批](#availability-and-approval)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="availability-and-approval"></a>
## 可用性与审批

产品在每次组装 Host 时注入该模块，保存的配置无需增加安装项。插件设置无法切换该模块。工具依赖 Native 工具、审批和活跃会话服务。省略这些服务的精简 Host 配置仍可启动。TUI 要求直接连接交互终端，并排除 SSH 启动。公开 Web、headless、ACP、SDK、定时会话和委派 Agent 均无桌面操作权限。

包括列出标题与截图在内，每次操作都要等待当前会话所有者单次批准。会话会记录请求和决定。窗口和控件引用在两分钟后到期，也会在会话分离或 Host 重启后失效。发现时，应用名称匹配且拥有符合条件的可见窗口的进程必须恰好有一个。该进程可以拥有多个符合条件的窗口。复核会核对原进程，若另一个同名进程也拥有符合条件的窗口，则拒绝。重新发现会替换之前的窗口引用。观察会替换该窗口的控件引用，获批的操作会在派发前消耗本次引用。Host 会在使用前核对应用实例信息和窗口。操作效果无法验证时，应先观察，再决定是否重复操作。

截图要求已确认支持图像输入的模型路由和 Host 附件存储。适配器将通过验证的窗口 PNG 交给附件提供方，后者可以重新编码。模型收到含实际存储媒体类型的附件引用，Desktop 可从会话重新打开图像。截图不可用时，工具保留已验证的无障碍观察，并返回 `screenshot: "unavailable"`。

<a id="model-experience"></a>
## 模型体验

### Computer Use 工具

#### 模型看到什么

[工具目录](../../../../Docs/generated/tool-catalog.zh.md#redsparkrsh-computer-use)列出工具 Schema。模型从交互式根会话直接调用 Computer Use，得到 `confirmed`、`unverifiable` 或 `refused`。程序代码里的嵌套调用会被拒绝。

#### Token 影响

被选中时，Schema 增加固定的请求文本。驱动在最大深度 16 内请求最多 64 个无障碍元素。工具最多返回 48 行，其中包含有长度上限的无障碍文本和会话内引用。若收到超过 48 行，工具先省略没有标签和值的面板和区段，再取剩余的前 48 行，并将结果标记为部分观察。获准截图增加一个图像块。

#### KV Cache 影响

工具注册期间，其 Schema 进入模型请求目录。工具结果追加到会话历史，截图块会增加后续请求的图像输入。

## 已知限制与延后工作
<a id="known-limitations-and-deferred-work"></a>

- Linux 使用 X11 或 XWayland，需要 XRes 1.2 和提供 `pidfd_open` 的内核（Linux 5.3 或更高版本）。发现阶段会保留原进程和 X11 窗口的生命周期。驱动报告无障碍树能否确认归属于该原生窗口。无法验证无障碍树时，工具返回部分观察，保留独立通过验证的截图。RSH 拒绝合成截图。原生 Wayland 的窗口观察和输入不可用。
- Linux 输入会在派发一次控件本身的无障碍点击或直接插入文本前，核对原控件对象、名称、角色和实时父节点链。应用仍可能在最终核对后变化。控件缺少所需的无障碍操作时，无法输入。
- Windows 支持无障碍观察和控件输入。截图不可用，因为固定版本的 SDK 可能复制桌面区域却未报告来源。
- API 会重新核对可取得的进程和窗口标识。操作系统可能复用这些标识，SDK 尚未在所有平台提供窗口实例代际标识。输入还要求驱动签发的观察快照控件令牌。
- Computer Use 支持点击控件和输入纯文本。它没有全桌面截图、全局输入、剪贴板工具、启动应用或附加浏览器会话的能力。
- 随附的 SDK 按需加载。操作系统权限、可执行文件兼容性、截图能力和无障碍支持取决于平台与应用。

此模块不发布运行时不变量检查入口，因为仅工具及活跃会话所有者持有实时引用表，会话通过现有工具写入链路记录结果。

<a id="dev-note"></a>
### 开发备注

操作系统适配器在批准后加载固定版本的 [CUA Driver SDK](https://cua.ai/docs/cua-driver/guides/use-the-sdk)。Linux x64 和 arm64 从本包的 `lib/native` 加载 SDK，并检查它是否提供 RSH 的确切窗口操作。[Linux 构建脚本](../../../../Scripts/build/build-linux-computer-use.sh)应用固定源码补丁，再将发行库与已发布的 Node 绑定一同放入包内。Linux 源码构建使用固定的 Rust 工具链、C 编译器、`pkg-config`、X11、XInput、xkbcommon 和 Wayland 开发库，以及构建脚本所需的工具。[发布工作流](../../../../../.github/workflows/release-publish.yml)列出了构建依赖。[集成决策](../../../../../.agents/notes/implemented/feature/2026-12-07-built-in-computer-use.zh.md)说明所有权和发行包验证。
