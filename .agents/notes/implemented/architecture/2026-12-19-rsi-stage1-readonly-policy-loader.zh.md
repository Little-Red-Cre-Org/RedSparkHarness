# Agent Note：只读第一阶段 RSI 策略装载

状态：已实现

[English](2026-12-19-rsi-stage1-readonly-policy-loader.md) | 中文

## 问题

生产环境中的 Headless 与 SDK 需要一条默认关闭、跨语言可验证的失败闭环路径，以应用经过审查的第一阶段 RSI 策略改进，同时避免让 Node 运行时依赖常驻 Python 进程、信任未校验的仓库内目录、因指针切换暗中篡改已固定会话的策略，或在默认发布配置中开放自修改。

## 决策

[RSI 策略包](../../../../rsh/Engine/context/rsi-policy/README.zh.md) 仅从严格位于规范工作区根目录之外的用户受控目录读取已登记存储，并沿待读取路径的完整目录链拒绝任意符号链接。已签认的 `manifest.v1.json`、`refs/stable.json` 与 `refs/revoked.json` 采用基于分域 UTF-8 规范序列化荷载的 Ed25519 SPKI 验签，并使用严格 RFC 8259 JSON 解析器拒绝重复解码键、孤立代理、非 ASCII 元数据键、越界整数及原型链保留键。位于 `$RSH_HOME/rsi/state` 的持久化水位记录跨进程防回放、防指针回滚以及防撤销复活。

根会话通过 `policy/applied` 事件固定经过校验的 `manifestDigest`、`policyDigest` 及可选的 `experienceDigest`。恢复会话以及派生或委派的子会话会结合当前信任与撤销状态重新校验固定谱系，拒绝悄然回落至活跃指针或扩展工具权限。Headless 与 SDK 会按子会话实际过滤后的工具集合重算建议性的 `toolGuidance`，仅允许有限的 `checklist`、`contextPreferences` 与 `toolGuidance` 字段，且不将 `experience.json` 自动注入对话提示词正文。所有随船 profile 默认保持插件关闭。

## 考虑过的替代方案

**直接从仓库内路径或旧研究清单装载。** 仓库目录位于不可信工作区内，而无签名旧清单或 HMAC 收据绑定仅适用于研究隔离边界与共享密钥环境。

**在会话恢复或子会话继承时重新读取活跃稳定指针。** 在会话中途切换代际会破坏提示词可复现性，并可能绕过固定策略或重演已撤销约束。

## 结果

`native-sdk` 与 `native-headless` 默认关闭第一阶段策略装载，仅在显式开启且存在仓库外可信登记与签认存储时生效。第一阶段继续保持生产自动晋升关闭。

## 验证

单元测试、生命周期测试、profile 模板测试、指令边界测试及真实入口本地 HTTP mock 端到端测试已覆盖正反协议夹具、符号链接与父链目录拦截、子会话工具过滤、防回滚与撤销拒绝、Unicode 码点与 ASCII 数字边界以及父会话原始 JSONL 日志不可变断言。
