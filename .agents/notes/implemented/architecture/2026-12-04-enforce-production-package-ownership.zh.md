# Agent Note：执行生产源码包归属规则

状态：已实现

[English](2026-12-04-enforce-production-package-ownership.md) | 中文

## 问题

包目录和安装清单描述的关系与编入 Host 和 Client 的源码导入不同。只检查清单，会漏掉混合包中指向实际 Provider 的导入、未声明的工作区导入，以及仅声明为开发依赖的 Engine 导入。

## 决策

[源码导入检查](../../../../rsh/Scripts/verify/verify-source-import-graph.ts) 在所属 TypeScript 项目中解析导入，检查生产源码的工作区依赖声明与归属。清单和源码共用包规则。Engine 使用 Module 的 Definition。混合 Module 发布明确的 Definition 子路径，通过 `dsh.runtime.definitionExports` 声明。源码导入使用这些确切的公开入口。

Workspace 注册表与 Session 沙箱策略的契约归各自的 Definition。Web API 负责 [Session ZIP 包](../../../../rsh/Programs/Web/api/session-log-export/README.zh.md)，其安装会注册经过认证的路由和浏览器命令。Web Host 与浏览器代码共用指定的协议导出。Connection 包的独立编译面将服务器实现放在 `src/host/`，浏览器实现放在 `src/client/`。

## 考虑过的替代方案

**只检查目录顺序。** 较底层的调用方可以合法使用 Module 的 Definition。包角色和公开子路径表达这一差别。

**依赖清单图。** TypeScript 别名、类型导入和重新导出会引入仅靠清单无法校验的依赖边。

## 结果

CI 检查生产源码归属。覆盖范围更广的审计仍可检查测试与工具源码，包括需要 Vite 解析的引用。[共享实例图](../../../../rsh/Docs/generated/module-graph.zh.md) 描绘 peer 依赖。[运行时分层提案](../../proposed/architecture/2026-09-21-rsh-runtime-layers-and-cordis-adaptation.zh.md) 保留角色和层级设计的起因。
