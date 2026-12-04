---
description: "面向消费方与后端作者的统一会话历史查询服务：对实时与持久化会话日志的精确读取、关系追踪与提供方无关过滤。"
kind: "package-reference"
---

# @redspark/rsh-session-query

[English](README.md) | 中文

## 概述

在 Native Host 中查询活动与已存储的会话历史，查看有界事件上下文并追踪关系。读取优先使用活动 owner，并返回同一次一致观察的快照。SQLite Provider 在同一组来源上提供排序全文搜索。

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

从包根入口或 `./native` 安装精确查询 Provider，并向 Host 请求 `sessionQuery`。程序需要排序全文搜索时，选择 [`@redspark/rsh-session-query-sqlite`](../session-query-sqlite/README.zh.md) 作为唯一 Provider。两个入口都公开同一个 `SessionQueryOperations` 接口。

导入 Provider 需要 `@redspark/rsh-native-agent` peer，以解析轮次边界投影定义。

### 你可以做什么

| 操作 | 你得到什么 |
|---|---|
| `listSessions()` | 每个逻辑会话，最新的在前，带 `live` 与 `persisted` 可用性标志 |
| `readSession(id)` | 完整的脱离运行时原始日志，不会让该会话变为实时；冷读会对其进行回放校验 |
| `filterSessions(filters)` | 匹配 AND 连接的元数据与可用性谓词的会话 |
| `filterEvents(id, filters)` | 匹配元数据与字面文本谓词的语义事件文档 |
| `readTitleSnapshots(ids)` | 每个会话的最新折叠标题，绑定到其来源 header |
| `listEvents(id)` / `readSurface(id)` | 轻量逐事件记录，或完整的当前模型表层 |
| `readEvent(request)` | 一个完整事件加其周围有界的原始日志窗口 |
| `traceSession(id)` | 已知祖先链与递归后代树 |
| `traceEvent(request)` | 一个事件的位置替换与被引用源事件关系 |
| `searchSessions(request)` / `searchEvents(request)` | 全文搜索分页结果，由挂载的后端实现 |

Native runtime 实现相同的 `SessionQueryOperations` Definition，包括精确读取、过滤、事件窗口和关系追踪。选中的 Native SQLite Provider 是唯一的 `sessionQuery` Provider，并为这些操作增加排序搜索；仅精确读取的 runtime 会以 `SESSION_QUERY_SEARCH_DISABLED` 拒绝搜索。活动读取在 await 前捕获 owner 与事件数并固定此前缀；驻留 Session 会验证已接受的历史。冷读使用短生命周期句柄，在读取前后检查持久化绑定和修订，并对脱离运行时的 Session 回放校验。可选投影行只用于播种共享折叠，事件日志仍是权威。观察租约会固定 prepared 冷修订直到释放；runtime 关闭时停止准入、取消并等待已接受的读取，再释放 turn-boundary 注册。

