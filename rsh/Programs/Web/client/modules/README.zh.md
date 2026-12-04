---
description: "Native Client 消费方使用的浏览器模块表和启动清单解析器。"
kind: "package-reference"
---

# @redspark/rsh-client-modules

[English](README.md) | 中文

## 概述

`./native` 解析浏览器启动清单，并提供用于物化已注册模块工厂的模块表。调用方提供启动条目、共享导出、加载传输和注册目标。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

从 `@redspark/rsh-client-modules/native` 导入 `ClientModuleSystem` 和 `parseBootManifest`。构造模块系统时提供已解析清单和共享模块标识。预取加载工厂及其声明依赖。导入按需执行工厂一次，并返回缓存的导出。

<a id="understand-the-implementation"></a>
## 理解实现

启动注册目标接收安装前排队的工厂。构造模块系统时，队列将交给已启用的模块表。工厂通过精确标识解析模块。重复注册和缺失依赖会在依赖方的工厂执行前报错。

| 文件 | 职责 |
|---|---|
| [`src/client/manifest.ts`](src/client/manifest.ts) | 解析启动清单与精确包标识 |
| [`src/client/system.ts`](src/client/system.ts) | 注册、加载 bundle 与物化工厂 |
| [`src/client/native.ts`](src/client/native.ts) | 公开浏览器入口 |

运行时不变式伴生入口用于已安装插件。本包为库，在解析清单和注册模块时执行校验。

<a id="model-experience"></a>
## 模型体验

本包不提供模型输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **调用方提供传输** — 本包不启动 HTTP 服务，也不发现已安装浏览器插件。

<a id="dev-note"></a>
### 开发备注

无。

不发布不变量配套入口。模块贡献根据已解析的客户端配置档安装，由所属安装负责移除。
