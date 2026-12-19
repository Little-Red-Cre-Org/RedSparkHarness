---
description: "面向 Headless 与 SDK 会话的只读签名 RSI 策略快照加载器，供 profile 维护者与运行时作者参考。"
kind: "package-reference"
---

# @redspark/rsh-rsi-policy

[English](README.md) | 中文

## 概述

`@redspark/rsh-rsi-policy` 提供 `rsiPolicy` Native Host 服务，用于在会话准入阶段只读加载经过用户签认的第一阶段工作区策略快照（`checklist`、`contextPreferences` 与 `toolGuidance`）。装载默认关闭（`enabled: false`），仅读取用户受控目录 `$RSH_HOME` 下的可信工作区注册表（绝不读取仓库内的 `.rsi/` 目录），在读取 `refs/stable.json` 与 `generations/<id>/manifest.v1.json` 时校验 Ed25519 签名与 SHA-256 摘要，优先检查撤销状态，并将策略与经验摘要固定写入 `policy/applied` 事件以供子会话继承与会话恢复校验；若快照被撤销、缺失或被禁用则拒绝恢复，禁止静默替换。经验快照仅校验摘要并固定谱系，不自动注入对话正文。

## 目录

- [使用本包](#use-this-package)
- [开发备注](#dev-note)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在 Native Headless 或 SDK profile 中安装该 Provider。默认模板保持 `enabled: false`；当用户显式选择启用已验证的工作区策略快照时，通过 profile patch 开启。

```json
{
  "id": "rsi-policy",
  "plugin": "@redspark/rsh-rsi-policy",
  "scope": "root",
  "config": {
    "enabled": false
  }
}
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `false` | 总开关；`false` 使新建会话保持内置基线 |
| `rshHome` | `$RSH_HOME` 或 `~/.redspark` | 存放 `rsi/trusted-workspaces.json` 与 `rsi/stores/` 的用户受控根目录 |
| `registryPath` | `<rshHome>/rsi/trusted-workspaces.json` | 显式覆盖可信注册表路径（仍须位于用户受控目录内） |
| `trustedStoreRoots` | `[<rshHome>/rsi/stores]` | 允许存放 `storeRoot` 的额外用户受控根目录 |
| `maxManifestBytes` | `65536` | `manifest.v1.json` 的 UTF-8 字节上限 |
| `maxPolicyBytes` | `32768` | `policy.json` 的 UTF-8 字节上限 |
| `maxExperienceBytes` | `32768` | `experience.json` 的 UTF-8 字节上限 |

配置在插件装载阶段通过严格的 Zod schema 校验，未知字段或非法上限会在启动时立即报错。注册表、清单、签名与撤销格式详见 [第一阶段协议规范](PROTOCOL-V1.md)。

<a id="dev-note"></a>
## 开发备注

本包不发布 invariant companion：服务本身无状态且对用户受控注册表/存储文件及外部传入的 Session 事件只读，不存在可能与存储产生分歧的内存可变投影。

## 模型体验

<a id="model-experience"></a>

### 第一阶段策略快照注入

#### 模型看到的

在已启用策略的新会话（或继承的子会话）第 1 步，`native-headless` 仅追加一条有界的持久 `user/message`（`source.kind = 'plugin'`、`form = 'snapshot'`），内容仅包含 `checklist`、`contextPreferences` 与经当前可用 `allowedTools` 过滤后的 `toolGuidance`。`experience.json` 内容绝不进入模型消息正文，只核验 SHA-256 摘要并固定记录在 `policy/applied` 中。

#### Token 影响

仅当策略启用且渲染字段非空时，每个会话在历史中最多增加一条有界快照消息（受 `maxPolicyBytes` 默认 32,768 字节限制）；未启用策略的会话零新增 Token。

#### KV Cache 影响

建议性策略消息仅在会话初始化阶段写入一次，在后续轮次与恢复过程中不再重写，从而保持已有提示前缀缓存稳定。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 第一阶段不授予生产晋升权限，也不在运行时启动 Python 进程；store 更新仍由 RSH 外部流程负责。
- Desktop 与 TUI 接入属于 P4 范围；本包优先服务 Headless 与 SDK。
- 子进程隔离型子代理 profile（`native-sdk-dsh-child`、`native-acp-dsh-child`）暂未跨进程传递父会话的内存策略快照。
