---
description: "安装 RSI 引擎和 Harness²，运行本地检查，并查阅设计与基准测试指南。"
kind: "guide"
---

# RSI Harness

[English](README.md) | 中文

## 摘要

RSI 用于管理 agent harness（智能体框架）的代际并提供 ACP（Agent Client Protocol）会话服务。Harness² 提供改进方法和无需模型凭据的演示。[RSI 引擎](../src/rsi/)、[Harness² 库](../src/harness2/)和 [RSI 测试](../tests/)均位于这个 Python 项目中。

## 目录

- [安装和验证](#rsi-install)
- [指南与参考](#rsi-reference)

<a id="rsi-install"></a>

## 安装和验证

从 RedSpark Harness 仓库根目录使用 [uv](https://docs.astral.sh/uv/) 和 Python 3.12，将两个包安装到专用环境中。[打包配置](../pyproject.toml)也支持 Python 3.13。

```bash
uv venv --python 3.12 .venv-rsi
source .venv-rsi/bin/activate
uv pip install -e './rsi[desktop]' pytest
rsi --help
harness2-demo --output .probe/rsi-demo --k 1
python -m pytest -c rsi/pyproject.toml rsi/tests/test_acp_stdio.py rsi/tests/test_layers.py rsi/tests/test_sessions.py -q
```

`desktop` 可选依赖为桌面客户端及其测试提供 Qt。基础安装提供 RSI CLI（命令行界面）和通过标准输入输出传输的 ACP；通过 WebSocket 使用 ACP 时，安装 `acp` 可选依赖。使用 OpenHands 运行任务需要其 SDK 及已配置的模型。基准测试依赖和工作目录规则见[设置指南](SETUP.md)。

演示会报告通过的任务，并将结果写入指定目录。上述测试检查 ACP 子进程、导入分层和会话存储。仓库默认的 pytest 调用选中的是 Python SDK 测试套件。

<a id="rsi-reference"></a>

## 指南与参考

| 文档 | 主题 |
|---|---|
| [设置指南](SETUP.md) | 基准测试环境、模型凭据和可选的 Codex 执行器 |
| [基准测试](BENCHMARKS.md) | 基准测试输入和运行选项 |
| [实验](EXPERIMENTS.md) | 改进、评分和可复现性 |
| [RSI 架构](RSI-ARCHITECTURE.md) | 引擎分层和数据流 |
| [Harness² 架构](ARCHITECTURE.md) | 改进方法和适配器设计 |
| [RSI 设计](RSI-DESIGN.md) | 设计取舍 |
| [提供方接口](RSI-PROVIDERS-API.md) | 提供方配置 |
| [ACP 桥接](RSI-ACP-BRIDGE.md) | Goose 连接和协议检查 |
| [ACP 事件矩阵](RSI-ACP-EVENT-MATRIX.md) | 事件映射 |
| [Windows 实测](RSI-WINDOWS.md) | 平台实验 |
| [实施路线](RSI-ROADMAP.md) | 项目计划和交付记录 |
| [OpenBitFun 评审](RSI-OPENBITFUN-VERDICT.md) | 一个备选客户端的评估 |
| [旧 agent 清理提案](RSI-LEGACY-AGENT-CLEANUP.md) | 执行器变更提案 |
| [许可声明](NOTICE) | 版权归属 |