应用 handler 应在负责该请求的 Host 调用中读取这些数据：API handler 使用 `host.run()`，应用自身的执行使用 `host.runOwned()`，以便 Host 替换或关闭时等待所选 Provider 的调用排空（[Host 安装与清理](../../../Core/runtime-diagnostics/native-runtime/README.zh.md#installation-and-cleanup)）。

不带正文的记录只公开 `SessionHeader.isSeeded`。返回事件正文的读取（`readSession`、`readSurface`、`readEvent`）与保留的 `SessionObservation` 值还携带精确 `inheritedEventCount`，因此调用方无需从日志推断切点即可区分继承事件与自有事件。

### 过滤器

`SessionResultFilter` 按 id、可空 cwd、创建时间范围、可空父级或来源可用性缩小会话范围；`SessionEventResultFilter` 按 seq/时间范围、事件类型、表层或字面文本缩小事件范围。过滤器数组使用 AND 连接，同一子句内的列表值使用 OR；空列表值不匹配任何内容，范围包含端点，格式错误的范围或未知的封闭联合值以 `SESSION_QUERY_INVALID_FILTER` 失败。

文本子句是对所提取语义文本的字面、不区分大小写、空白灵活的扫描——而非全文查询。需要任意子字符串召回时使用它；需要带排名的全文结果时使用挂载后端的搜索方法。

### 配置

继承的旋钮通过挂载后端的配置设置：

| 字段 | 默认值 | 含义 |
|---|---|---|
| `readWindowMax` | `50` | `readEvent` 接受的 `before`/`after` 原始事件数上限 |
| `persistedReadConcurrency` | `4` | 一次批量标题读取中的并发持久化日志读取数 |
| `preparedSessionCacheSize` | `5` | 为跨 `observeSession` 读取复用而保留的冷 prepared-Session 观察数 |

### 失败与恢复

失败带有稳定的 `SessionQueryError.code` 类型。你会遇到的包括：id 不存在时 `SESSION_QUERY_SESSION_NOT_FOUND`；同一会话的实时与持久化观察在不可变 header 上不一致时 `SESSION_QUERY_SOURCE_CONFLICT`；已挂载持久化不可读时 `SESSION_QUERY_PERSISTENCE_FAILED`；持久化记录未通过 Session 校验时 `SESSION_QUERY_CORRUPT_SESSION`；加载的日志破坏表层约定时 `SESSION_QUERY_INVALID_SURFACE`。针对已知实时会话的读取从不查询持久化，因此后端故障不会让当前内存历史变得不可读。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释服务背后的设计决策，并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

本服务建立在一个分离与三项承诺之上：

- **活动历史优先。** 活动 owner 提供实时历史，选定的持久化 Provider 提供冷历史。不可变 header 冲突会使读取失败。
- **脱离存储的结果。** 所有返回的 header、事件与记录都是克隆；不暴露实时状态，也不保留订阅。
- **共享精确读取。** 搜索后端向处理精确读取、过滤与追踪的同一 runtime 提供两个全文搜索操作。
- **一次规范的表层折叠。** `listEvents`、`readSurface` 与 `traceEvent` 使用同一个 `dsh-session` 折叠校验整个日志，因此搜索与追踪和模型历史推导一致。

决策历史记录在[统一服务决策](../../../../.agents/notes/archived/architecture/2026-07-23-unified-session-query-service.md)、[追踪笔记](../../../../.agents/notes/archived/feature/2026-07-13-session-query-tracing.md)与 [SQLite 提供方笔记](../../../../.agents/notes/archived/feature/2026-07-10-sqlite-session-query-provider.md)中。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/definition.ts`](src/definition.ts) | `SessionQueryOperations` 服务接口 |
| [`src/index.ts`](src/index.ts) | 包根入口导出 |
| [`src/native.ts`](src/native.ts) | Native 查询 runtime 与共享服务导出 |
| [`src/native-source.ts`](src/native-source.ts) | 带固定 live 切点的 active-owner 与持久化适配器 |
| [`src/native-observation.ts`](src/native-observation.ts) | Native 来源选择、租约、修订校验与投影快照 |
| [`src/cold-read.ts`](src/cold-read.ts) | 基于句柄的冷日志读取，附内存中的中断轮次闭合事件 |
| [`src/types.ts`](src/types.ts) | 公共记录、过滤器、请求与分页类型 |
| [`src/config.ts`](src/config.ts) | 继承配置与封闭的 `SessionQueryError` 分类体系 |
| [`src/filters.ts`](src/filters.ts) | 提供方无关谓词与字面文本扫描 |
| [`src/extraction.ts`](src/extraction.ts) | 按事件类型的第一方语义文本提取 |
| [`src/documents.ts`](src/documents.ts) | 表层感知的语义文档投影 |
| [`src/tracing.ts`](src/tracing.ts) | 一次性会话血缘与事件关系追踪 |
| [`src/sources.ts`](src/sources.ts) | 不可变 header 兼容性检查 |
| — | 不发布运行时不变式伴生入口；查询结果是每次调用产生的不可变投影，其血缘与事件关系会在构建时完成校验；服务不保留可观察的结果状态。 |

### 语料库解析

列表合并来自稳定持久化绑定的存储记录与当前活动 owner。定点读取仅在无活动 owner 时查询持久化。冷读取在返回前关闭句柄，并在内存中补齐中断轮次。批量标题读取限制并发数并返回各会话的错误，取消时等待已经开始的工作结束，再返回调用方的取消原因。

### 观察缓存

观察在等待读取日志前固定活动 owner 和事件数。owner 在读取期间脱离时，读取器会重新选择当前来源。冷观察比较读取前后的持久化绑定和修订。有界缓存复用匹配的修订，并按最久未使用顺序淘汰未被租约固定的修订。观察租约固定修订直到释放。匹配的可选 checkpoint 行可缩短投影回放。

### 读取与追踪

精确日志、表层和窗口读取使用 `Session.fromRestore` 校验脱离运行时的冷历史，返回值省略本地恢复标记。`listEvents` 折叠原始切点，`traceEvent` 在校验表层和事件关系前检查目标是否存在。会话血缘读取一次语料库，并按确定的顺序遍历父级与后代。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从共享查询词汇逐步进入具体后端与决策证据。

- [会话查询子系统参考](../../../Docs/subsystems/session-query.zh.md)——完整类型级约定：记录、过滤器、搜索页、血缘、有界读取与错误。
- [dsh-session-query-sqlite](../session-query-sqlite/README.zh.md)——已发布的全文后端及其索引生命周期。
- [dsh-tool-session-query](../tool-session-query/README.zh.md)——构建在本服务之上的面向模型消费方。
- [会话查询关系追踪](../../../../.agents/notes/archived/feature/2026-07-13-session-query-tracing.md)——追踪语义与校验边界。
- [SQLite FTS5 会话搜索](../../../../.agents/notes/archived/feature/2026-07-10-sqlite-session-query-provider.md)——搜索表面如何实现与对账。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该可信查询服务只向调用方返回克隆记录，且不注册任何面向模型的内容。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本包何时不合适，或何时需要特别的运维注意。它们是当前包约束，不是任务积压。

- **无调用方授权**——这是上下文范围内的可信基础设施；模型工具或 UI 必须限制调用方可检查的会话。
- **搜索需要选择一个后端**——Native 精确查询 Provider 会以 `SESSION_QUERY_SEARCH_DISABLED` 拒绝搜索；SQLite Provider 提供排序搜索。
- **精确读取会检查完整历史**——冷快照与窗口读取会校验完整日志；Native 活动读取使用驻留 Session 已验证的历史。surface 投影和事件追踪仍会检查所有相关事件，因此超大历史会产生逐次读取成本；`listSessions` 保持轻量。
- **字面文本扫描，而非全文搜索**——`text` 过滤器用正则表达式扫描提取出的文档且不提供排名；带排名的搜索需要挂载后端。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：开放设计问题与尚未决定的探索方向。它明确不具权威性——已交付的行为、限制与既定理由以上文、包代码和相关 Agent Note 为准。

#### 未来：提取器与搜索提供方注册表

对被引用源事件的递归遍历、提取器与搜索提供方注册表以及更多面向模型表面均被推迟；[tool-session-query README](../tool-session-query/README.zh.md)说明了当前的消费方表面。

</details>
