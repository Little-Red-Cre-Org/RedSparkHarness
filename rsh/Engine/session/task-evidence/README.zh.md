---
description: "面向 Native Headless 与 SDK 会话的可选任务后最小脱敏 TaskEvidence.v1 导出器、白名单校验器、撤销列表与追加式审计日志。"
kind: "package-reference"
---

# @redspark/rsh-task-evidence

[English](README.md) | 中文

## 概述

`@redspark/rsh-task-evidence` 提供默认关闭（`enabled: false`）的 `taskEvidence` Native Host 服务，仅在 Headless 或 SDK 任务结束后且存在 `$RSH_HOME` 有效授权时导出最小脱敏 `TaskEvidence.v1` 证据。它独立核验工作区 Git `HEAD`、可信断言摘要与 `TaskRunVerification.v1` 记录，确保普通成功任务不被标为已复现失败且版本漂移或缺失证据拒绝导出；同时以封闭安全原因码记录审计并先同步 `'export'` 日志再公开样本，不影响用户退出码。

## 目录

- [使用本包](#use-this-package)
- [开发备注](#dev-note)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在 Native Headless 或 SDK profile 中安装该 Provider。默认模板保持 `enabled: false`；当用户显式开启并在 `<evidenceRoot>/grants.json` 配置有效工作区授权时，通过 profile patch 启用导出。

```json
{
  "id": "task-evidence",
  "plugin": "@redspark/rsh-task-evidence",
  "scope": "root",
  "config": {
    "enabled": false
  }
}
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `false` | 总开关；`false` 跳过所有任务后证据写入 |
| `rshHome` | `$RSH_HOME` 或 `~/.redspark` | 存放 `rsi/evidence/` 的用户受控根目录 |
| `evidenceRoot` | `<rshHome>/rsi/evidence` | 位于工作区与 Git 根目录之外的无符号链接目录，用于存放 `samples/` 与 `audit.jsonl` |
| `grantsPath` | `<evidenceRoot>/grants.json` | 显式工作区导出授权注册表 |
| `revocationsPath` | `<evidenceRoot>/revocations.json` | 禁止导出与重放的授权撤销列表（`RevocationList.v1`） |
| `assertionsDir` | `<evidenceRoot>/assertions` | 位于工作区之外、无符号链接的可信断言 `<name>.json` 目录 |
| `runsDir` | `<evidenceRoot>/runs` | 位于工作区之外、无符号链接的可信运行记录 `<execution_id>.json` 或单次消费 `<workspace_scope>.json`（`TaskRunVerification.v1`）目录 |
| `maxMetadataBytes` | `65536` | 授权、撤销、断言、运行记录与证据 JSON 文件的 UTF-8 字节上限 |

配置在插件装载阶段通过严格的 Zod schema 校验，未知字段或非法上限会在启动时立即报错。

<a id="dev-note"></a>
## 开发备注

本包不发布 invariant companion：服务在轮次间无状态（通过 `beginTurnExecution` 在当轮绑定快照、授权与唯一执行 ID 并传入 `exportAfterTask`），并通过 `<evidenceRoot>/store.lock` 串行化写入与同步失败回滚，不存在可能与磁盘存储产生分歧的内存可变投影。

## 模型体验

<a id="model-experience"></a>

无，因本服务仅在回合结束后将脱敏产物导出到用户受控存储，不向模型提示词、工具或会话上下文写入任何内容。

#### KV Cache 影响

无；本插件不追加系统或用户消息，也不会在轮次间改变模型请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 第二阶段导出优先覆盖 Native Headless 与 SDK 任务；Desktop 与 TUI 取证界面属于 P4 范围。
- 导出的 `TaskEvidence.v1` 产物与离线 `ReplayReceipt.v1` 校验严格独立于 `ScoreReceipt`，不授予任何生产晋升或移动 `stable` 指针的权限。
