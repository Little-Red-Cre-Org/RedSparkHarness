# 长会话浏览器基准

[English](README.md) | 中文

[long-session.bench.ts](long-session.bench.ts) 测量打开包含 240 轮的合成会话、滚动到最早轮次、切换到 Trajectory，以及流式回复期间输入下一条草稿的耗时。三个全新的 Chromium 进程分别访问独立 Native Host 提供的构建后客户端资源。每个 Host 都通过构建后的 CLI 启动，使用精简的测试配置、临时主目录与工作区，以及本地回放适配器。

## 运行

`pnpm run test:bench` 先构建工作区库、worker 和 Web 资源，再串行执行基准清单。已有构建产物并安装 Chromium 后，运行 `pnpm exec vitest run --config vitest.bench.config.ts rsh/Tests/benchmarks/long-session-browser`。

设定 `RSH_LONG_CHAT_STRESS=1` 后运行 `pnpm exec vitest run --config vitest.bench.config.ts rsh/Tests/benchmarks/long-session-browser/long-session-switch.bench.ts`，可测量 1,800 轮会话的首次打开和三次切回。同一次测试还会试开另一条包含 8,640 轮、日志大小为 1.14 GB 的 JSONL 会话，并报告首个可见结果或失败。测试结束时，脚手架会删除临时日志。

## 测量

基准输出三次原始样本与中位数。打开会话时等待最新历史轮次出现且输入框就绪。滚动由 Chromium 滚轮事件驱动，等待最早轮次进入视口。切换 Trajectory 时等待虚拟列表出现记录行。这三个测量均额外等待两个动画帧，给浏览器一次渲染机会。

在聚焦的输入框中按 Enter 提交。流式测量记录首个回复标记可见、草稿输入耗时、最终回复完成，以及 Chromium 主线程任务耗时。第一个标记出现后立即输入草稿，首个真实输入事件必须发生在回复结束前。回复结束后的按键必须无法通过相同的重叠检查。强制 GC 后采样堆内存。堆内存、DOM 数量和时间数据共同组成 Native Chromium 基线。Native 会话打开时加载全部历史，耗时预算需要在托管 CI 上重新校准。

合成 fixture 包含混合语言提示词、正文、推理、20 个围栏代码块与 40 个工具结果。历史 Assistant 消息使用生产 accumulator 构建紧凑流。实时回复以 16 ms 间隔回放 120 个文本增量，经过输入框、Native 智能体循环、传输和持久化。所有数据均来自测试 fixture 与本地回放。

[性能决策记录](../../../../.agents/notes/implemented/testing/2026-09-06-frontend-performance-budgets.zh.md) 记录预算方法和原 Cordis 工作负载。
