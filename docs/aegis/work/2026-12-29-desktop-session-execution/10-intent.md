# 桌面交付与长会话改进执行 - Intent

## TaskIntentDraft

- Requested outcome: 完成阶段0–3并提交Step5审核
- Goal: 完成阶段0–3并提交Step5审核
- Success evidence: 阶段0预检；P0真实目标证据或明确外部阻塞；P1性能raw/p95/归因/回归；P1工具链与文档验证；P2 trial/成本/回滚；Step5审核。
- Stop condition: 成功证据满足，或出现需要暂停的外部阻塞/风险。
- Non-goals: 不把应用回退等同于 Session 格式降级；不绕过签名、公证、EV、许可或模型预算；不把 mock E2E 当作真实桌面或真实模型结论。
- Scope: P0桌面验证、P1基准与反馈、P2 RSI试点。
- Change kinds: feature
- Risk hints: 缺少真实目标机或签名/更新产物；许可未确认；真实模型额度与费用上限；p95 采样噪声。

## BaselineReadSetHint

- Desktop README、package-target、update-coordinator、Session format status、session-open/browser benchmarks、root package.json、CI workflow、P3 RSI Agent Note、根许可与 Desktop 包元数据。

## BaselineUsageDraft

- Required baseline refs:
- Desktop/Session/benchmark/CI/RSI/license authorities
- Delivered context refs:
- none
- Acknowledged before plan:
- tree-4053923741cae85a static research
- Cited in plan:
- approved plan reply
- Missing refs:
- real installers/update channel/signing/pilot license/model quota
- Advisory decision: continue

## ImpactStatementDraft

- Compatibility boundary: 保留已发布 Session 代际；不承诺旧 runtime 读取新代际；桌面更新与插件恢复遵循现有 in-place 决策。
- Affected layers: Desktop、Session persistence/migration、benchmarks、root scripts/CI/docs、RSI P3。
- Owners: 各 package owner；协调者负责集成、Git 和最终证据。
- Invariants: 原始 Session 字节完整；签名/许可不被绕过；benchmark 使用合成样本；RSI 训练/验证隔离且人工采纳。
- Non-goals: 不引入未批准的降级承诺、生产自动晋级或外部资源。

These records are Method Pack drafts / hints, not authoritative runtime decisions.
