# Agent Note：Rust 轮次控制器

Status: implemented

[English](2026-12-05-rust-turn-controller.md) | 中文

## Problem

TypeScript 轮次循环和另一套控制器可能结算不同的工具集合、在压缩没有进展时继续重试，或在已派发的工具尚未回报时结束轮次。Session 还必须写明恢复时使用哪一个控制器。

## Decision

新 Session 在第一个 `turn/start` 时记录读取时必需的 `native-turn/executor`。第 1 代选择进程内 Rust 控制器，其决策来自 OpenAI Codex `rust-v0.130.0` 提交 `58573da43ab697e8b79f152c53df4b42230395a8`（Apache-2.0）。Host 负责模型流、工具和审批，并且仍是唯一的 Session 写入者。结算必须匹配确切派发。取消先排空该派发，再结束轮次。跳过或没有进展的压缩不能再获得一次上下文窗口重试。`maxSteps` 不会为一次无法开始的采样去做压缩。提供方重试留在模型执行内部。控制器的额外重试次数保持为 0。插件无法加载时，在接纳提示词之前拒绝，因此不会写入输入或 `turn/start`。已经跑过轮次且没有该事实的 Session 继续使用 TypeScript 循环。

控制器在采样消息被接受之前不启动工具。并行派发使用 Host 捕获的注册和审批能力，不使用工具名。

## Alternatives considered

**把决策循环留在 TypeScript。** 共享的准入、采样和结算操作仍要再写一套顺序规则。

**在模型流期间启动工具。** 这与 Codex 一致，但失败或重试的采样被接受之前就可能产生写入。这个控制器等待已接受的采样。

## Consequences

冷恢复把 `native-turn/executor` 识别为当前 v3 事件。Linux x64 插件在仓库内构建。它不进入通用 npm tarball。当 Profile 没有可见的 `skills` 提供方时，创造范围的技能注入不会追加 `@redspark/rsh-skill-filesystem`。
