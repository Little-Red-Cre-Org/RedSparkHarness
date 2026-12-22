# redspark-harness-runtime-bin

[English](README.md) | 中文

RedSpark Harness Python SDK 的平台运行时 wheel 包。它把普通 `dsh` CLI（命令行界面）及其封闭的 Node 依赖树打包成原生可执行程序，因此使用 SDK 不需要系统 Node.js。本包只发布 wheel 包。

## 安装命令与产物

wheel 包会安装 `dsh` 控制台命令和 `redspark_harness_runtime` Python 模块。`dsh` 将参数转发给内置可执行程序，并要求非空 `RSH_HOME`；它不会回退到 `~/.dsh`。 wheel 在 Python 模块旁附带 `redspark-harness-runtime.json`。发布校验会检查其中的包名与版本是否和 wheel 元数据一致。

生产可执行程序位于模块的 `runtime/` 目录，命名为 `redspark-harness-sdk-runtime-<platform>-<arch>`；Windows 使用 `.exe` 后缀。Linux 与 macOS wheel 包含目标平台原生的 `-rg` 伴随程序，Windows 包含 `-rg.exe`，macOS 还包含 `node-pty` 使用的 `-spawn-helper`。已发布目标是 Linux x64、Linux arm64、macOS arm64、macOS x64 与 Windows x64。wheel 包标签必须与载荷严格匹配；不发布 Windows arm64 wheel 包。

仓库构建还会物化仅限开发的 `runtime/node/` 载体。它在系统 Node 22.19 或更高版本上运行 `node runtime/node/node_modules/@redspark/rsh/lib/bin.js`。系统不会自动选择它，而且 wheel 包与 sdist 均不包含它。

两种载体均通过 `dsh --profile sdk` 运行随发行的 Native SDK profile。私有清单 `dsh-python-runtime-closure` 声明该 profile 在各个 wheel 发布目标上安装的所有裸包。

闭包提供暂存运行时使用的工作区依赖与 peer 提供方。校验器与打包裁剪使用同一套依赖规则，检查 wheel 是否需要每条直接声明。

wheel 包包含 Native 运行时。打包会检查整个暂存依赖树，包括嵌套副本，并拒绝其中的 Cordis 或 Typert 包。

## Python 模块 API

- `bundled_package_dir() -> Path` 返回已安装模块数据根目录，并校验发布元数据。
- `bundled_runtime_path() -> Path` 返回当前平台可执行程序，并校验必需伴随文件。
- `resolve_bundled_launch_args(mode=None) -> tuple[str, ...]` 默认返回可执行程序 argv。显式 `mode="node"` 或 `RSH_RUNTIME_MODE=node` 会选择仅限仓库使用的 Node 载体。
- `main()` 实现已安装的 `dsh` 控制台命令，并拒绝缺失或空白的 `RSH_HOME`。在 Windows 上，它让打包进程继承标准流，等待其结束并转发退出状态；在 POSIX 上，它替换 Python 进程。

不支持的平台以及缺失的可执行程序或伴随文件会抛出 `FileNotFoundError`，并指出构建与安装路径。未知运行时模式会抛出 `ValueError`。

## 打包后的 profile 解析

`dsh` 在显式指定的主目录下初始化随附 profile，并从可执行程序的虚拟文件系统加载其 Native 插件入口。操作系统符号链接无法进入该文件系统，因此打包运行会在 `$RSH_HOME/profiles/node_modules` 下维护小型真实 ESM 代理包。每个代理复现运行时的显式导出项、记录原包身份，并重新导出虚拟模块 URL。因此，内置配置项与外部插件 peer 会共享同一个模块实例。原生共享库与 Windows ConPTY addon 会同其他原生 addon 一起打包；ripgrep 与 macOS PTY helper 仍是可执行伴随程序。

外部 profile 管理用 `pnpm` 把包安装进 profile 目录，并编辑该 profile 的 `rsh.profile.json`。只有该管理路径要求 `PATH` 中存在 `pnpm`；普通 SDK／profile 运行不需要它。

## 构建与分发

打包前必须安装工作区依赖，且不得在同一检出目录中并行执行其他包管理操作。旧式生产部署会写入 pnpm 工作区清单；构建器在部署成功或失败后恢复已安装清单，再通过 Node 直接调用已安装的 pkg 入口。清单缺失时不会执行部署。

生产部署允许工作区中不属于运行时闭包的补丁保持未使用；闭包内包的补丁仍必须成功应用。此例外仅用于部署命令，仓库安装仍拒绝未使用的补丁。

在仓库根目录运行 `pnpm exec tsx rsh/Scripts/build/build-exe-for-python-sdk.ts`，会校验闭包、构建包、部署无符号链接的文件树、打包所选目标，并把可执行程序及伴随文件同步到本模块。`rsh/Scripts/build/build-python-release.py` 按仓库根版本暂存发布形态的 wheel 包，并将 `redspark-harness-sdk` 固定到完全相同的运行时版本。

运行时 wheel 随附[许可索引](LICENSE)、Python 启动器的 MIT 条款，以及内含组件的许可和声明。wheel 元数据列出了 `.dist-info/licenses/` 下的这些文件。

已安装 wheel 包冒烟测试会在检出目录外创建干净的虚拟环境，验证分发物与可执行程序的来源，然后覆盖默认及自定义 SDK profile、外部插件、MCP、原生工具、canonical Native SDK Session 的外部操作、Inbox 移动、暂存文件、Skills 加载与冷恢复、直接 JSON-RPC、检入快照，以及可信运行中的真实提供方。另见 [Python 贡献者工作流](../development.zh.md) 与 [installed-wheel 测试决策](../../../../../.agents/notes/implemented/testing/2026-08-23-installed-python-wheel-black-box-ci.zh.md)。
