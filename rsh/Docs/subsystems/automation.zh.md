# Agent 自动化

[English](automation.md) | 中文

[定时任务插件](../../Modules/Official/automation/task-scheduler/README.zh.md) 根据持久化计划组织独立的 Agent 执行。[决策记录](../../../.agents/notes/implemented/feature/2026-09-15-agent-task-scheduler.zh.md) 说明重启恢复与防止重复执行的取舍。已有的[会话内提醒](schedule.zh.md) 具有独立的所有者与交付约定。

## 记录与权威来源

[TaskInput 和 Task](../../Modules/Official/automation/task-scheduler/src/types.ts) 保存标题、提示词、绝对工作区路径、提供方与模型标识、首次目标时间及可选的固定周期。兼容层计划保存 Agent 和权限预设；原生计划改为保存不可变的 Program 路线与已解析的执行配置。计划属于创建它的会话。状态控制后续执行的准入；下一目标时间为空表示单次任务已经领取。凭据保留在提供方的凭据服务中。

[Run](../../Modules/Official/automation/task-scheduler/src/types.ts) 标识一次执行，记录计划时间、开始时间、截止时间、结算时间、执行会话链接和结果。所有数字时间均为 Unix 毫秒。SQLite 是计划和回执的权威来源；执行会话是模型消息与工具结果的权威来源。完成回执表示持久化的 Agent 轮次已结束，不代表生成的代码通过了验证。

## 启动时间窗口

可选 RFC 3339 字段 `TaskInput.endAt` 不包含结束时刻，且必须晚于 `at`。计划到期清除后续启动，不取消正在执行的记录。启动恢复不补执行已经超过结束时间的计划。`Task.nextAt` 为 null 也可表示有界周期计划已无后续安排，不只表示单次已领取。`CreateTaskRequest` 与 `task_schedule.end_at` 共用此存储校验。

## 准入与生命周期

[TaskStore](../../Modules/Official/automation/task-scheduler/src/store.ts) 在同一个 SQLite 即时事务中创建运行回执并推进下次目标时间。任务与目标时间的唯一约束，以及运行中领取记录检查，防止同一次执行重复准入，也防止同一任务的领取重叠。错过的周期合并为最近一次到期目标。超时领取记录转为中断并暂停所属任务，因为其外部影响无法确定。

[SchedulerEngine](../../Modules/Official/automation/task-scheduler/src/engine.ts) 负责轮询和取消。[Native Provider](../../Modules/Official/automation/task-scheduler/src/native-registry.ts) 通过所选 Program 的根 Session 执行，拒绝已存路线漂移，并读取持久化轮次结算。插件卸载会停止准入、等待取消完成，再关闭连接。保存的计划在重启后仍可用。

## 提醒记录

`TaskNotice` 表示应用范围内一次执行的一张提醒卡，从到点原位更新为实际结果，包含稳定的执行/阶段标识、标题、有界正文、时间、可选执行会话标识和已读标记。已提交的计划和运行记录是权威数据源；排队与已调度的到点提醒使用相同的任务/目标时间标识。SQLite 第二版新增的 `notice_reads` 表只保存显式确认；清理运行记录时同时清理其确认行。到点提醒不声明执行成功。系统通知是未读提醒的尽力投递投影。

## 迁移边界

GUI 契约包括 `CreateTaskRequest`（用户填写的计划字段）、`SchedulerOwner`（可选的已打开根会话）和 `SchedulerSnapshot`（所属会话的计划、运行记录与周期限制），声明位于 [gui-types.ts](../../Modules/Official/automation/task-scheduler/src/gui-types.ts)。

[插件组装和会话范围的管理工具](../../Modules/Official/automation/task-scheduler/src/native.ts) 连接这些组件。已认证的设置面板通过[计划控制器](../../Programs/Web/host/native-schedule-controller/README.zh.md) 管理所选根 Session 的计划。

## Native API

[计划请求和快照](../../Modules/Official/automation/task-scheduler/src/native-types.ts) 定义管理数据。
