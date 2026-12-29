# 开发指南

[English](development.md) | 中文

搭建教程引导新贡献者从准备前置条件开始，直到检出目录通过检查。后面的贡献者参考介绍仓库布局、日常工作流和 CI 组织方式。设计依据与实现细节属于链接的 Agent Note 和脚本。

<a id="setup-tutorial"></a>

## 搭建教程

<a id="prerequisites"></a>

### 前置条件

- Node.js `^22.19.0 || >=24.0.0`，以及含 Node-API 头文件的开发工具链。
- 使用 [`package.json`](../../package.json) 中 `packageManager` 指定的 pnpm 版本。
- Git 2.26 或更新版本，用于安装检出目录本地的 Git 钩子。
- Cargo、Rust 和目标平台的原生编译器。完整构建会编译回合控制器与系统插件。
- Windows 上需要 Python 来编译原生模块。
- PowerShell 脚本和 `pwsh` 工具测试需要 PowerShell 7。

### Windows 与 WSL 2

在 Windows 上，可以使用原生工具开发，也可以通过 WSL 2 使用 Linux 环境。WSL 2 既可用于验证 Linux 行为，也可在原生依赖编译或文件系统权限阻碍 Windows 开发时提供使用 Linux 工具链的途径。每种环境都需要准备相应的运行时、编译工具和权限；WSL 是可选项。

