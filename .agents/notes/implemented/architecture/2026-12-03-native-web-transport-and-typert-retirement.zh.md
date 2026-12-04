# Agent Note: Native Web 传输与 Typert 退役

Status: implemented

[English](2026-12-03-native-web-transport-and-typert-retirement.md) | 中文

## Problem

Web 与 Desktop 组合选用 Native Connection 和渲染器。随程序提供的 profile 停止挂载 Cordis 浏览器适配器和 Typert 编译阶段后，这两部分仍维持着另一套包与产物。

## Decision

发布 Native Host、浏览器 Connection 和渲染器入口。渲染器拥有可观察的插槽状态与 React 挂载。安装以 Native effect 拥有延迟的插槽注册，取消时在异步清理前关闭注册入口。Web 与 Desktop 共享 Host 注册表，并分别拥有各自的物理传输。

构建直接消费 TypeScript 输出。运行时服务通过 Native Program profile 安装。依赖约束拒绝清单、npm 别名和解析后锁文件中的已退役框架引用。

Web 工具目录通过 Native 工具注册表读取搜索与抓取的 schema。形成正式配置档的服务记录 DeepSeek 搜索请求，再发送请求。HTTP 抓取、工具截止时间和大结果溢写以同一套 Native 装配测试。

Native 回放通过模型 Provider 读取历史请求和 Session 夹具。调度器和 Webhook 注册使用所选 Program 的根执行权威。工作区 Provider 管理既有 v2 域，可向 Native 不变式注册表注册缓存检查。

Native 技能注册表按 Agent 作用域解析技能。文件系统提供方在选定的工作区文件系统中发现并读取文件。请求上下文提供方持久记录目录替换与手动调用。技能和 Archify 回放覆盖自动路由、手动调用及会话冷恢复。

终端模型工具直接注册到 Native 工具注册表。会话所有权由 Native 终端注册表检查，后台发送向 Native Jobs Provider 发布输出。

Native PTY 后端通过 Session 的追加检查保留分配时的沙箱模式。只有确认清理完成才释放检查；真实 Bash 回归覆盖持久状态、已打开及正在创建的终端。

终端注册表继续报告取消时的原始原因，并在释放 Agent 时上报后端清理失败。持久 Bash 和 PowerShell 通过 Native 注册表读取退出状态，并在命令取消或工具卸载后释放旧 PTY。

Native 钩子协议为已观测的钩子调用和结果注册 Session 追加守卫。Headless 在准备请求上下文前广播会话启动事件，Codex 桥接在请求持久化接纳后消费对应会话的钩子上下文。 Claude Code 桥接观测子代理所有者的挂载和释放，并在子代理的首个获准请求中投递启动上下文。它还观测远程子代理通知，无需取得远程写入器。

OpenTelemetry Provider 按 Session 串行处理持久反馈前缀，交给 SDK 前应用对应作用域的脱敏策略。进程禁用开关跳过传输初始化。若 collector 阻塞，SDK 关闭等待达到时限后会告警，Host 可继续关闭。

所有者写入工具结果后，Native 工具注册表会等待结果观察者完成。交付工具在成功的调用被接纳后记录声明，适用于 PTC 和外部 broker 调用。 Native 编辑器的四种命令使用选定的文件系统和观察策略。SDK 回放覆盖创建、查看和唯一替换。

Native 待办工具和 Client 投影共享已发布的待办事件。诊断伴生检查校验已挂载的 Session 所有者，不将当前并行工作设置用于历史待办列表。

Native 压缩服务、Basic Provider、结果裁剪器和 `/compact` 命令使用同一套已发布的 Session 事件。诊断回放继承的事务，用 `session/end-seed` 识别已退役的孤立开始标记，并通过选定的 Session 所有者检查新写入。

Native 工具策略负责协作式截止时间和重复调用提醒。Session 搜索使用同一截止时间信号校验工作区祖先，并在正在运行的授权操作结束后返回。

Bash 与 PowerShell 命令工具、本地和受限执行器以及受管环境使用 Native 安装服务。后台命令需要选定的 Jobs 注册表及其配套控制。即使替换 shell 安装项，子进程 Provider 也会继续管理进程直至结束。

