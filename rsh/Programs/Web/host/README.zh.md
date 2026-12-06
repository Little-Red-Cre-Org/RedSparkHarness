---
description: "Native Web 与 Desktop 的 Host 包目录：HTTP 监听、Client 资源、目录选择与 IDE 集成。"
kind: "package-group"
---

# host/ — Web GUI 宿主侧

[English](README.md) | 中文

## 概述

`host/` 组提供 Native Web 与桌面端使用的 HTTP 监听器、Native Client 资源与 Host 集成。会话和工作区路由见 [Web API 组](../api/README.zh.md)，展示层见 [Client 组](../client/README.zh.md)。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

各包 README 记录其配置与行为。

| 包 | 职责 |
|---|---|
| [`native-web-host/`](native-web-host/README.zh.md) | Native Web profile 的身份验证与 HTTP 监听器 |
| [`native-web-assets/`](native-web-assets/README.zh.md) | 构建并提供选中的 Native Client 资源 |
| [`native-ide/`](native-ide/README.zh.md) | 管理 Code OSS 工作区与服务进程生命周期 |
| [`directory-picker/`](directory-picker/README.zh.md) | 工作区目录选择 seam：能力约定与错误词汇 |
| [`directory-picker-native/`](directory-picker-native/README.zh.md) | 面向宿主屏幕前操作者的原生 OS 选择器后端 |
| [`directory-picker-browse/`](directory-picker-browse/README.zh.md) | 应用内目录浏览器后端，也服务于远程客户端 |
| [`directory-picker-auto/`](directory-picker-auto/README.zh.md) | 在启动时挂载匹配后端的宿主自适应选择器 |
| [`open-in-app/`](open-in-app/README.zh.md) | 在已安装应用中打开 workspace 目录的应用探测、图标与启动路由 |
| [`native-schedule-controller/`](native-schedule-controller/README.zh.md) | 经过身份验证的 Native 计划只读清单与跟随端点 |

-----

<a id="related-documentation"></a>
## 相关文档

先从传输与工作区记录的子系统参考读起，再看 Web Client 背后的分层决策。

- [HTTP 服务器子系统](../../../Docs/subsystems/web-server.zh.md)——webserver 的路由、匹配顺序与配置。
- [工作区子系统](../../../Docs/subsystems/workspace.zh.md)——目录选择器所喂给的工作区记录。
- [Web API 传输](../../../Docs/api-gateway.zh.md)说明请求与流的归属。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
