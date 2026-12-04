# Agent Note: Core 拥有设置声明

Status: implemented

[English](2026-10-07-settings-definition-ownership.md) | 中文

## Problem

Provider、Consumer 和配置客户端需要共享命名空间、描述符和路径编辑类型。若由某个存储 Provider 拥有这些声明，替换存储实现时 Consumer 也会依赖该实现。

## Decision

[`rsh-settings-definition`](../../../../rsh/Core/settings/settings-definition/README.zh.md) 拥有 Native 服务声明和共享设置类型。[`rsh-settings`](../../../../rsh/Modules/Official/settings/settings/README.zh.md) 实现命名空间解析，[文件 Provider](../../../../rsh/Modules/Official/settings/settings-file/README.zh.md) 管理文档存储。

## Alternatives considered

**在每个 Consumer 重复声明。** 各处声明可能在编辑规则、脱敏或持久化命名空间上产生差异。

## Consequences

同一组源声明供 Provider 和 Consumer 复用。Native 插件在安装时通过 Host 注册所有者范围，Web 使用描述符和带版本号的路径编辑。运行时迁移见 [Native Web 与 Typert 退役](2026-12-03-native-web-transport-and-typert-retirement.zh.md)。