将检出目录、已安装的依赖和工具链放在同一操作系统环境中。使用 WSL 2 时，将检出目录放在 Linux 文件系统中；使用 Windows 原生工具时，则使用 Windows 文件系统。跨两种文件系统访问会给 Git、依赖安装和构建等 I/O 密集型操作增加开销。参见微软的[文件存储与性能指南](https://learn.microsoft.com/en-us/windows/wsl/filesystems#file-storage-and-performance-across-file-systems)。

在每种环境中分别安装依赖，因为不同操作系统使用的原生二进制和链接可能不同。测试结果适用于执行测试的环境；Windows 特有行为仍需在原生 Windows 上验证。

### 首次搭建

在仓库根目录安装依赖：

```sh
pnpm install
```

首次构建前请运行工具链诊断。它检查 Node 与 pnpm 声明、PATH 解析、Rust 工具，以及仓库脚本使用的平台工具：

```sh
pnpm run doctor
```

安装过程还会通过 `rsh/Scripts/install-lefthook.mjs` 配置 worktree 本地的 Lefthook 钩子和 `dsh-translation-pairing` Git 合并驱动。[worktree 本地钩子 Agent Note](../../.agents/notes/implemented/process/2026-07-27-worktree-local-lefthook.zh.md) 负责钩子路径的安全约定；[自动配对合并 Agent Note](../../.agents/notes/implemented/process/2026-08-08-automatic-translation-pairing-merges.zh.md) 负责合并驱动。

如果依赖是从缓存恢复或 `postinstall` 被跳过而导致任一集成缺失，请手动安装：

```sh
node rsh/Scripts/install-lefthook.mjs
```

如果包装脚本拒绝现有 Git 配置或报告陈旧锁，请遵循其诊断和所链接的 Agent Note，不要凭猜测编辑 worktree 元数据。移动检出目录后，请重新运行包装脚本以重新生成自有路径。

新克隆后请先运行一次类型检查：

```sh
pnpm run typecheck
```

`pnpm run typecheck` 成功退出即表示搭建完成。

### 命名约定

产品名使用 `RedSpark Harness`，简称使用 `RSH`。npm 包使用 `@redspark/rsh-*` 作用域；CLI 包为 `@redspark/rsh`，受支持的命令为 `dsh`。Native profile 使用 CLI profile loader 声明的 `native-*` 名称，产品环境变量使用 `RSH_` 前缀。未来若迁移 CLI 或配置键，必须单独定义兼容窗口和退出条件。

## 贡献者参考

<a id="typescript-project-layout"></a>

### TypeScript 项目布局

仓库使用相互隔离的 Host 与 Client aggregate。每个包登记在其运行端的 aggregate 中。两个 aggregate 都引用的共享项目分别在两端进行类型检查。

| 文件 | 角色 | 是否构成 program？ |
|---|---|---|
| `tsconfig.json` | solution 根配置，引用 Host 与 Client 集合项目。 | 否 |
| `tsconfig.host.json` | Node Host 包、相关测试与仓库脚本。 | 是 |
| `tsconfig.client.json` | Web Client 包、浏览器应用及相关测试。 | 是 |
| `tsconfig.base.json` | 公用编译选项和供静态检查、测试与 tsx 使用的源码路径映射。 | 否 |
| `tsconfig.base.client.json` | 含 JSX 和 DOM 类型的浏览器编译环境。 | 否 |

创建仓库范围 `ts.Program` 时，按运行端选择 Host 或 Client 配置。保持 `tsconfig.base.json` 无 `include` 或 `files`，以便源码路径映射适用于各处的导入。双端包用根 solution 引用各端的 leaf 配置。聚合项目与直接消费方均引用对应端的 leaf。[会话归档导出](../Programs/Web/api/session-log-export/README.zh.md)展示这种拆分。

`pnpm run typecheck` 依次运行两端的 TypeScript 检查。[`pnpm run build`](../Scripts/build.ts) 准备原生插件、编译并打包 Host 和 Client，然后生成 Web 资源。发布打包与基于产物的 Web 测试用构建记录校验 Client 产物。[桌面启动与打包](../Programs/Desktop/README.zh.md)和 [Web 开发入口](../../README.zh.md#development)各自使用这些构建产物。

静态检查与源码测试通过 `paths` 解析到 `src`。消费 `lib/` 的检查显式声明构建依赖，例如校验已发布入口及 NodeNext 声明的 `pnpm run hygiene`。

Web 功能由对应的 Host 模块负责请求解析和权限校验。Client 通过 Connection 调用同一 Host。[Web API 传输](api-gateway.zh.md)列出路由和流的归属。

### 环境变量

真实的 DeepSeek 适配器和需要密钥的 agent 演示从环境变量或仓库根目录一个被 gitignore 的 `.env` 文件读取凭证：

```sh
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_BASE_URL=https://... # optional
```

`DEEPSEEK_BASE_URL` 可选，默认为公开 API。请勿提交真实凭证。未设置 `DEEPSEEK_API_KEY` 时，真实 API 的 e2e 套件会自动跳过。

### Git 集成

当两种语言的文件都使用 Git 默认文本策略且能干净合并时，配对合并驱动会根据已确认的祖先、当前和另一侧的配对文档 blob，推导出发生冲突的 `.i18n.yaml` 记录。配对文档发生冲突、存在非文本合并配置或记录无效时，它会拒绝处理并保留冲突；如果合并已经因冲突而停止，请运行 `pnpm run resolve-translation-pairing-conflicts`，该命令会暂存每份可安全生成的配对记录；如果其他配对冲突仍需手工处理，则以非零状态退出。[双语文档约定](i18n/README.zh.md#the-pairing-contract)列出该驱动接受的确切文件和状态。

安装脚本在发布 worktree 配置前，会探测确切的 Node/tsx 驱动入口点。如果该运行时之后变得不可用，不依赖 Node 的启动器会写入 Git 的普通文本合并结果、让伴随文件保持未解决状态，并打印恢复路径；请恢复依赖后运行 `pnpm run resolve-translation-pairing-conflicts`，或运行 `git merge --abort`。如果 `pre-merge-commit` 拒绝原本能干净完成的合并，Git 会把完整结果留在暂存区但不创建提交；请修复失败后运行 `git commit`，或中止合并。确切的索引与 `MERGE_HEAD` 状态由[自动配对合并 Agent Note](../../.agents/notes/implemented/process/2026-08-08-automatic-translation-pairing-merges.zh.md#failure-contract)负责记录。

lefthook 在 `lefthook.yml` 中配置，作为快速的本地检查点：

- `pre-commit` 对照暂存的配对文档 blob 校验暂存的配对记录，使用不加载项目的 `.oxlintrc.staged.json` 配置验证暂存文件，并通过一次有界重试应用 Oxlint 修复，在暂存文件属于 `THIRD_PARTY_NOTICES.md` 的输入时重新生成该文件，然后检查暂存 diff 中的空白错误，并运行 vendor manifest（元数据清单）守卫；
- `pre-merge-commit` 在 Git 创建自动合并提交前执行同样以索引为准的配对检查；
- `pre-push` 运行 `pnpm run typecheck`，检查 Host 与 Client 项目。

vendor manifest 守卫检查 `rsh/Core/vendor/*/src` 下的改动是否连同对应的 `rsh/Core/vendor/README.md` manifest 更新一起暂存。请在编辑 vendor 代码前先阅读 `rsh/Core/vendor/README.md`。

除限定范围的暂存记录校验外，这些钩子有意不运行测试、快照、文档检查、构建或 `hygiene`。贡献者只运行一次[与改动行为相关的检查](../../AGENTS.md#run-relevant-checks-locally)；必需的 `SPH` 与 `SPH packed` 检查覆盖当前 Linux 和 Windows 拉取请求基线。

贡献者可以选择运行 `pnpm run check:all`，执行全面的本地门禁集。该命令独立于 Git 钩子，也不是对 agent 的指令。

### CI 门禁

[GitHub 工作流](../../.github/workflows/)定义平台、触发条件和检查项。构建产物由对应的 CI 任务准备，门禁命令由 [`rsh/Scripts/run-gates.ts`](../Scripts/run-gates.ts) 汇总。按[测试策略](testing.zh.md)选择本地检查。

### 日常命令

根目录的[贡献者说明](../../AGENTS.md#commands)概述常用命令，[`package.json`](../../package.json) 与 [rsh/Scripts/run-gates.ts](../Scripts/run-gates.ts) 则负责当前脚本和门禁清单。请选择覆盖变更表面的最小检查集。文档变更使用 `pnpm run doc-sync`；包公开行为变更还需更新所属 README 或 JSDoc，而基于构建产物的检查需要先运行 `pnpm run build`。

要为分支获取聚焦反馈，可让 change-scope 推荐本地检查：

```sh
pnpm run check:scope -- --base origin/main
```

推荐结果只是快速起点，不能替代必需 CI。纯文档变更可先运行 `pnpm run test:docs`；完整 `pnpm run doc-sync` 仍是仓库文档门禁。

### TODO 标记

请使用以下三种注释标签之一标记代码中的已知问题，按紧急程度排序：

- `FIXME`：应当阻塞新版本发布的问题。除非评审者明确同意该更改可以合并，否则发布版本不应包含未解决的 `FIXME`；
- `TODO`：应当尽快修复的问题，等资源到位即可处理；
- `XXX`：也许某天会修复的问题，优先级最低，不作承诺。

请选择与紧急程度匹配的标签，让浏览代码的人一眼分清「发布阻塞」和「有空再说」。

<a id="documenting-types-verbatim-ts-type-equiv"></a>

### 逐字记录类型定义（`ts type-equiv`）

[子系统](subsystems/README.zh.md)页面会把与源码等价的声明及其原始 JSDoc 一并粘贴，让读者看到确切类型定义和源码约定。为防止粘贴内容在源码变化时漂移，请将其围栏为 ` ```ts type-equiv `（而不是 ` ```ts `），并在 `rsh/Scripts/gen/type-equiv.manifest.json` 中登记它镜像的源文件和符号：

```json
{ "doc": "rsh/Docs/subsystems/session.md", "symbol": "SessionEvent", "source": "rsh/Engine/core/session/src/types.ts" }
```

`pnpm run verify-type-equiv`（`doc-sync` 的一环）随后通过 TypeScript 解析器从源码提取该符号的声明及其附带的 JSDoc，并断言代码块同时匹配两者。对于不应把实现体写进目录的类，请使用 ` ```ts public-api ` 并设置 `"projection": "public-api"`；门禁检查的投影会保留公共字段、构造函数、访问器、方法以及类和成员的原始 JSDoc，同时省略实现体和私有或受保护成员。比对会忽略空白和非 JSDoc 注释，但要求保留每条原始 JSDoc（包括成员文档），让读者同时看到源码约定和确切类型定义。该门禁按文档、符号和投影，在主块与 manifest 条目之间强制 1:1 对应；只有当配对 `.zh.md` 块的完整受跟踪围栏序列与其无后缀兄弟文件按字节一致且顺序相同时，才会复用后者的条目。`doc-typecheck` 对可编译围栏应用同一派生规则，同时跳过两种源码等价围栏的编译，并将其排除在 opt-out 比例的计算之外。当你改动一个已记录的类型声明或其 JSDoc 时，门禁会失败直到你更新粘贴内容；当你增删一个主块时，请在同一个变更里更新 manifest。
