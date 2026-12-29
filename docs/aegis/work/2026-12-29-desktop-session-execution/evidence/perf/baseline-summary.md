# 长会话基线摘要

- 机器：AMD Ryzen 9 7940HX，32 logical CPUs，30 GiB RAM，Linux x64。
- 运行时：Node v24.22.3，pnpm 11.28.5，Playwright Chromium 149 / headless shell 149。
- Session-open：200 turns、127,400 logical events、released-v0 合成输入；每个端点 10 轮 × 5 fresh processes = 50 样本。
- p95：nearest-rank，`ceil(0.95 * n)`。

## Session-open p95

| 路径 | total p95 | CPU user p95 | peak RSS p95 | retained heap p95 |
|---|---:|---:|---:|---:|
| first-open phases | 200.0 ms | 269.3 ms | 121.1 MB | 5.1 MB |
| first-open first-history | 183.9 ms | 249.2 ms | 121.7 MB | 4.5 MB |
| first-open agent-resume | 443.4 ms | 567.5 ms | 177.3 MB | 5.3 MB |
| post-upgrade-reopen phases | 90.7 ms | 108.6 ms | 108.1 MB | 4.6 MB |
| post-upgrade-reopen first-history | 67.8 ms | 74.8 ms | 105.1 MB | 4.3 MB |
| post-upgrade-reopen agent-resume | 95.6 ms | 104.4 ms | 108.0 MB | 4.4 MB |

首次打开的主要增量在 migration/open 与 Agent resume；reopen 的绝对成本已较低。现有 median 硬门禁全部通过。

## Browser 诊断

| 指标 | 3 样本 median |
|---|---:|
| open | 541.4 ms |
| scroll | 161.9 ms |
| trajectory | 283.2 ms |
| first visible reply | 308.2 ms |
| trusted input during stream | 124.4 ms |
| stream wall | 2884.0 ms |
| Chromium TaskDuration | 1329.6 ms |
| JS heap after GC | 28.6 MB |

脚本化回复包含 120 个 delta、16ms pacing，固定模型节奏约 1920ms。`streamWall - pacing` 约 964ms，说明除模型等待外仍有约 1s 的 Harness/浏览器/loopback 成本；TaskDuration 1330ms 是 Main-thread 活动量，不等同于 wall latency。

## 结论与下一步

- 首个优化候选：first-open Agent resume 的迁移/发布/验证路径，目标 p95 相对 443.4ms 降低 20%（约 354.7ms）。
- 测量区间 CPU profile 已补充；open p95 174.4ms 只是可归属的一部分，不把单个 phase 认定为唯一根因。
- Browser 3 样本只能作为诊断，不能宣称稳定 p95；需要固定 runner 多轮采样后才能设浏览器硬门禁。
- 任何优化必须同时保持 retained heap、128MB constrained-heap completion、Session 恢复和 snapshot 回放不回归。

## CPU profile 方向

对同一 first-open Agent-resume worker 做整进程 `node --cpu-prof`，耗时 450.4ms。最大 self-time 项为 idle 211.9ms、ESM 模块编译约 129.5ms、GC 45.5ms、JSON 解析 20.5ms、帧解码 15.8ms 和 JSON 序列化 15.1ms。模块编译发生在 benchmark 测量区间之前，因此该 profile 只提供方向，不能作为测量阶段归因。没有限定到 maintenance 调用的 profiler 证据，不做生产改动。

## 测量区间 CPU profile

使用 Inspector `Profiler.start/stop` 仅包裹 `host.measure()`，first-open Agent-resume 耗时 471.8ms。主要 self-time 为 idle 224.8ms、GC 40.1ms、JSON parse 26.0ms、成功发布写入 16.7ms、JSON stringify 16.7ms、事件 freeze 9.9ms。成本分布在 I/O、JSON 编解码和 GC；现有证据不支持低风险修改迁移或验证核心，因此本轮保留生产代码不变，并将 p95 354.7ms 作为后续专项优化目标。

## 全量 benchmark 方差

完整 `test:bench` 两次均在 browser 之后运行到 `agent-continuation/request-history` 时失败，median 分别为 331.4ms 和 319.7ms；单独 request-history 为 292.2ms，单独完整 agent-continuation 文件为 283.6ms 并通过 10/10。Session-open 17/17 与 browser 在全量运行中通过。证据支持本地机器在长 browser 负载后的频率/温度波动，不支持代码回归；保留 297ms 预算，详见 `benchmark-variance.md`。
