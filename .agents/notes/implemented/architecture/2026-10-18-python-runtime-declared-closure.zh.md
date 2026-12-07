# Agent Note: Python 运行时只分发其声明闭包

Status: implemented

[English](2026-10-18-python-runtime-declared-closure.md) | 中文

## 问题

单文件 Python SDK 运行时用 `pnpm deploy --legacy --prod` 部署 [`dsh-python-runtime-closure`](../../../../rsh/Programs/SDK/python/sdk-runtime/package.json)。该命令会把 CLI 包的 `optionalDependencies` 提升上来，因此无论部署根目录声明了什么，暂存树都会带上整套旧 Cordis 装配与兼容组合包。只撤销这些声明并不改变产物：包仍然到来、仍然占据目录树、仍然进入可执行文件。一个不能决定产物的声明清单，无法成为「exe 安装哪些插件」的唯一真源。

## 决策

[暂存裁剪](../../../../rsh/Scripts/build/python-runtime-closure-prune.ts)跟随直接依赖、必需 peer，以及 CLI 之外各包的可选安装项。CLI 扩展由 Native profile 点名，或经由保留包的依赖纳入。校验器检查各个 wheel 目标上 SDK profile 所需的包，并要求每条直接声明对应 profile 安装项、指向该包的依赖或 CLI 入口。

裁剪会移除不可达的包，把嵌套副本与暂存根目录内的包比较，并保留依赖解析不同的副本。工作区链接提供目标包的清单，物化时复制包文件并排除其工作区 `node_modules`。

[可执行程序构建器](../../../../rsh/Scripts/build/build-exe-for-python-sdk.ts)检查整个物化后的依赖树，并拒绝 Cordis 和 Typert 包。[Desktop 发布依赖筛选](../../../../rsh/Programs/Desktop/scripts/prepare-package-set.ts)执行同一限制，同时保留 Claude Code 与 Codex Hooks 等 Native 可选扩展。

## 备选方案

**撤销声明并让 deploy 跟随。** 不予采纳。`--legacy` 部署会提升 CLI 包的可选依赖：目录树仍保留旧装配，于是 wheel 与可执行文件仍会携带它，而测量结果描述的是 manifest 而不是产物。

**按名单删除已知旧包。** 不予采纳。名单编码的是今天的排除项，而不是让运行时继续工作的闭包；下一个加入 preset 的包会从产物中悄悄消失。

## 影响

Python 随包载体运行 Native SDK profile，包括 MCP。请求已退役的 `sdk-minimal` profile 会收到迁移提示。已安装 wheel 烟测使用打包后的程序覆盖这些路径。