权限预设通过一个 Session 批次记录所选预设及变更的沙箱与审批值。`/permission` 与 Web 操作使用同一权限检查。历史预设标识可继续读取，已移除的预设无法重新选中。

文件补全由确切的活跃 Agent 与 Session 定位工作目录。会话统计和轮次大纲以投影定义注册，沿用各自的检查点 schema。

Native Program 在分发模型请求、执行顶层工具以及结算会话轮次前确认写入。被中断的会话凭已保存的请求和工具意图继续恢复。

Native Web 通过认证的下载路由导出会话 ZIP。预检读取根日志，浏览器的 GET 按需读取子会话和附件。

会话查询工具读取调用方的确切会话及其工作区权限。工具目录从 Native 注册表读取 schema。

SQLite 查询由 Native Provider 组合精确读取和全文索引，继续校验写入源切换及游标所属的代。兼容加载器测试使用无需索引的精确查询 fixture。

Native 精确读取器通过同一来源选择路径提供原始事件追踪与经过校验的观察租约。脱离运行时的观察保留不可变事件，并在复用前检查持久化修订。已发布会话历史沿用原有格式，中断轮次在内存中闭合。

Native 提问工具向所选回答者传递确切的执行 Agent 与 Session。消息反馈在持久化预检后重新检查活动会话写入者。Provider 请求可以重试未被接受的反馈后缀，后续请求只发送已接受水位之后的事件。

DeepSeek 请求扩展共用一个按 scope 查找的 Native 注册表。包元数据来自选定安装。会话日志贡献方检查确切的活动 owner，并在读取响应流前 flush 已接受的水位。

Native token 计量器向压缩提供回放估算器。组合选用 Session 投影注册表时，还注册用量、压力和构成三个折叠。计量沿用相同的折叠和定价规则读取已发布日志。

Native spill 存储持有已接纳的写入和启动清理，直到释放结束。策略限制最终工具文本和程序调用持久副本的大小。程序收到完整结果，Session 写入方等待持久副本。

Native PTC 预设通过常驻组合选择工具呈现方式，并在该作用域注册代码传输工具。独立的 Cordis 预设安装器已退役。

Native 指令提供方保留持久基线，并在结果获准后接收文件系统观察。准备读取文件期间收到的新访问记录会留到下一次请求。准备被取消时，已取出的访问记录会恢复，供重试使用。

Native Session 标题沿用持久事件、人类输入判定、标题归一化和客户端投影。诊断在已接纳的前缀中校验标题引用，包括同一次追加批次中的较早人类消息。

Claude Code 在所选提供方作用域注册 Native 外部驱动。官方 Agent SDK 测试使用受管理的 Native subprocess，继续覆盖就绪、取消、失败诊断和工作区读取。

MCP 客户端在 Native 工具作用域保留服务器命名空间，直到连接和已接纳调用全部关闭。工具注册表校验服务声明的数值和数组项数约束。图片经 Session 中记录的模型路由校验后进入持久附件存储。记忆服务示例由 Native JSON 补丁加载。

DeepSeek 官方模型由 Native 安装提供。Host 在替换前校验路由、模型目录和策略配置。流式调用继续按请求读取凭据，并在既有会话写入者的作用域内准备请求扩展。

Native 任务控制工具查询、等待和取消归属确切 Agent 的后台工作。工具目录直接读取注册表公布的 schema。Cordis 任务注册表和控制插件已退役。Loader 测试保留前台一次性委派和可继续委派。Native profile 提供归 Agent 所有的后台任务。

pi-ai 的 Native Provider 统一发布目录、登录流程和模型流。外部设置更改经过同一模型配置校验，应用失败时保留已接受的路由与重试策略。仅含注释的 YAML 设置文档继续按空文档加载。

Native 授权 Provider 管理凭据尝试，结算时发送确切的尝试标识。诊断订阅检查这次尝试已经释放其键。

保留 Native 凭据类型和文件后端。Provider 在安装时捕获启动环境，关闭时已接纳的写入可以在文件锁下完成。

Native 文件设置 Provider 在文件锁内保存所有分节，保留未修改的 YAML 注释。监听器就绪后会补读文档，关闭时等待已接受的操作。

## Alternatives considered

