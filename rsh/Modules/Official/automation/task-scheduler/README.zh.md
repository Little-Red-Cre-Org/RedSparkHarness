---
description: "持久化定时提醒、周期任务和目标任务。"
kind: "package-reference"
---
# @redspark/rsh-task-scheduler

[English](README.md) | 中文

## 概述

创建定时提醒、周期任务或按完成标准推进的目标任务。计划在重启后保留，执行结果保存在会话中。个人提醒追加到创建它的交互式 Session。Goal 通过所选的 Goal Provider 和轮次驱动器在定时根 Session 继续。应用必须保持运行，系统休眠时不保证提醒送达。

## 目录

- [目标任务](#goal-tasks)
- [开发备注](#dev-note)
- [使用本包](#use-this-package)
- [图形管理](#graphical-management)
- [主动提醒](#reminders)
- [时间窗口与管理界面](#schedule-window-and-workspace)
- [配置](#configuration)
- [架构](#architecture)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用本包

随附的 `native-web` 和 `native-tui` profile 在首次使用时安装原生调度器。各 profile 在自身目录中使用独立的 SQLite 数据库。根 Agent 可通过 `task_schedule` 创建、列出、暂停、恢复、删除定时 Agent 工作、Goal 任务和个人提醒并查看历史。Agent 与 Goal 执行使用所属 Program 的根 Session 执行权，并将结果写入独立 Session；Goal 轮次在同一个定时根 Session 内继续。Native 个人提醒通过创建时的交互式根 Session 唯一 writer 追加一条稳定标识的提醒记录，且不会启动模型轮次。Program 会在发布维护 owner 前持久化计划任务来源，因此 Provider 替换和冷恢复后仍会禁止定时根 Session 使用交互式任务管理。重新加载原生 profile 时，管理工具会重新绑定到同一活动交互式根 Session；delegated Agent 和定时执行 Agent 仍不能管理任务。当 `promptToolPreparation` 可见，或所选 `rootExecution` 带有该端口时，调度器绑定 `prepare`。它会在恢复或分叉比较前为符合条件的交互式根安装 `task_schedule`，定时和 delegated 接纳则不会安装。比较被拒绝时只移除该次尝试创建的注册；释放 owner 不会移除它。已保存的计划在进程重启后仍可使用，但中断记录不会自动重放或重新启用 Goal。Goal 任务需要 Goal Provider 和轮次驱动器；随附的 native-web profile 会安装它们。原生入口拒绝兼容层预设记录。现有 profile 文件归用户所有，模板变化不会覆盖它们。

`taskScheduler.listSchedules()` 返回不含提示或捕获执行配置的活动、暂停和失败计划。计划与执行记录事务提交后，`onSchedulesChanged()` 会通知观察者。

在 Host profile 中安装 `./native` 入口，提供 `rootExecution`、`activeSessions`、`agents` 和 `tools`。调度 Goal 还需要 Goal Provider 与 continuation driver。数据库使用独立的本地 SQLite 文件和绝对路径。加载插件后启动调度。

桌面端通过 Native 装配默认启用本插件，使用 Harness 主目录中的 `task-scheduler.sqlite`。源码完成构建后，`pnpm dsh --profile native-web` 会启动同一组合。[Native 调度控制器](../../../../Programs/Web/host/native-schedule-controller/README.zh.md)通过 Native Web 连接提供调度。Profile 补丁可以覆盖 `task-scheduler` 行或显式禁用它。

在普通对话中让 Agent 使用 `task_schedule` 创建任务，提供标题、任务内容、带 UTC 偏移量的未来 RFC 3339 时间 `at`，以及可选的周期秒数 `every_seconds`。周期按照固定经过时间计算，不是日历规则。设置 `kind: "goal"` 和 `completion_criteria` 可创建目标任务；`max_goal_rounds` 设置首次轮数上限。Native 个人提醒会直接追加到创建它的 Session，不调用模型。计划从创建它的 Session 捕获工作区和模型。不复制 API 密钥或访问令牌。每次执行仍遵守原有权限及审批机制。

同一工具支持 `list`、`pause`、`resume`、`delete`、`history`。管理范围限于创建任务的会话，分支会话不能管理父会话的任务。定时执行会话不能再创建定时任务。暂停和删除 Agent 工作只阻止后续启动，不取消已经开始的轮次；暂停 Goal 也会暂停其活动续跑。恢复已停止的 Goal 必须在直接的人类输入轮次显式恢复任务；仅冷恢复不会重新启用 Goal。删除后的保留历史仍可由原会话查看。已结束的单次任务不能恢复。

过期单次任务在启动后执行一次。错过多个周期时只执行最近一次到期任务，并保持原周期基准。同一任务存在运行记录时不能启动下一次。执行记录超过截止时间后标为 `interrupted`，任务暂停等待检查，因为可能已经产生外部影响。中断的这一次不会自动重放。完成记录依据持久化的 Agent `turn/end` 事件；`completed` 只表示 Agent 轮次完成，不代表代码验证通过。具体回复和工具结果保存在执行会话中。

<a id="goal-tasks"></a>
## 目标任务

目标任务填写目标和完成标准，在指定未来时间启动一次，使用已有 Goal 服务与轮次驱动器，在同一个定时根 Session 持续推进，不允许设置周期。每次尝试默认最多十轮，并遵守执行时限。只有持久化 Goal 阶段为 complete 且整个根执行已结算，才记录成功；普通回复结束不算完成。Agent 按标准判断并保存证据，这不构成独立正确性认证。暂停、阻塞、超时和中断保留原 Session；在直接的人类输入轮次显式恢复任务后，会恢复同一 Session，轮次耗尽时再增加配置的轮数。程序重启不自动重放结果不确定的工作，也不会重新启用 Goal。profile 必须包含 Goal 工具，并装配 Goal Provider 和轮次驱动器。

<a id="graphical-management"></a>
## 图形管理

在 Native Web 或桌面的「定时任务」中，可以搜索和筛选计划、查看下次执行和保留的回执，以及新建、编辑、暂停、恢复、删除常规定时任务。每个任务归属一个工作区会话，会话空闲时也可管理计划。[Native 调度控制器](../../../../Programs/Web/host/native-schedule-controller/README.zh.md)与 `task_schedule` 共用同一个任务库。

编辑器支持仅一次、每天、周一至周五、每周和固定间隔，可填写结束时间。日历计划暂停后保留所选 UTC+8 时刻，固定间隔则保留暂停时剩余的等待时间。Agent 的每次执行都开启独立会话，可以指定模型及其支持的思考强度。个人提醒出现在所属会话中，无需启动 Agent。任务已有运行记录时会保留执行方式，每条回执仍指向原有会话。

<a id="reminders"></a>
## 主动提醒

Native 个人提醒会向创建它的 Session 追加一条通知。即使会话界面关闭，投递仍通过 Session 写入者完成。已记录的通知可用于查看提醒历史。

<a id="schedule-window-and-workspace"></a>
## 时间窗口与管理界面

设置页分为 **新建任务、任务列表、运行记录**，顶部展示所属会话的任务概览。创建流程分为任务信息与时间安排。单次任务可设置执行时间；周期任务从创建成功时开始计时，不提供单独的起始时间，只显示间隔与结束条件。可选 **不设结束时间** 保留无限期计划。输入采用北京时间，以 RFC 3339 时刻保存。`endAt`（工具参数 `end_at`）必须严格晚于 `at`，作为不包含该时刻的启动截止点。到达截止点后不再启动任务，包括重启补执行与排队任务；已调度的执行继续遵守原有超时限制。没有后续可执行时刻时 `nextAt` 变为 null；周期仍保持进行中，直到总结束时间。没有下次时间时省略该字段，不回退显示首次执行时间。没有结束时间的旧计划保持原行为。任务卡显示计划起止时间，运行记录显示实际开始与结束，未结束明确标记。保存成功后切换到任务列表。

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `path` | 必填 | 独立 SQLite 文件的绝对路径 |
| `pollMs` | 250 | 到期检查间隔，100–60000 毫秒 |
| `runTimeoutMs` | 600000 | 单次截止时间，1000–86400000 毫秒 |
| `maxConcurrent` | 1 | 最多同时运行的认领数，1–16 |
| `historyLimit` | 50 | 每任务保留的结束记录数及历史响应上限，1–1000 |
| `minEverySeconds` | 300 | 最短可接受周期，60–86400 秒 |

所有数字选项必须为整数。卸载时移除管理工具、停止轮询、取消插件拥有的执行、等待清理并关闭数据库，不删除计划。

<a id="architecture"></a>
## 架构

```mermaid
flowchart LR
  User[Conversation] --> Tool[Scoped task_schedule tool]
  Tool --> Store[SQLite plans and receipts]
  Timer[Disposable timer] --> Store
  Store --> Adapter[Agent execution adapter]
  Adapter --> Runtime[Existing Agent runtime and permission checks]
  Runtime --> Session[Independent persisted session]
  Session --> Receipt[Durable turn settlement]
  Receipt --> Store
  Store --> Root[Native root execution authority]
  Root --> Goal[Goal driver and Goal-source rounds]
  Root --> Reminder[Original interactive Session writer]
  Goal --> Receipt
  Reminder --> Receipt
```

`store.ts` 负责校验和事务认领。`engine.ts` 负责轮询与取消。`native-registry.ts` 通过所选 Program 路由执行，`native.ts` 注册管理工具。提醒使用原根维护 owner，在 receipt 结算前 flush。Goal 需要持久化任务 claim、精确的定时根 owner 和 Goal driver 准入。SQLite 管理任务计划，会话日志管理提醒和 Goal 历史。跨进程认领由所属数据库事务串行化，测试直接验证生命周期，因此不发布 invariant 配套模块。

<a id="model-experience"></a>
## 模型体验

### 任务管理与执行

#### 模型看到什么

一个会话范围的 `task_schedule` 管理工具、JSON 文本结果，以及执行会话中的定时任务内容。工具描述通过真实 Loader 组合快照测试。状态不声称生成代码正确。

#### Token 影响

工具 schema 增加固定提示词成本，列表与历史增加随数据变化的输出。Agent 执行消耗所配置提供方的正常额度；个人提醒不调用模型。

#### KV Cache 影响

配置不变时管理工具 schema 稳定。独立执行会话不复用创建对话的历史，不保证提供方缓存复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 不提供系统唤醒、应用关闭期间执行、日历 cron 或外部消息平台集成。
- 认领后、提交模型前崩溃可能使该次未执行。为了避免重复外部操作，有意不重放；补建任务前请检查中断记录。
- 保留数量限制针对运行记录，不限制执行会话或任务总数。会话管理负责删除执行过程。
- 预设标识在执行时指向当前定义。删除提供方、工作区或预设可能使已有任务失败。凭证仍归普通提供方服务管理。

[决策记录](../../../../../.agents/notes/implemented/feature/2026-09-15-agent-task-scheduler.zh.md)说明生命周期和持久化的取舍。

运行记录提供展开详情、查看执行会话和确认删除按钮。删除已结束记录时会归档对应执行会话并移除提醒；删除执行会话时会同步隐藏对应历史和提醒。周期计划保留到用户明确删除。后台提醒轮询会刷新新建的执行会话，关闭设置时也会同步到左侧列表。

周期提醒以创建时刻（或用户选择的开始时刻）为计时起点，首次在一个完整间隔后触发，再按固定时间网格运行，结束时间为不再触发的边界。明确以“提醒我”表达的个人提醒直接生成持久化提醒记录，不排队调用模型；目标任务和其他工作仍通过 Agent 执行。后台默认每 250 毫秒检查，前台每 500 毫秒读取提醒；系统休眠、应用关闭及事件循环阻塞仍可能导致延迟。恢复时合并过期节点，记录真实触发时间，不伪造准点历史。提醒卡片不显示当前计划的下一次执行时间，统一使用北京时间的日期及冒号时间格式。

同一周期计划在提醒面板只显示一张卡片，更新最近提醒时间与保留的记录数。每轮仍有独立的已读状态及执行记录；新一轮照常弹窗，重启时只展示每个计划最新一轮的提醒。纯提醒不创建 Agent 执行会话。

个人提醒通过创建它的交互式 Session 的唯一 Program writer 追加。写入器在 receipt 成功前完成 flush。删除 Session 后，后续提醒停止投递到该 Session。

创建定时任务时可直接在任务内容中写“5分钟后”“今天下午16:30”“明天上午9点05分”“每5分钟”“持续1小时”或“直到手动停止”。具体时刻固定按北京时间解析。界面默认显示解析后的计划摘要，时间字段收进“调整时间”；描述中的明确规则为只读权威来源。没有写明时间时不会默认立即执行。周期任务以创建成功时间作为计时起点，不再显示起始时间，首次执行发生在一个完整间隔之后。

自然语言时间支持中文及数字时长、组合倒计时、北京时间日期与时刻、半点与一刻、星期、每天或每周固定时刻，以及具体截止时刻。不带日期的单次时刻代表今天，过期不能自动顺延；每天和每周固定时刻取下一次并保存为UTC+8固定间隔。引号内的内容不参与时间识别。多个时刻、按月、按年、工作日、节假日和按次数结束等尚不支持的规则需明确处理，不能近似换算。个人提醒与检查代码后汇报等执行任务分别处理。

<a id="dev-note"></a>
### 开发备注

无。
