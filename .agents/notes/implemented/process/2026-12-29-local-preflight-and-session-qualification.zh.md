# Agent Note: 本地预检与已安装 Session 验收

Status: implemented

[English](2026-12-29-local-preflight-and-session-qualification.md) | 中文

## Problem

贡献者可能因包管理器 PATH 差异浪费时间；桌面更新试次需要可重复的方式证明 Session 前代在升级或迁移后仍然完整。本地快检与真实安装产物验收回答不同问题，混为一谈会产生虚假信心。

## Decision

根脚本通过 `pnpm run` 调用嵌套仓库脚本。`pnpm run doctor` 读取根清单，在 PATH 上定位每个可执行文件，探测该精确路径，并报告 Node、pnpm、Rust 和平台工具不匹配。Windows 命令 shim 通过带引号路径的 `cmd.exe` 调用；macOS 检查 `xcrun` 与 `codesign`，而不是独立的 `notarytool`。

`pnpm run check:scope` 读取现有 change-scope 报告，为文档、源码、脚本、Desktop、benchmark 和 workflow 推荐聚焦的本地命令。输出明确说明必需 CI 仍然适用。贡献者指南拥有产品、包、CLI、profile 和环境变量命名约定。

Desktop 的 `verify:session-tree` 命令计算 Session 根目录下每个文件的哈希，拒绝已变更或缺失的前代文件，并且只允许调用者指定的当前后继文件与前代共存。它不声称应用可回退、支持降级，或旧 runtime 能读取新代际。[Session 格式权威说明](../../../../rsh/Docs/session-format-status.zh.md)与[已发布迁移决策](../architecture/2026-08-31-released-session-format-migrations.zh.md)仍拥有这些边界。

验收证据区分可执行的本地检查与外部发布条件。Linux Chromium 和合成 Session benchmark 不能证明 Windows 或 macOS 安装器行为；mock RSI 采纳也不能证明真实模型策略收益。

## Alternatives considered

**保留 `npm run` 与 `pnpm run` 混合生命周期入口：**拒绝，因为 npm_execpath 与 PATH 解析不同，会复现 doctor 要暴露的工具链失败。

**探测运行 doctor 的 Node 进程而不是 PATH 上的 Node 可执行文件：**拒绝，因为构建使用 PATH 选中的可执行文件，两者版本可能不同。

**重新引入完整 Desktop staging 或自动 profile 回退：**拒绝，因为安装更新与插件变更遵循现有 in-place 恢复决策。校验器只提供数据完整性证据，不改变该生命周期。

**把已发布的 Session 后继文件当作降级兼容证明：**拒绝，因为已发布代际是不可变证据，前代存在并不意味着支持 fallback。

**在文档中硬编码本地检查清单：**拒绝，因为路径到检查的映射随仓库 owner 变化。包装器读取 change-scope，文档只保留入口。

## Consequences

贡献者能更早获得可操作的工具链失败，并得到聚焦的本地检查起点。Desktop 试次可以证明前代字节和指定后继文件，同时不夸大回退或降级行为。

真实 Windows/macOS 安装、签名更新通道验收、外部团队许可和真实模型 RSI 试次仍是外部前置条件。当前证据记录这些阻塞，不用 mock 或跨平台结果替代。

## Testing

聚焦覆盖包括 19 个 doctor 用例、4 个 scope 推荐用例和 4 个 Session 完整性用例。Host typecheck、17 项快速文档门禁、31 项完整文档门禁，以及 2 个 mock RSI P3 采纳生命周期测试均通过。Session-open 基线每个端点包含 50 个 fresh-process 样本；browser 基线仍是 3 样本诊断。