**在包构建中保留 Typert 生成器。** 文档读取工具需要现存 Cordis 服务和事件的类型图。运行时编解码器和 Remote 出口生成会保留已无随程序发布的使用方的包与 CI 准备阶段。

**保留 Cordis 浏览器适配器来测试注册生命周期。** Native 资源所有者测试直接覆盖注册清理与取消。Web 和 Desktop 的构建产物测试覆盖程序的装配。

## Consequences

[Web 传输](../../../../rsh/Docs/api-gateway.zh.md) 定义当前公共接口。受支持的 profile 继续使用现有请求与 Session 格式。[Typert Gateway 决策](2026-08-02-typert-remote-method-calls.zh.md) 记录退役协议。

Native 用户提问注册表和计划模式插件负责人工审核及步骤准入时的选择。重新打开计划会话时恢复最新的持久化布尔状态，拒绝格式错误的状态值。各应用传输沿用既有问答协议。

终端 Goal 命令通过 Native 命令注册表分发。Goal 变更提交后，匹配的活跃所有者接收目标附件，供下一轮使用。 面向模型的 Goal 工具读取匹配的活跃 Session 当前轮次，授权人类直接操作，并接纳匹配的自主轮次提交的完成或阻塞报告。

Native Goal 服务和自动轮次驱动校验现有事件并恢复持久化状态。追加校验可见同批次中排在候选事件之前的事件，因此可以将目标创建与首轮提示一起校验。拒绝后不会追加任何候选事件。

已交付的预设通过 Native 提示词注册表登记前缀和后缀。作用域覆盖、变量插值、完整提示词和运行时上下文抑制随预设卸载释放。

模型执行器按选定的提供方执行重试。排程和开始事件在退避及再次发送请求前持久化。真实本地 HTTP 验证覆盖连接拒绝、流断开、空响应、超时和预算耗尽。

用户设置只由 Native Host 注册、解析和持久化。保留的旧 Loader fixture 从各自的安装项读取预设与默认路由。Web 编辑通过命名空间版本记录更新，文件变更和已接受的通知沿用现有 owner 生命周期。

附件 API 和本地 Provider 在 Native 安装范围管理图片准入、原样文件和推理请求版本。文件搜索由 Native 工具注册表派发，作用域决定 schema 和指引可见性；完整结果采用既有溢出存储引用。

Native 命令服务为确切的 Agent 与根 Session 持久化配对的调用与结果记录。可选诊断会校验已有记录与待追加批次，允许进程中断留下未配对的调用，并拒绝重复结果。

会话内 Schedule 通过确切的 Native 根 owner 接纳工具调用、交付计时提醒并刷新写入。可选投影和追加诊断均按继承事件数量划分边界，仅校验会话拥有的后缀。检查点版本 2 和 Schedule 事件版本 1 仍可读取。

Native 文件工具通过作用域内的观测策略取得修改守卫。本地和沙箱 Provider 保留原子提交、目标重新校验与关闭时的取消能力。Native Host 负责接纳和释放 Provider。

Native 进程沙箱负责选择运行器及清理授权。文件和进程 Consumer 共用 Session 显式沙箱模式的折叠结果。审批记录保留原有事件名，Native Program 通过唯一的 Session 写入器记录当前审批决定。

Native 的 Workflow 和 Ralph 从选定的工作流 Provider 启动。即使自定义 Provider 在启动时同步报告子任务，父级会话也先记录工作流开始。在可选的诊断模式下，归属会话检查在途记录和待提交批次，并允许中断造成的不完整后缀。

CLI 只运行 Native profile。ACP、SDK 和 Codex 子进程依旧使用各自的 Native 适配器。本地 subprocess Provider 拥有命令、终端及连接的生命周期，退出测试在实际子进程中验证受管范围。

Native Program 持有活动 Session 生命周期，并通过选定的 JSONL 写入器追加事件。JSONL 后端保留世代迁移、崩溃恢复和双写租约。Subagent 协议读取已发行的目录事件，Native 发现通过持久化的 Session 父子关系与描述符运行。

常驻轮次准入使用独占写入器持有的已确认事件前缀。每次刷写成功后扩展此前缀。冷启动准入仍会验证已存储的历史。发布检查验证两个 Native CLI 版本各自的依赖闭包，以及 SDK 消费方安装的精确 CLI 版本。
