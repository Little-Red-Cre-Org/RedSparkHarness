# Windows 远端 CI 验收

- PR：https://github.com/Little-Red-Cre-Org/RedSparkHarness/pull/424
- Active CI run：https://github.com/Little-Red-Cre-Org/RedSparkHarness/actions/runs/52509949768
- Head SHA：`ed3d9e80bd`（完整 SHA 以远端 run 为准）
- 触发：`redspark-ci.yml` 的 `workflow_dispatch`，以 reusable workflow 调用 `desktop-windows-smoke.yml`。
- 范围：previous/candidate 无签名 Windows 安装包构建、旧版安装、候选版覆盖安装、packaged dsh --version、native-headless --dump-config、Session fixture SHA-256 保持。
- 不覆盖：签名自动更新元数据、EV/公证、GUI 工具审批、文件交付、完整 Session 恢复。

最终状态：通过。四个 SPH/SPH packed 作业、previous/candidate 打包和 qualify 全部成功。

- previous/candidate 均为 `1.0.0`，因为仓库当前没有 release tag；本轮验证的是相邻提交构建的覆盖安装路径，不是两个已发布版本。
- 安装目录：`C:\RSHDesktopSmoke`。
- Session fixture SHA-256 前后一致：`CA7D56F0B69C7626556DBFC51E3E28FF342B5A7DF2D28323A859A5CF0FC8A38C`。
- `session-verify.json`：`ok=true`，changed/missing/added 均为空。
- packaged `dsh --version` 与 `native-headless --dump-config` 成功。

原始结果保存在 `windows-install-result.json` 与 `windows-session-verify.json`。该 lane 仍不覆盖签名自动更新元数据、GUI 工具审批、文件交付或完整 Session 恢复。
