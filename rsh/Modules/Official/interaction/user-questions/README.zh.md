---
description: "供工具和已认证的应用回答端使用的带作用域的人类提问。"
kind: "package-reference"
---

# @redspark/rsh-user-questions

[English](README.md) | 中文

## 概述

`userQuestions.ask(request)` 暂停调用方，等待应用回答端接受问题并返回答案。请求须标明正在执行的 Agent 与 Session 实例。有委托历史的 Session 恢复为运行时根后可以提问。

## 目录

- [组合](#composition)
- [协议](#protocol)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="composition"></a>
## 组合

安装 Native 插件时需选定 `agents` 与 `activeSessions` 服务。注册表按顺序选择作用域内可见的回答端。回答端可以调用一次 `next()` 将问题交给下一方。调用方、Agent 与注册表的取消信号会传给接受问题的回答端。移除回答端时会取消其请求，并等待它释放待答资源。

安装 [`@redspark/rsh-user-question-broker`](../user-question-broker/README.zh.md) 即可向已认证的应用公开问题。其 `userQuestionBroker` 服务通过 Agent 实例与不透明请求 id 匹配回答，拒绝格式错误的回答和过期回答。最后一个接收端断开后，问题会被取消。

<a id="protocol"></a>
## 协议

`./protocol` 与 `./types` 提供可移植的问答类型。[用户交互参考](../../../../Docs/subsystems/user-questions.zh.md)列出批量回答、自定义文本、计划评审与错误代码。`parseUserQuestionAnswer` 按实际呈现的整批问题验证应用返回的答案。

<a id="model-experience"></a>
## 模型体验

[`ask_user_question`](../tool-ask-user/README.zh.md) 以紧凑 JSON 返回所选标签和自定义答案，或将领域错误返回模型。等待人类回答不会增加 token。

#### KV Cache 影响

没有直接失效。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- 应用必须提供回答传输。
- 协议支持选项与可选的自定义文本。

本包省略运行时不变量伴随模块。答案提供方持有每个问题的生命周期，Program 持久接纳其结果。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

注册表直接返回选定的答案，未公开可独立观测的请求或答案历史。

</details>
