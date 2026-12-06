# Agent Note: 中止前记录已完成的工具结果，并在替换 Provider 时停止在途压力摘要

Status: implemented

[English](2026-12-05-turn-cancel-drain-and-pressure-shutdown.md) | 中文

## Problem

并行调度被取消时，Host 只向 Rust 控制器回报结算，没有写下已经完成的工具结果。崩溃修复随后把这些调用记为 `TOOL_OUTCOME_UNKNOWN`，后续模型请求看不到已完成的读取。另一处是压力摘要仍在进行时替换压缩 Provider，`stepPressure` 尚未中止替换就返回，旧摘要仍可能写入当前 Session。

## Decision

排空按调度调用的顺序进行。已经得到结果的工具体在控制器接受中止前通过 `recordResult` 追加。仍不能确定的调用留给既有 owner repair，尚未开始的调用不会派发。`NativeBasicCompaction` 跟踪每一次直接 `stepPressure`，并在与 hook 和溢出恢复相同的 disposer 里中止它。摘要器在该 signal 中止时停止等待模型流，因此在途摘要不会提交。Session owner 保持不变。

`dsh --profile headless --preset <id>` 只为一次新 Session 选择常驻预设，不写入已保存的默认值。`--resume` 拒绝 `--preset`。

## Verification

混合并行取消使用审查脚本：启动读取 `a` 和 `b`，让 `b` 先完成，再在独占写 `c` 之前发送 SIGINT。修复后 `b` 保留完成文本，`c` 没有 `tool/call`。压力探针在摘要流阻塞时把 `auto: true` 换成 `auto: false`。替换会中止该流，同一个 owner 仍在，下一次模型请求不包含旧摘要。

## Alternatives considered

### 为什么不把每个已开始的调用都写成未知结果？

已经完成的工具体是已知的。把它换成 `TOOL_OUTCOME_UNKNOWN` 会藏起已完成的读取，并让模型重复它。

### 为什么不让旧摘要在替换后继续完成？

替换选择了 `auto: false`。提交前一个 Provider 的摘要会应用 Host 已经卸下的策略。

### 为什么 `--preset` 不修改已保存的默认值？

该 flag 只是一次新 Session 的显式选择。之后没有传入它的 Session 仍使用已保存的默认值。

## Consequences

- 取消的并行批次按调用顺序保留已完成的工具结果，只修复未知调用。
- Provider 替换会等到直接压力摘要停止，该摘要不会落盘。
- Headless 可以验证候选预设 id，而不重启另一个 Host，也不改写已保存的默认值。
