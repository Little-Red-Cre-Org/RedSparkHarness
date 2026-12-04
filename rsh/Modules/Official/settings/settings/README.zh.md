---
description: "面向插件作者与维护者的用户设置服务：注册可配置 namespace、读取解析值或接入配置界面。"
kind: "package-reference"
---

# @redspark/rsh-settings

[English](README.md) | 中文

## 概述

当用户需要在运行时修改插件配置，而无需重启或重新读取 `cordis.yml` 时，请使用本包。每个 namespace 合并 schema 默认值、部署配置与用户覆盖；读取方会得到深冻结的解析值快照，并可观察已提交的变更。写入只影响用户覆盖、按 namespace 串行执行，并可拒绝陈旧 revision，避免覆盖较新的变更。持久化运行时编辑需要先配置设置存储；否则插件仍可继续使用组合配置。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

插件与配置界面通过 Native 设置服务读取并修改用户配置。

### 挂载与注册

在原生 profile 安装项中挂载[文件 Provider](../settings-file/README.zh.md#configuration)。Consumer 通过 `context.require('settings')` 获取服务，调用 `register()` 注册命名空间、组合配置和 schema 解析器，并在自身卸载时释放返回的 owner scope。参数和类型见[用户设置子系统](../../../../Docs/subsystems/settings.zh.md)。

### 配置界面

注册时明确传入 `presentation` 后，配置界面才能发现该命名空间。界面使用带版本号的路径编辑，保留页面未显示的字段。写入冲突要求重新读取文档；标记为 `credential-ref` 的字段引用由凭据服务管理的值。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>展开实现细节</summary>

[`src/native.ts`](src/native.ts) 维护注册、已接受的分节、写入队列和观察回调。文件 Provider 在写入锁内对最新文档应用编辑。[`src/redact.ts`](src/redact.ts) 生成隐藏机密字段的值和路径。该包未提供 `./invariant` 安装器。对独立可观测的存储状态和通知顺序，由文件 Provider 与核心生命周期测试覆盖。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当服务级约定不够用时阅读以下页面。它们从共享子系统词汇逐步进入随附提供方与能力架构。

- [设置子系统参考](../../../../Docs/subsystems/settings.zh.md)——namespace、注册、owner scope、descriptor、变更提交与 Native API。
- [文件型设置提供方](../settings-file/README.zh.md)——随附的 YAML/JSON 提供方：配置、热重载、保留注释的写入。
- [设置包映射](../README.zh.md)——用户设置能力的两个包及其角色。
- [能力 seam](../../../../Docs/capability-seams.zh.md)——本服务遵循的 Service Definition / Service Provider / Consumer 拆分。

-----

<a id="model-experience"></a>
## 模型体验

间接生效：由设置值提供的所有面向模型的内容均由消费方插件负责；本服务只存储并解析用户设置，自身不注册任何面向模型的内容。

#### KV Cache 影响

无直接失效；把设置值纳入请求前缀的消费方负责该变更。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本服务何时不合适或需要特别注意。它们是当前包约束，不是任务积压。

- **单一用户层** — 每个命名空间解析 schema 默认值、一个组合配置和一份用户分节。解析值不记录各字段的来源。
- **机密路径** — 提供给界面的 schema 只能通过 object、dict 或 array 路径包含机密字段。配置描述符省略所有 schema 默认值，秘密值通过凭据或文件编辑流程管理。
- **进程间并发** — 文件 Provider 通过写入锁保留其他命名空间。版本号约束属于当前 Host，另一个进程的写入通过重读得到。

本包省略运行时不变量伴随模块。设置运行时在注册和更新时根据选定来源验证每个已解析的命名空间。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
