# Agent Note: 仅 Windows CI 与远端 Desktop 安装器 smoke

Status: implemented

[English](2026-12-29-windows-only-ci-and-desktop-smoke.md) | 中文

## Problem

P0 Desktop 验收无法在 Linux 开发机上执行，而仓库仍在 CI 中运行 macOS 作业。发布方要求改用远端 Windows CI/CD，并从 CI/CD 删除 macOS。

## Decision

GitHub Actions 不再包含 macOS runner、macOS matrix、macOS Python wheel、macOS sandbox leg 或 macOS 发布目标。Python runtime CI 在 PR 覆盖 Linux/Windows x64，在 master 覆盖 Linux ARM64；发布保留 Linux x64、Linux ARM64 和 Windows x64。

[desktop-windows-smoke.yml](../../../../.github/workflows/desktop-windows-smoke.yml) 是手动且由 PR 触发的 Windows lane。它为调用者提供的 previous ref 与 candidate ref 构建无签名安装包，先安装旧版，再安装候选版覆盖升级，验证打包后的 dsh runtime 与 native-headless profile，并用现有 SHA-256 树校验器检查 Session fixture。[redspark-ci.yml](../../../../.github/workflows/redspark-ci.yml) 的 `workflow_dispatch` 会以 reusable workflow 调用它。验收失败时也会上传证据。

该 workflow 明确为无签名，并使用 `com.redspark.harness.smoke` 作为安装器标识。它不验收签名自动更新元数据、EV 签名、公证或 macOS 产物；这些仍属于独立发布环境检查。

## Alternatives considered

**在 Linux 主机执行 P0：**拒绝，因为受支持的 Desktop 安装器需要 Windows 或 macOS 构建主机。

**用 Wine 作为 Windows 验收环境：**拒绝，因为安装器替换、签名更新元数据和原生 Host 行为需要真实 Windows runner。

**默认构建签名产物：**拒绝，因为仓库当前没有签名 secret；手动签名 lane 明确失败比静默降级为无签名更安全。

**删除 macOS 产品代码：**拒绝，因为请求只移除 CI/CD 中的 macOS，不删除源码树或本地打包脚本。

## Consequences

远端 Windows 安装器 smoke 无需本地 Windows 机器即可运行，CI 也不再为 macOS 消耗 runner。该 smoke 证明打包 runtime 启动、profile 解析、相邻版本替换和 Session 文件保留；不证明 GUI 工具审批、文件交付、签名自动更新或完整 Session 恢复。

## Testing

变更后的 GitHub 与 GitLab CI YAML 通过 PyYAML 解析，全仓 CI grep 未发现 macOS/darwin/seatbelt 引用。CI workflow 契约测试 57 项通过。`check:ci:static` 48 项中 47 项通过；剩余 Issue-management policy 因本地 GitHub Project 上下文不可用而独立失败。本机没有 `pwsh`，未做 PowerShell 本地语法解析；Windows runner 会在执行前解析。

远端 run [52509949768](https://github.com/Little-Red-Cre-Org/RedSparkHarness/actions/runs/52509949768) 的四个 SPH/SPH packed 作业、两个安装包构建和安装升级验收全部通过。由于仓库没有 release tag，previous 与 candidate 安装包都是 1.0.0；该 run 证明相邻提交替换，不证明两个已发布版本。Session fixture 哈希保持不变，打包后的 native-headless profile 解析成功。
