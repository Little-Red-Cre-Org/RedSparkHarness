# Agent Note: Native 上下文洞察

Status: implemented

[English](2026-12-04-native-context-insights.md) | 中文

## Problem

用户需要查看哪些内容占用了模型上下文、哪些请求产生了用量，以及受委派的 Agent 完成了哪些工作。聊天记录无法直接说明每次请求看见了什么。同一个请求头也可以用于多次请求，仅数请求头会低估活动量。

## Decision

[上下文洞察客户端](../../../../rsh/Programs/Web/client/ui-context-insight/README.zh.md)在共用的 Native 应用中展示会话上下文、用量总览和 Agent 关系。会话控制器按需提供有大小限制的摘要，并通过现有的会话和子 Agent 路由授权详情读取。持久化日志提供请求顺序和协作记录。组成估算和服务商报告的用量分别回答不同问题，使用各自的计量单位和标签。

上下文检查先展示窗口占用和分类用量。选择日期、请求或 Agent 会展示相应的原始记录。主视图和侧栏采用一致的图表标签、图例和事件详情交互。[Claude Code 上下文窗口](https://code.claude.com/docs/en/how-claude-code-works#the-context-window) · [Grafana 追踪视图](https://grafana.com/docs/grafana/latest/visualizations/explore/trace-integration/)

总览按 UTC 日期显示数据，模型用量归入日志中该次尝试开始的日期。所选日期同时应用于总计、图表和会话列表，汇总会标注无法读取的历史。摘要读取完成当前页后才处理更新的版本，活跃会话的刷新不会中止其他会话的读取。

上下文洞察总览在共用的 Native 中央列中拥有自己的滚动区域，应用外框保持固定。点击侧栏的会话行时，布局先显示对话，再由侧栏判断切换会话是否需要准入。返回当前会话时沿用已加载的历史记录。共用的 Native 标签栏为随附视图配图标，扩展注册提供自己的标签名称。

提示词分页固定在选定的日志序号。Host 格式化并估算请求页中的条目，依据其余条目判断是否还有下一页。可识别提供方和模型时，成本采用安装目录中的美元标价估算。DeepSeek 官方文档列出的旧 Flash 模型名同样使用官方 Flash 标价。 [DeepSeek 定价](https://api-docs.deepseek.com/quick_start/pricing/)

编队通过父 Session、工作流运行 ID 和成员序号关联委派。父会话日志提供派发顺序和结算，各子会话保留自己的上下文。工作流活动使用与其他会话记录相同的有大小上限的分页。客户端在编队关系树和记录视图之间复用成员快照，切换焦点无需重复读取历史。

## Alternatives considered

- **加载上游插件。** [dsh-context](https://github.com/bowenliang123/dsh-context)使用 Cordis 安装方式、会话兼容适配和 Cordis 客户端服务。Native 应用有自己的请求授权和客户端安装方式。
- **先将所有会话读到浏览器，再生成总览。** 总览需要计数和日期。下载提示词、工具参数和结果会使延迟和内存用量取决于所有会话正文的大小。
- **把根据字符推算的数值当作实测用量。** 模型分词和缓存行为随服务商与路由变化。估算用于解释组成，日志记录的服务商样本用于展示计费用量。

## Consequences

已存会话和活跃会话提供同一种记录，无需启动 Agent 就能查看已存会话。上下文详情可以展示日志中的原有内容，因此沿用历史记录的访问检查。缺失的服务商测量和协作记录在界面中标为不可用。
