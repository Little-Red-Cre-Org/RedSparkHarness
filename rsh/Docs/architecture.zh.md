# RedSpark Harness 架构

[English](architecture.md) | 中文

[Native Host](../Core/runtime-diagnostics/native-runtime/README.zh.md) 安装 profile 选定的插件。各安装项声明所需和提供的服务、作用域及释放回调。

## Native 运行时

Host 负责安装顺序、作用域可见性、已接纳操作和清理。插件通过选定服务注册贡献，并将释放器关联到安装项或 Agent 的生命周期。

## 包归属

[Core、Engine、Modules 与 Programs](../README.zh.md#package-groups) 分别负责基础设施、Agent 执行和持久数据、能力实现及应用装配。Engine 使用 Modules 发布的 Definition。兼有 Definition 与安装入口的 Module 通过 `dsh.runtime.definitionExports` 标出共享导出。[生产源码检查](../Scripts/verify-source-import-graph.ts) 解析 Host 与 Client 编译图，并检查类型导入在内的实际工作区依赖。

## Profile 与覆盖文件

`dsh` 从 Harness 主目录中选择具名 profile。profile 的 `rsh.profile.json` 声明作用域与安装项。`--patch` 按命令行顺序应用 JSON 覆盖文件，以安装项 ID 为目标，替换完整配置或增加安装项。

`native-web` 可通过 `dsh.profile.configReload: live` 监视 Host profile 与 JSON 覆盖文件。Headless、SDK、ACP 和终端在启动时加载配置。可通过 `dsh --profile native-web --dump-config` 查看实际安装项。[CLI profile 参考](../Programs/CLI/README.zh.md#profiles)说明组合与配置规则。

## 应用启动

所有受支持的 Node 应用都从 `dsh` CLI 与具名 profile 启动。随附应用是 `dsh --profile native-web`、`dsh --profile headless`、`dsh --profile sdk` 与 `dsh --profile acp`；仅限浏览器的 `web` 名称与 `dsh web` 别名会失败并给出迁移指引。TypeScript SDK 会解析其同版本 `dsh` 依赖并选择 `sdk`；自定义插件组合继续由 profile 与有序 patch 文件表达，而不是另一个可执行文件或内联应用树。启动器拒绝名称 `sdk-minimal`；请改用 `--profile sdk`。已有目录不会被改写。

Vendored CLI、仅用于构建和测试的可执行文件和进程内直接挂载插件都不属于 Harness 应用启动器。[`verify-application-entrypoints`](../Scripts/verify-application-entrypoints.ts)将每个包 bin、可执行源码与根 demo 归入显式类别，并拒绝任何绕过 `dsh` 的 Node 应用路径。

Python SDK 遵循相同的应用架构。其运行时 wheel 把普通 `dsh` CLI 打包为 `redspark-harness-sdk-runtime-<platform>-<arch>`，客户端默认以显式 Harness home 启动 `dsh --profile sdk`。极简示例同样选择 `sdk`。Python 暴露 profile 选择与有序 patch 文件，而不是完整 Cordis 树；持久外部插件通过包管理器安装到 profile 中。已删除的私有直读配置载体没有兼容 bin 或回退 parser。

## 桌面应用

[Electron 桌面应用](../Programs/Desktop/README.zh.md)在签名应用资源中携带精确版本的 dsh 生产运行时。保留的 `$RSH_HOME/profiles/desktop` 保存外部插件和指向宿主拥有包的链接；兼容升级保留插件文件并刷新这些链接，无需安装核心依赖。CLI profile 共享 `$RSH_HOME` 下受支持的产品数据，而可执行包、插件激活、锁文件和包管理器状态保持独立。

Electron 通过内置的上游 Node.js 进程启动私有 Desktop Host 包；该包加载内置 dsh 后端、匹配的客户端图和已启用的 profile 插件。一元 RPC、Remote stream 与版本匹配的客户端资源经带版本的分帧字节管道传输，Node IPC 只保留生命周期控制，再通过安全的 `dsh-app://` 协议到达渲染进程；因此桌面组合不会开放 Web server 或 loopback 端口。只有壳自有 UI 能通过内置 pnpm 及其私有 `$RSH_HOME/desktop/pnpm/store` 执行插件事务。

## 核心包

| 包 | 职责 |
|---|---|
| [Native Agent](../Engine/core/native-agent/README.zh.md) | 活动 Agent 身份和作用域所有权 |
| [Session](subsystems/session.zh.md) | 只追加事实和派生模型历史 |
| [Native Session 执行](../Engine/core/native-session-execution/README.zh.md) | 精确的活动 Session 所有权和 Program 执行操作 |
| [Native Headless](../Engine/core/native-headless/README.zh.md) | 根任务与委派任务的 turn 执行 |
| [Native 提示词](subsystems/system-prompt.zh.md) | 模型可见区段和运行上下文 |
| [Native 工具](subsystems/tools.zh.md) | 作用域工具贡献和执行策略 |
| [Native 模型执行](../Engine/core/native-model-execution/README.zh.md) | Provider 流及模型尝试结算 |

## 事件

[Session 事件](subsystems/session.zh.md)记录持久事实。[Native 运行时事件](event-producer-consumer.zh.md)协调活动插件。插件通过选定 Host 的作用域发布和订阅。

<a id="turn-flow"></a>
## 轮次流程

一个 **step** 包含一次模型请求及该请求调用的工具。Program 持有收件箱并记录 turn 与 step 的生命周期。

派发前，[Headless](../Engine/core/native-headless/README.zh.md) 解析选定的模型路由、捕获可见工具架构、准备指令和上下文，并应用 step 准入。Program 先持久化已接纳的请求状态，再派生和派发模型请求。[模型执行器](../Engine/core/native-model-execution/README.zh.md) 向 Program 返回流式响应及失败事实。工具调用通过[执行流程](tool-execution-pipeline.zh.md)运行。写入器在 Program 报告完成前持久化结算。

新 Session 在当前平台插件加载之后，于首个 `turn/start` 的同一批中追加读取时必需的 `native-turn/executor`。该事实选择进程内 Rust 控制器，由它准入每个 step，并交出采样、精确工具结算、压缩和停止。Headless 仍负责模型流、工具和审批，并且是唯一的 Session 写入者。本 Session 自己的事件里已经有轮次、但没有该事实时，继续使用 TypeScript 循环。新 Session 或已记录的 Rust 事实在当前平台插件无法加载时，会在接纳提示词之前拒绝，该新 Session 不记录该事实。已发布的 Linux 载荷链接 glibc 2.28。发布矩阵提供 `linux-x64`、`linux-arm64`、`darwin-arm64`、`darwin-x64` 和 `win32-x64`，路径为 `native/<platform>-<arch>/turn-control.node`，并附带 Apache-2.0 `LICENSE` 与上游 `NOTICE`。本工作区只验证了 Linux x64 载荷。

[时序图](agent-lifecycle.zh.md)展示持久化写入、模型操作和工具操作的顺序。

## 会话日志

模型可见历史源自日志。需要跨回放保留已接纳事实时，扩展 `SessionEventMap`。[Session 投影](../Engine/session/session-projection/README.zh.md)将精确的事件截面归并为类型化状态和客户端值。[格式参考](session-format-status.zh.md)定义已发行世代及其迁移规则。

## 能力 seam

一个 **seam** 是一项可替换能力，包含三种角色：声明接口的 **Service Definition**、实现它的 **Service Provider**，以及使用它的 **Consumer**（通常是面向模型的工具）。一个包可以合并承担多个角色，但单一角色本身不是 seam；添加一项能力意味着把三者一并设计（[能力图](capability-seams.zh.md)）。

seam 正是替换一个提供方就能改变整个产品的原因。文件系统与进程提供方共享同一个执行世界，因此把它们指向远程沙箱，也就把 Bash、PTY 和 LSP 一并搬了过去，无需提供方专用 fork。[subagent 提供方](subsystems/subagent.zh.md)在同一个接口之后同样千差万别，从新建一个子 agent，到把一个轮次委派给另一个产品。

[实验性 Agent Teams](subsystems/agent-team.zh.md) 是 Native 运行时上以 `agentTeams` 提供、公开发布且显式启用的协作 seam，在可继续 subagent 之上提供持久 roster、任务板和 mailbox。

## 新行为的归属位置

| 变更 | 扩展点 |
|---|---|
| 增加模型 Provider | [Native 模型适配器](cookbook/adding-an-llm-adapter.zh.md) |
| 增加面向模型的工具 | [Native 工具贡献](cookbook/adding-a-tool.zh.md) |
| 为每个 Session 选择能力 | [Agent 预设](../Engine/preset/agent-presets/README.zh.md) |
| 增加 shell 或终端执行 | [Shell 和终端 Provider](subsystems/shell.zh.md) |
| 增加人工命令 | [命令注册表](subsystems/commands.zh.md) |
| 通过 webhook 启动 Session | [经过认证的 webhook 规则](subsystems/webhook.zh.md) |
| 增加模型可见上下文 | [提示词和请求上下文](subsystems/system-prompt.zh.md) |
| 存储 Session 历史 | [Session 持久化 Definition](subsystems/persistence.zh.md) |
| 增加 Chat 节点 | [Conversation 节点与渲染器](subsystems/conversation.zh.md) |
