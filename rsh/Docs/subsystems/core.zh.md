# Core

[English](core.md) | 中文

[Native Agent](../../Engine/core/native-agent/README.zh.md) 持有活动 Agent 的身份。[Native Headless](../../Engine/core/native-headless/README.zh.md) 执行根任务和委派任务的 turn。各受支持的 Program 通过 [Native 运行时](../../Core/runtime-diagnostics/native-runtime/README.zh.md) 安装选定的服务。

<a id="the-agent-handle"></a>
## Agent 与 Session 的所有权

活动 Agent 决定其可见的贡献。[Session 执行 Provider](../../Engine/core/native-session-execution/README.zh.md) 通过 `activeSessions` 暴露精确的 Agent 和 Session。Program 持有写入器，并通过 `rootExecution` 提供精确根任务的准入、空闲维护、取消和派生操作。

<a id="native-session-execution-policy"></a>
## Native Session 执行策略

Session 的策略记录可执行它的路由和该路由必须执行的限制。Headless 在接纳下一项模型操作前验证已发行的策略。[执行策略](../../Engine/core/native-session-execution/src/execution-policy.ts) 定义持久载荷，[Session 子系统](session.zh.md) 说明回放行为。

<a id="extension-points"></a>

## 扩展点

[提示词注册表](system-prompt.zh.md) 组装面向模型的上下文。[工具注册表](tools.zh.md) 选择贡献和执行策略。[模型执行器](../../Engine/core/native-model-execution/README.zh.md) 结算 Provider 的流式响应；Program 通过选定的 Session 写入器记录模型可见的输入和输出。

<a id="initiating-agent"></a>

<a id="interception-decisions"></a>
## 作用域执行

Program 向工具和策略 Hook 提供精确的执行 Agent。工具与 step 的准入约定在派发前发布结果。

<a id="branded-ids"></a>
## 品牌标识符

跨包标识符使用共享的 [brand 包](../../Core/util/brand/README.zh.md)。
