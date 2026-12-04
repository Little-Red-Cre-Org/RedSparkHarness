---
description: "设置领域底座插件：设置命名空间 scope 服务、schema 服务，以及 dsh Web 客户端的规范设置 slot 类型约定。"
kind: "package-reference"
---

# @redspark/rsh-client-ui-settings

[English](README.md) | 中文

## 概述

本包使 Web 客户端功能能够公开由宿主设置文档支持的可编辑偏好设置，而无需自行实现传输或 schema 处理。每项功能都可按命名空间读写、原子更新多个字段、校验 schema，并避免静默覆盖并发更改。它还为设置界面框架、页面、标题栏操作、插件标签页和引导流程提供标准扩展点，但自身不渲染任何界面。任何持有偏好设置的功能都可在不依赖呈现包的情况下使用它；设置外壳由单独的包提供。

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

每个组合安装一次此提供方。功能插件通过自己的 Native 安装上下文获取 `clientNativeSettings`。

### 绑定命名空间

调用 `clientNativeSettings.bind(spec)` 可取得命名空间 scope 和释放函数。消费方将释放函数注册在自己的安装上下文中。scope 提供有效值、组合默认值、用户原始覆盖值和 revision。`set` 和 `unset` 提交单项操作，`mutate` 原子提交有序操作。暂存编辑器可将开始编辑时读取的 revision 作为 `expectedRevision`，Host 会拒绝版本已变更的写入。

### 填充设置 slot

ui-settings-general 负责设置外壳和导航。功能页面贡献 `settings.section`，插件页标签使用 `settings.plugins.tab`，首次使用引导步骤使用 `settings.onboarding`。跨命名空间的功能可调用 `clientNativeSettings.describe()` 读取共享镜像。

### 可观察的成功与失败

绑定后的 scope 会立即反映当前文档 revision；提交成功的写入把应答折回镜像、不再重读。被拒绝或失败的最新写入触发一次镜像恢复读取；被取代的写入把恢复留给后继者。若 spec 未提供 `decode`，则分区不是普通对象或未通过 schema 重建时一律不发布任何值，于是行渲染自己的缺失状态，而不是一份半解码的值。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包实现一条归属规则：浏览器保留设置文档的一面共享镜像，每个派生表面都读这同一真源，因此任一时刻看到的都是同一份文档 revision。

### Describe 镜像

提供方通过 `clientNativeSession.settingsDescribe` 读取 Host 设置文档。Host 设置流通知变更或重连时，提供方刷新镜像。describe 接口提供 `getSnapshot`、`subscribe` 和 `ensure`，消费方也可用 `acceptView` 将写入结果并入镜像。

### Scope 派生

绑定命名空间从共享镜像读取数据，不发起请求。scope 按命名空间 revision 排队，通过 `clientNativeSession.settingsMutate` 提交写入。成功写入会更新镜像，最新写入失败会触发一次恢复读取。排队的后续操作可以恢复已被取代的写入。

### Schema 服务

`clientNativeSettings.schema` 操作负责重建序列化 schema 节点、校验值和不可变路径编辑。spec 可指定自己的解码器。默认解码器要求值为普通对象，且可重建的 schema 接受该值。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖设置界面家族及其背后的持久化 seam。

- [ui-settings-general](../ui-settings-general/README.zh.md)——设置外壳：触发控件、导航、「通用」分区、引导投影。
- [ui-settings-plugins](../ui-settings-plugins/README.zh.md)——「插件」分区及其可配置宿主平面卡片。
- [ui-settings-models](../ui-settings-models/README.zh.md)——建立在本底座之上的 Models 页面与 DeepSeek 引导。
- [settings](../../../../Modules/Official/settings/README.zh.md)——持久化用户设置 seam 及其文件提供方。
- [ui-sidebar](../ui-sidebar/README.zh.md)——底部席位承载设置触发控件的侧边栏外壳。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明设置传输层够不到的地方；它们是当前包约束。

- **由 Host 管理访问** — Host 决定连接可以读写哪些命名空间。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 本包使用 Host 设置 API 提供的文档和 revision。设置提供方测试覆盖 scope 与写入行为。

不发布不变量配套入口。设置分区注册只修改设置页注册表，所渲染的分区列表也由这个注册表提供。
