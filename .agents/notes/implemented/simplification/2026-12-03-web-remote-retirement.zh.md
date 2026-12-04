# Agent Note: 退役 Web 设置与调度 Remote 入口

Status: implemented

[English](2026-12-03-web-remote-retirement.md) | 中文

## 问题

随附的 Web 和 Desktop profile 使用 Native Connection。Cordis 的 Settings 与 Plugin Inventory 控制器及其 Typert 生成产物，以及 Remote 测试替身，仍在工作区保留一套独立接口。

## 决策

[Native Web Session 控制器](../../../../rsh/Programs/Web/api/native-web-session-controller/README.zh.md)负责经过认证的设置、凭据元数据及写入、授权与安装清单。[插件标签页](../../../../rsh/Programs/Web/client/ui-settings-plugin-inventory/README.zh.md)拥有自己的展示类型，并读取该清单。

[Native 调度控制器](../../../../rsh/Programs/Web/host/native-schedule-controller/README.zh.md)通过 Host Connection 提供只读调度清单。Cordis 进程内调用通过 `TaskSchedulerService` 共用现有存储。调度执行、提醒归属和持久记录继续使用原有机制。

其他 Cordis 服务保留进程内方法，不发布 Typert Remote 贡献项。Agent 和 Session 注册表移除用于传输的查询入口。预设、模型发现与子代理控制的错误码和结构化详情由各自所属包维护。

Loader 和 Registry 包随应用的 Remote 提供方一并退役。生成器继续用于生成 Cordis 目录，其协议测试自行声明查询与 Context 键。

## 备选方案

保留 Remote 端点会继续生成一套只有已退役浏览器装配使用的接口。现有 Native 入口及其测试继续覆盖随附接口。

## 影响

Settings 和 Plugin Inventory 控制器及 Remote 测试替身退出发布集合。调度器发布其 Native 入口和 Cordis 进程内入口。现有 Native Host、浏览器和调度测试覆盖受支持的路径。
