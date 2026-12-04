# 用户审批

[English](approval.md) | 中文

[Native 审批 Provider](../../Modules/Official/interaction/native-approval) 判定某一具体操作能否继续。[审批 Definition](../../Engine/core/approval-definition) 描述请求、结果和持久策略覆盖。Web 和 ACP 为自己负责的 Session 提供应答者。


## 标识与结果

以前记录的 Session 用 `ApprovalRequestId` 配对 `approval/asked` 和 `approval/decided`。Native 请求用 `NativeApprovalRequestId` 配对自己的事件。

```ts type-equiv
/** Opaque identity pairing one compatibility approval question with its decision. */
type ApprovalRequestId = Branded<'ApprovalRequestId'>
```

`ApprovalOutcome` 是闭合的，且失败时拒绝。`allowed-once` 仅授权所询问的那一个操作；调用方对 `rejected`、`cancelled` 和 `unavailable` 均执行拒绝。缺失、不负责该请求、抛异常或不合规的应答者会产生 `unavailable`，而非放行。

```ts type-equiv
/** One-shot outcome returned by the compatibility answerer chain. */
type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
```

## 按会话策略

最新的 `approval/policy` 事件覆盖 profile 设置。`ask` 时，Provider 将请求交给所属作用域的应答者。`never` 时直接返回 `rejected`。

```ts type-equiv
/** Per-Session policy accepted by compatibility approval consumers. */
type ApprovalPolicy = 'ask' | 'never'
```

两种策略都会将各自完整的当前含义贡献给缓存安全的运行时上下文快照。带来源的 `user/message` 是持久化且模型可见的输入；审批状态变化时，会在保留的历史后追加一份新的完整快照，而不触碰承载渲染后系统提示词的 `system/message` 节点。

## 审批请求

旧注册表的测试使用此 owner 与调用参数。[Native Definition](../../Engine/core/approval-definition/src/index.ts) 定义当前请求和应答者类型。

```ts type-equiv
/** Framework-free request passed to the compatibility approval service. */
interface ApprovalRequest<AgentOwner> {
  readonly agent: AgentOwner
  readonly toolName: string
  readonly callId?: ToolCallId
  readonly reason?: string
  readonly signal?: AbortSignal
}
```

## 分发与审计

Program 通过活动 Session 写入器记录审批问题和决定。工具执行前必须确认决定已经持久化。

审计事件仅写入日志，不进入模型 transcript（文本记录）。模型可见的行为是调用方派生的工具结果与当前运行时上下文快照。服务 dispose（资源释放）时会移除其上下文贡献；应答者监听器独立地通过 effect 绑定到其所属插件。

## Native 审批分派

Provider 校验实际注册的 Agent。应答者返回 `undefined` 时，交给下一个应答者。无人应答时返回 `unavailable`，Provider 停止时将未完成请求结算为 `cancelled`。

原生 Provider 不拥有 Session 或 Cordis 事件。其消费应用记录 `native-approval/asked` 和 `native-approval/decided` 审计对，然后渲染工具 outcome。原生 headless 将该路径应用于固定 `write_file` 工具，并转交给声明审批 reason 的贡献工具。不同的事件名称使原生请求 id 和策略数据与 user-approval 审计 payload 分离。

普通根请求的工具所有者可以提供完整的已解析 cwd 与目标身份。NativeTools 绑定分离、冻结且已验证的 JSON 参数；headless 将工具名、这些身份及规范参数生成指纹，对象键排序而数组顺序保留。记住的决定在既有 `native-approval/decided` 事件中携带 `NativeApprovalSessionGrant`。唯一写入者读取该持久前缀，只复用原 Session 身份与完全相同的指纹。冷恢复可以复用；fork 或复制前缀保留原身份，不能继承其权限。`never`、执行策略拒绝、精确所有者审批和委派拒绝均优先于复用。决定追加与 flush 必须在执行前成功。沙箱升级及没有完整所有者上下文的请求仍只允许一次。

源码：[`rsh/Modules/Official/interaction/native-approval/src/index.ts`](../../Modules/Official/interaction/native-approval/src/index.ts)
