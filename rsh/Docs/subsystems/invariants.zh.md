# 运行时不变式

[English](invariants.md) | 中文

[Native 不变式注册表](../../Core/runtime-diagnostics/invariants/README.zh.md)接纳具名包检查，并持有其订阅与释放回调。每个伴随模块导出 `registerInvariant`，以所属包名注册。注册表支持包允许列表和阻止列表。
