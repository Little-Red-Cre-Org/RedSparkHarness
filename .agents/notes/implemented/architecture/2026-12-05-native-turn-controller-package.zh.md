# Agent Note: 进程内回合控制器在读取时必需，并按平台打包

Status: implemented

[English](2026-12-05-native-turn-controller-package.md) | 中文

## Problem

新 Session 可以选择进程内 Rust 回合控制器，但旧读取器会在该事件被标成可忽略时跳过它，然后用 TypeScript 循环恢复同一份日志。控制器还必须放进现有 headless 包，覆盖每个 Desktop 和 CLI 目标。单一 Ubuntu 打包作业不能把一个在宿主上链接的 `.node` 当成通用二进制发布，而打包机上链接的 Linux x64 插件可能要求高于已发布 manylinux 底线的 glibc。

## Decision

`native-turn/executor` 在读取时必需。当前平台载荷能够加载时，Headless 把它和首个 `turn/start` 写在同一批。本 Session 已经有轮次且没有执行器事实时，继续使用 TypeScript 循环。新 Session 或已记录的 Rust 事实缺少当前平台载荷时，会在接纳提示词之前拒绝。被拒绝的新 Session 不记录该事实。`SESSION_FORMAT_VERSION` 仍是 3。

插件路径是已解析的 `@redspark/rsh-native-headless` 包旁边的 `native/<platform>-<arch>/turn-control.node`，平台为 `linux-x64`、`linux-arm64`、`darwin-arm64`、`darwin-x64` 和 `win32-x64`。解析只检查当前平台。只使用包含正在运行模块的包清单。附近或全局可解析的副本会被忽略。源码工作区在本包内的 `rust-turn-control` crate 清单存在时，可以使用该 crate 的宿主 `target/release/turn-control.node`。Apache-2.0 `LICENSE` 和上游 `NOTICE` 与这些载荷一起打包。

根目录 `pnpm run build` 为当前宿主执行 `cargo build --locked --release`，除非 `RSH_TURN_CONTROL_NODE` 指向已有插件。显式的 `RSH_TURN_CONTROL_PLATFORM` 或 `RSH_TURN_CONTROL_ARCH` 会传入对应的 Cargo `--target`，即使该组合与当前 Node 进程相同。普通宿主构建省略 `--target`。暂存文件只在完成 rename 之后才以最终名称出现。宿主测试安装在 rename 无法替换已加载文件时保留已核对的载荷，发布构建则报告锁定且不删除先前的文件。手动 npm 发布工作流构建这五个载荷，Linux 作业使用 glibc 2.28 的可移植链接。本工作区验证了 Linux x64 载荷。macOS、Windows 和 Linux arm64 发布 runner 已接入，这里没有执行。

`--patch` 向没有物理行的旧 headless profile 插入整行 `agent-presets` 时，不会写回该行。该覆盖中的退役默认值仍按 `standard` 运行。自定义覆盖默认值优先于已保存的退役 id。

## Alternatives considered

**可选的 Linux-x64 包。** 它不能满足其他 Desktop 和 CLI 目标，缺少该可选依赖时，这些宿主上的 Rust Session 会失败。

**把执行器事实标成可忽略。** 旧读取器会跳过该事实，并用 TypeScript 结算恢复由 Rust 持有的轮次。

**向上查找任意 `turn-control.node`。** 已安装的包可能加载到工作区或错误架构的插件，而不是自己的载荷。

**把只存在于 patch 的预设行写入 `rsh.profile.json`。** 持久文件里没有该安装项，启动会在覆盖运行前失败。

## Consequences

已发布的 headless tarball 为每个受支持目标携带一个插件，并带上上游许可证文件。尚未构建的平台文件不存在，该宿主上的新 Session 在载荷出现前会于接纳提示词之前拒绝。没有该事实的历史日志保持原来的循环。Linux 发布字节是 glibc 2.28 产物。本地运行和其他平台的发布运行不能互相充当二进制证据。
