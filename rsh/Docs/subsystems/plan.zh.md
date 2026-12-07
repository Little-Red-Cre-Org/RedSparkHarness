# 计划模式

[English](plan.md) | 中文

[计划模式插件](../../Modules/Official/plan/plan-mode/README.zh.md)管理每个活跃 Session 的协作状态。计划模式向模型提供指引。沙箱和审批策略各自控制工具权限。

## 持久化与恢复

`plan/mode` 是一个整体更新的 Session 事件，包含布尔型 `active`。回放使用最后一个事件的值，尚未记录时则默认关闭。读取持久化事件时，遇到无效的 `active` 会拒绝恢复该 Session。

轮次之间的选择立即提交。轮次内的选择等待接受下一步骤。需要通知模型时，插件先把通知作为 `user/message` 持久化，再记录对应的 `plan/mode`。如果通知在步骤提交前到达，程序会重新读取候选输入。审核获批是静默退出，结果由工具回复告知模型。

<a id="configuration"></a>

## 配置

```ts type-equiv
/** Deployment-owned plan guidance. */
interface PlanModeConfig {
  /** Guidance included in the logged notice when entering plan mode. */
  section: string
}
```

必填字段 `section` 为非空白字符串，提供进入计划模式时随通知提交的指引。未知字段会在加载时失败。

## 退出工具与 /plan 命令

[`exit_plan_mode`](../generated/tool-catalog.zh.md#redsparkrsh-plan-mode) 始终注册，只在计划模式中接受执行。它通过[用户问答服务](user-questions.zh.md)提交以一级标题开头的 Markdown 计划，等待人类决定。获批后，在下一次接受的步骤记录静默退出。

装配 `commands` 后，`/plan` 进入计划模式，`/plan off` 离开，其他参数作为下一步骤的用户消息提交。Web 接口通过 `planMode.state(owner)` 和 `planMode.select(owner, active, signal)` 读取和选择模式，需要传入完全匹配的活跃 Session 所有者。
