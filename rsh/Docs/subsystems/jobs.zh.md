# 后台任务运行时

[English](jobs.md) | 中文

[Native 任务注册表](../../Engine/core/native-jobs/README.zh.md)负责进程内后台任务。Shell、终端和一次性 Subagent 工具以当前存活的 [Agent](core.zh.md) 实例提交任务。[Native 任务控制工具](../../Engine/jobs/native-tool-jobs/README.zh.md)向模型公开同一份记录，Web Host 则把任务状态投影到 Session 标题栏。

## 标识与准入

注册表分配格式为 `<kind>-N` 的[品牌化标识](core.zh.md#branded-ids)。读取、等待或取消任务时，必须使用启动任务的同一已注册 Agent 实例。注册表先校验活动任务数量上限、种类和标签，再调用生产方。`running` 和 `stopping` 状态均计入上限。每条记录提供标识、种类、标签、所有者、状态和启动时间，以及可用时的结束时间与详情。

## 执行与输出

生产方接收取消信号和用于提交有界 UTF-8 输出的回调。结算后的状态为 `completed`、`failed` 或 `cancelled`。最终输出会替换已保留的实时文本。生产方省略最终输出时，注册表继续保留实时文本。重复读取仍可取得保留文本和截断标记。任务注册表在内存中保存记录，程序将模型能看到的工具结果记录到 Session。

## 取消与生命周期

取消操作将活动任务标记为 `stopping` 并向生产方发出信号。生产方等待其拥有的资源结束后报告终态。等待操作使用自己的超时和取消信号。释放 Agent 或关闭 Host 时，注册表会请求取消并等待相关活动任务结束。访问任务需要取得原先的 Agent 注册，即使替换 Agent 使用同一 Session 也是如此。

来源：[NativeJobRegistry](../../Engine/core/native-jobs/src/index.ts)
