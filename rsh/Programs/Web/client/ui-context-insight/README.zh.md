---
description: "查看 RedSpark Harness 会话记录的上下文、模型用量和 Agent 活动。"
kind: "package-reference"
---

# 上下文洞察

[English](README.md) | 中文

## 概述

在 Web 或桌面端打开上下文洞察，查看哪些内容占用了模型上下文窗口、哪些请求改变了上下文，以及用量如何分布在各个会话。通过编队追踪会话委派的 Agent 并查看其活动记录。

## 目录

- [查看会话](#inspect-a-session)
- [对比会话](#compare-sessions)
- [追踪委派的 Agent](#follow-delegated-agents)
- [在已有配置中启用](#enable-on-an-existing-profile)
- [组成](#composition)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

## 查看会话

<a id="inspect-a-session"></a>

打开对话并选择 **上下文**，查看最新上下文和模型请求历史。组成图按类别显示输入估算。请求时间线可按轮次或步骤查看，并可在总量和变化量之间切换。选择一次请求，再点 **浏览提示词** 查看已记录的输入。阅读对话时可在右侧边栏打开 **会话详情 → 上下文**。在输入框提交 `/context`，可在对话框中打开上下文视图。

服务商报告的用量反映已结算请求。上下文组成估算各项输入的大小。占用百分比要求日志记录模型窗口大小，金额估算要求有该请求模型路由的定价。

时间线可以适应请求数量，也可以缩放。将请求浏览器切换到 **提示词顺序**，可以依次查看各项内容。可以在相应区域加载较早的请求或事件。选中请求后，活动面板会筛选到该次请求。文件活动显示已记录的行数变化，受支持的路径可以在工作区预览中打开。选中的请求会显示输入变化和已记录的响应。提示词浏览器在发送给模型的文本旁显示附件信息。

## 对比会话

<a id="compare-sessions"></a>

从左侧边栏打开 **上下文洞察**，选择时间范围，或在活动热力图选择某天，查看 Token、成本和缓存走势、估算组成及会话列表。总览日期采用 UTC。点击一行打开对应会话，查看用量背后的事件。在设置中选择 **上下文设置**，可以保存默认时间范围和时间线显示方式，选择上下文的入口位置，以及设置编队和总览是否显示。总览区分主会话和子会话，展示服务商报告的提示词缓存命中占比，以及各会话已结束步骤的耗时之和。每个步骤的耗时按其覆盖的 UTC 日期分摊。成本估算按记录中的提供方和模型匹配已保存报价、内置目录及提示词长度档位，或已退役模型的最后一版内置价格。客户端收到提供方更新时，已打开的视图会刷新已有会话的估算。总览在新版分页加载后替换所显示的摘要。上下文视图正在浏览旧请求时，报价变更后仍会保留固定的历史记录及估算。点击 **刷新上下文** 可使用新报价并继续加载更多页面。

可以用滚轮滚动总览，也可以用 Tab 将焦点移到总览，再按 Page Up 或 Page Down。

提示词前缀和后缀由各 Agent 预设的 [Native 角色设置](../../../../Engine/preset/native-persona/README.zh.md#configuration)管理。可以在上下文浏览器中查看由此生成的系统消息。

上下文设置还可选择 DeepSeek 账号余额或 DeepSeek API 余额。选中的账号或官方 API 凭据能够读取余额时，界面会显示对应数值。

## 追踪委派的 Agent

<a id="follow-delegated-agents"></a>

从对话或 **会话详情** 打开 **编队**，查看 Agent 之间的关系。关系图展示委派，协作泳道按 Agent 归组已记录的活动。选择成员可查看其工作记录。点击 **打开会话** 会显示该成员的对话，从 **会话详情** 打开时会收起该面板。一次性 Agent 的转录为只读。可查看的消息和任务取决于 Agent 预设选用的能力。泳道同时显示已记录的工作流委派、结算和 Team 活动。同名成员会显示不同编号。成员的最新活动暂时无法读取时，编队会保留上一次成功读取的记录，并提供重试。

## 在已有配置中启用

<a id="enable-on-an-existing-profile"></a>

新建的 Native Web 和桌面端配置包含上下文洞察。已有配置可使用包含这些包的版本，把下表中缺失的安装项加入配置目录对应文件的 `installations` 数组。Host 安装项使用随产品提供的根作用域 ID。编辑后重新启动该配置。

| 文件 | 安装项 |
| --- | --- |
| `rsh.profile.json` | `{"id":"session-projections","plugin":"@redspark/rsh-session-projection","scope":"root"}` 和 `{"id":"context-insight","plugin":"@redspark/rsh-context-insight","scope":"root"}` |
| `rsh.client.json` | `{"id":"context-insight-ui","plugin":"@redspark/rsh-client-ui-context-insight"}` |

## 组成

<a id="composition"></a>

打开总览时，Native 客户端经[会话控制器](../../api/native-web-session-controller/README.zh.md)读取跨会话摘要，并按需读取单次请求。控制器根据持久化会话事件生成数据，并沿用历史读取操作授权子 Agent 详情。客户端通过 Native 插槽注册视图，Web 和桌面端共用这份界面。

该包展示 Host 持有的观测数据，不维护第二份执行状态，因此不发布运行时不变式 companion。

## 模型体验

<a id="model-experience"></a>

### 上下文查看

#### 模型看到什么

视图和 `/context` 在模型请求之外读取会话历史。

#### Token 影响

上下文视图展示已记录的用量，向服务商请求贡献的 Token 数为零。

#### KV 缓存影响

打开上下文视图会保留模型请求前缀和原有的缓存复用条件。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **日志可用性。** 界面展示会话日志提供的数据。日志缺失或不可读的会话可以出现在列表中，用量标为不可用。

<a id="dev-note"></a>

### 开发备注

无。
