# 阶段0 预检证据

- 日期：2026-12-29（Asia/Singapore）
- 基线：branch `exec-desktop-session-plan`，HEAD `a7f68f413d317afe5cea3b7105980d167f397dbb`。
- 本机：Linux x64（cachyos），Node v24.22.3，pnpm 11.28.5，Python 3.14.10，Rust/Cargo 与 CodeGraph 可用。
- 桌面目标：`package-target.ts` 明确要求 Windows x64 / macOS 构建机；本机均不可用。
- 产物：`rsh/Programs/Desktop/.desktop-build` 不存在，无相邻版本安装包或更新元数据。
- 签名/更新：App ID、测试/生产更新源、COS、macOS 签名/公证、Windows EV/SignTool 环境均未设置。
- 模型：`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL` 未设置，根 `.env` 不存在。
- 许可：根许可为 RedSpark Restricted Evaluation + NO CLAUDE；Desktop/DesktopHost 包元数据为 MIT，需发布方/法务确认。

## 结论

P0 真实安装/升级/故障注入与 P2 真实模型试点当前受外部条件阻塞。可继续执行：P0 验收自动化与恢复文档、P1 本地基准和优化、P1 开发反馈工具链、P2 试点配置与预算保护、Step5 审核。
