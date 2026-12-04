---
description: "Native Web Host 路由及共享的工作区文件类型。"
kind: "package-group"
---

# api/ — Web Host API

[English](README.md) | 中文

## 概述

通过 Web Host API 将客户端连接到会话、工作区和设置操作。下方列出路由的归属以及共享文件响应类型。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

软件包 | 职责
|---|---|
| [`native-web-session-controller/`](native-web-session-controller/README.zh.md) | 会话与工作区操作 |
| [`native-jobs-controller/`](native-jobs-controller/README.zh.md) | Native 任务操作与订阅 |
| [`session-log-export/`](session-log-export/README.zh.md) | 经过认证的 Session 归档下载和 `/export` 命令 |
| [`workspace-files/`](workspace-files/README.zh.md) | 文件响应类型和分页处理 |

-----

<a id="related-documentation"></a>
## 相关文档

- [Web API 传输](../../../Docs/api-gateway.zh.md)
- [Web 客户端架构](../../../Docs/subsystems/web-client.zh.md)

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
