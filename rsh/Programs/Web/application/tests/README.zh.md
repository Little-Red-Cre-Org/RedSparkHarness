# rsh/Programs/Web/application 浏览器 e2e

[English](README.md) | 中文

Native 浏览器测试使用临时 Harness 主目录来启动构建好的 CLI，由 Chromium 访问其回环监听器。[`native-scaffold.ts`](native-scaffold.ts) 负责启动和关闭 Host，[`scaffold.ts`](scaffold.ts) 提供记录会话和 ARIA golden 的辅助函数。[Native 迁移 Agent Note](../../../../../.agents/notes/proposed/architecture/2026-11-24-native-web-scaffold-and-scenario-migration.zh.md) 记录覆盖范围的变动。

## 完成状态观察

依赖状态的用例使用 Workspace、接纳、附件和模型流屏障，区分可见中间状态与已完成操作。详情关闭等待框架过渡结束；归档验证为 seed Session 设置显式标题，并跨重载跟踪该身份。参见 [CI fixture 同步决策](../../../../../.agents/notes/implemented/testing/2026-09-08-ci-completion-observations.zh.md)。

原生页面测试覆盖 Host 注入缺失、模块加载进度、启动取消、pagehide 清理以及构建后的 `native.html` 入口。Desktop Host 单元测试验证 profile 校验、已安装包解析、单图打包、Cordis 拒绝、启动数据注入和原生资源路由。生产浏览器冒烟仍使用合成的 Host 路由 renderer bundle，因此它验证无 Cordis 启动页、浏览器交接与生命周期，不启动 Desktop Host 进程本身。

## 这些是 Host 面的测试

浏览器驱动在根 `tsconfig.host.json` 中做类型检查。它们在 Node 中运行并启动 Host 进程，再通过 Playwright 驱动客户端。兼容层的两端在相同的键上以不同服务合并 Cordis `Context`，因此 Host 与 Client 的项目图需要分开。

## 不要在此 import `@redspark/rsh-client-*`

导入 Client 包会把它的 TypeScript 项目及其引用带入 Host 构建。脚手架使用 Native 传输和 Host API，分别编译两个入口。

Native 断言应基于公开的浏览器输出和协议数据。

没有任何机制强制这条规则；靠 review 守住它。
