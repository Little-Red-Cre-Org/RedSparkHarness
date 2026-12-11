---
description: "原生 profile 可接收可撤销的工具贡献，同时应用仍保留唯一的持久 Session 结果记录。"
kind: "package-reference"
---

# @redspark/rsh-native-tools

[English](README.md) | 中文

## 概述

`dsh-native-tools` 为原生 profile 添加按作用域可见的模型工具和类型化程序绑定。贡献共享校验、审批、取消和结果处理。应用保留唯一 Session writer，并决定完成的结果何时持久化。

## 目录

- [配置](#configuration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="configuration"></a>
## 配置

`./native` 入口接受 `mode: native | ptc | both`（默认 `both`）。Native 模式对模型调用隐藏 `run_code`；PTC 模式只暴露该传输，并要求存在可见的已注册 `run_code`；both 模式暴露所有可见工具。子作用域用 `presentAs(mode, scope)` 遮蔽该选择；最近的声明生效，同一作用域的第二次声明失败。各模式的程序绑定保留同一组按作用域可见的能力。未知配置字段会使激活失败。

Value 贡献声明输出 schema；注册表捕获它，校验分离的 JSON，再呈现规范结果。作用域限制和 guard 在审批前及 executor 进入前检查。允许列表未点名的内置工具，以及之后注册到该作用域的工具，同样隐藏。移除贡献会关闭准入、取消已捕获调用，并排空实际工作后才完成 disposer。结果 policy 必须恰好委托一次；finalizer 在应用记录结果前完成。Program 写入结果后等待 `acceptResult()`，让观察者完成其拥有的 Session 写入。带来源的额外上下文与规范 JSON 分开保留。

工具注册表在工具参数和声明的返回值上校验闭区间数值边界（`minimum`、`maximum`）和数组项数（`minItems`、`maxItems`）。字符串 `format` 作为注解传递给调用方，具体格式由接收协议校验。

操作所有者只有在身份对应实际生效 cwd 与执行所用精确解析目标时，才可向普通 `authorize` 传入 `sessionContext: { cwdKey, targetKey }`。注册表绑定冻结且已验证的参数，应用负责匹配与持久化。文件系统变更上下文也可携带后端显示路径，供应用检查解析符号链接前的路径。文件系统审批可要求在规范根目录下按目录描述符发布，工具必须将该要求传给文件系统 Provider。缺失或不完整的上下文不能宣告可记住的审批。`requestApproval` 始终丢弃可复用上下文，仅用于一次沙箱升级；委派调用不会获得可复用候选。

`captureModelSnapshot()` 与 `captureProgramSnapshot()` 将 schema 和执行权绑定到精确注册。`includesRegistration()` 按捕获时的 disposer identity 检查注册。消费方会对模型 schema 或 PTC bindings 所用的同一快照执行可见性检查与调用；同名替代注册不会被视为已捕获注册。空 program snapshot 表示明确的空 binding 集合；缺少 program snapshot 则表示该执行没有捕获 PTC 路径。

Engine 外部操作调用会延迟 `acceptResult()`，直到完整工具结果事件持久化。broker 也记录已接受的 settlement 后，`readAcceptedImages()` 才通过捕获的 Native 附件服务解析该结果及其 settlement contexts 中的图片引用；它不接受调用方提供的引用，并返回已验证的存储字节。

`interceptBeforeCall(interceptor, scope?)` 与 `interceptAfterCall(interceptor, scope?)` 安装两个逐调用决策点。两者都是有序 waterfall：监听器要么用 `next()` 委托，要么自行作答，第一个作答的监听器结束整条链。前置决策允许、带理由拒绝，或向消费应用请求单次批准；`allow` 答案可以替换主体收到的已解析参数——已记录的 `tool/call` 参数不随之改写。后置决策放行主体结果，或将其阻断为失败，内容为纠正性反馈。后置的两种答案都可以附带带来源的用户消息，追加在该结果自身的上下文之后。阻断会丢弃主体提供的上下文，与兼容层 `tools/post-execute` 的规则一致。应用也会为自己的内建工具询问这两个点，因此一条策略按工具名声明一次，而不是按传输通道分别声明。

应用可为单次调用提供 `beforeBody`。注册表在完成授权和可见性检查后、执行注册的工具主体前等待该回调。程序内的嵌套调用继承外层调用的回调，并提供嵌套工具名称和取消信号。

贡献可以声明正数 `timeoutMs` 作为主体预算；注册表只记录它。`aroundExecution(policy, scope?)` 在每个主体外层、结果处理之外安装策略。策略收到冻结的工具声明，并且必须恰好调用一次 `next(signal?)`。替换信号会与调用方信号合并，策略自身的结果即为最终结果。先注册的策略包在后注册的策略外层。`onSettlement(policy, scope?)` 安装同步策略，它看到每个已记录结果及其已解析参数的冻结副本，且只能返回用户消息。应用为其记录的每个结果调用一次 `settlementContexts()`，PTC dispatch 对嵌套调用也这样做。这两个钩子支撑原生超时与重复调用 guard。

纯 `./types` 和 `./presentation` 出口与 Host、Client Consumer 共享持久 PTC 事件 payload、通用调用视图和文件 diff。`./presentation` 是 `GenericCallView`、`ToolCallKind` 与 `FileLocation` 的权威声明；兼容 Tools 重新导出这些声明。注册表入口仅属于 Host。这些声明不安装 PTC executor，也不改变 Session 事件名或 payload 字段。

工具可向活跃会话所有者申请单次审批。应用须通过其所有者能力传递请求，并省略可复用授权。

授予额外可写目录的一次性 Headless 启动会检查直接调用和程序目录中实际捕获的前台 shell 注册。所选 shell 工具在首次模型请求前提供其执行器实施的可写目录。持久 shell 无法满足此要求。

<a id="model-experience"></a>
## 模型体验

通过消费的原生应用间接影响模型。选定的 schema 和呈现结果进入模型请求；带来源的额外上下文成为独立的日志消息。

#### KV Cache 影响

消费应用拥有注册 schema 导致的请求前缀变化。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 注册表提供 PTC dispatch 和 TypeScript/Python 绑定呈现器；实际 code-runtime Consumer 与选定的 runtime Provider 是独立安装项。
- 注册表不打开 Session 存储，也不添加第二执行循环。应用拥有持久事件顺序和模型请求。

不发布 invariant companion，因为不存在对所属应用持久结果接受状态的独立观察。

不依赖框架的 `./presentation` 导出拥有通用调用视图、搜索结果的路径及分组匹配类型、网页搜索与抓取结果卡片，以及文件差异。兼容 Tools 重新导出同一组类型，原生搜索把有界展示元数据与权威 Tool 结果一起持久化。

<a id="dev-note"></a>
### 开发备注

无。
