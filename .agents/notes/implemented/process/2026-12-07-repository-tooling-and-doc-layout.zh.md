# Agent Note: 按职责组织仓库工具

Status: implemented

[English](2026-12-07-repository-tooling-and-doc-layout.md) | 中文

## 问题

构建工具、验证命令、夹具工具和文档生成器共用扁平的脚本目录。难以仅凭路径区分生成的参考文档和可编辑文档。

## 决策

在 [RSH Scripts](../../../../rsh/Scripts) 下按职责组织脚本，将共享源码放在 `shared/` 下，并在 [config/vitest](../../../../config/vitest) 集中存放可复用的 Vitest 配置。仓库根目录的包脚本仍是调用入口。双语配对合并驱动的 shell 入口保留在 Git 配置所指向的路径。

从[生成文档目录](../../../../rsh/Docs/generated)发布生成的参考文档。生成器同时负责最终输出路径和依赖该路径的相对链接。[生产源码导入图](../../../../rsh/Scripts/verify/verify-source-import-graph.ts)是维护中的包归属清单；它不声明[归档的兼容性清单](../../archived/architecture/2026-10-01-cordis-compatibility-inventory.md)所记录的旧版 Loader 或 HMR 覆盖。

## 考虑过的替代方案

**保留扁平的脚本目录：** 这样现有内部路径可保持不变，但命令所有者、共享工具和测试夹具仍然混在一起。

## 后果

直接调用内部脚本的使用方必须使用新位置。CI、钩子、包脚本和编译配置必须同步解析这些位置。这一布局不改变公共运行时或已录制 Session 的格式。
