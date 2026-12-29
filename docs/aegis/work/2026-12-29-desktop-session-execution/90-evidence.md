# 桌面交付与长会话改进执行 - 证据

- 阶段0：`evidence/stage0-preflight.md` 记录 Linux x64 环境、缺失的桌面目标/产物/签名/模型额度。
- P0：`rsh/Programs/Desktop/scripts/session-tree-integrity.mjs` 与 4 个测试验证前代哈希和指定后继；真实安装升级仍外部阻塞。
- P1 性能：`evidence/perf/session-open-p95-summary.json`、`baseline-summary.md`、`cpuprofile-measured-top.txt`、`benchmark-variance.md`；first-open agent-resume p95 443.4ms，测量区间 profile 471.8ms；全量 benchmark 的 request-history 方差已记录。
- P1 反馈：doctor 19 测试、scope 推荐 4 测试、combined focused 35 测试、Host typecheck、constraints、test:docs 17/17、doc-sync 31/31。
- P2：`evidence/rsi-p3-mock-e2e.log` 与 `rsi-pilot-design.md`；mock 生命周期 2/2 通过，真实模型试点外部阻塞。
- Step5：high 三次与 low 一次启动均因账号配额 HTTP 402 失败；见 `evidence/step5-self-review.md`。
- CodeGraph：`evidence/codegraph-status.md` 记录本轮同步后的最新索引状态。
- 第三轮稳定阻塞：`evidence/final-blocker-state.md` 记录连续三轮未变化的 P0/P2/Step5 条件。
- Windows 远端 CI：`evidence/windows-ci-remote.md`、`windows-install-result.json`、`windows-session-verify.json`；run 52509949768 全通过，macOS 已从 CI/CD 删除。
