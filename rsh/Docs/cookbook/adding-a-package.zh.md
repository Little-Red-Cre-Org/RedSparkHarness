# 实操手册：添加 workspace 包

[English](adding-a-package.md) | 中文

使用此清单添加工作区包。选择职责和编译目标相同的现有 Native 包作为参考。

## 1. 创建包

从[包目录](../../README.zh.md)中选择对应分组。Host 插件可参考 [Native Tools 清单](../../Engine/core/native-tools/package.json)，Client 插件可参考 [Web 渲染器清单](../../Programs/Web/client/ui-renderer/package.json)。包版本与工作区一致，使用 ESM，并按 `@redspark/rsh-<name>` 命名。导出、依赖与不变量接入见[包规则](../../AGENTS.md)。

Native 插件通过已发布入口导出 `plugin`，并声明与该入口一致的 `dsh.native` 元数据。Native 入口声明必需、可选和提供的服务。库声明供消费方导入的导出项。[Native 插件指南](../user/develop/basic/index.zh.md)演示安装与可撤销的注册。

跨包导入使用已发布的包名和子路径。包内源码导入使用显式 `.ts` 扩展名。发布文件应包含导出项所需的运行资源与声明文件。

## 2. 登记编译项目

| 文件 | 改动 |
|---|---|
| `tsconfig.base.json` | 如果现有工作区模式无法解析该包或子路径，添加源码别名。 |
| `tsconfig.host.json` 或 `tsconfig.client.json` | 引用对应运行端的 leaf 配置。双端包的 leaf 分别登记到对应集合项目。见 [TypeScript 项目布局](../development.zh.md#typescript-project-layout)。 |
| `package.json`、`pnpm-workspace.yaml` 与 `rsh/Scripts/shared/workspace-manifest-globs.ts` | 新分组超出现有目录覆盖范围时，补充发现规则。 |

Client leaf 项目使用 `tsconfig.base.client.json`。提供 Native Client 插件时，在 `dsh.native` 中选择 Client 目标。详见 [Client 编写规则](../../Programs/Web/client/AGENTS.md)。

<a id="name-the-role-that-exists"></a>

## 3. 命名包与服务

按调用方使用的职责命名。Registry 管理动态注册，Store 管理数据集，Controller 受理或协调特定领域的请求，Provider 实现能力。不同的 Host 与 Client 服务使用各自的名称。

Service Definition、Service Provider 与 Consumer 需要独立演进时再拆分。详见[能力接口](../capability-seams.zh.md)。

<a id="4-write-the-package-readme"></a>

## 4. 编写包 README

将包特有的服务 API、配置、事件、扩展点和设计说明放在前面。根据 [dsh-doc 元数据参考](../../../.agents/skills/dsh-doc/references/metadata-links-i18n.md#the-kind-system)中的四种 kind 标签——组、参考、库或 bundle——选择 frontmatter 的 `kind`，使其匹配包在仓库中的位置与入口形态；每个 kind 恰好对应一个 README 模板。limitations 部分记录持久的消费方缺口和本包拥有的非显而易见的维护者约束；日常清理事项留在源码 TODO 或 Agent Note 中。间接的 Model Experience 语句可以点名暴露本包贡献的消费方，但不重述该消费方的实现。包 README 以如下规范序列结尾：

````markdown
## Model Experience

### Request context and condition

#### What the model sees

The exact data-dependent fields, an anchored generated-catalog link, or an introduction to the verbatim literal below.

##### Verbatim text for this field, when needed

```markdown
Stable system-prompt prose of any length, or another long non-generated literal, copied exactly from source.
```

#### Token effect

Fixed, conditional, retained, replaced, capped, or zero-direct token effect.

#### KV Cache effect

Append-only, prefix-stable, replacing, or independent behavior, including the exact conditions that may invalidate reuse.

## Known Limitations and Deferred Work

- **Consumer-visible gap** — exact missing operation or case, its consequence, and any maintainer constraint.
````

根据实现填写 Model Experience。每个直接、条件、上限、生命周期或辅助的模型上下文条目使用一个 H3，包含上述三个有序 H4 字段，每个字段下有一个正文段落。引用包拥有的稳定文本：系统提示词放在引出它的字段下，用带标题的 H5 加 `markdown` 围栏表示，通常归入 `What the model sees`；其他短文本以命名占位符内联，其他长文本使用相同的嵌套形式。仅概述数据依赖或提供方拥有的文本。工具 schema 条目链接到生成的[工具目录](../generated/tool-catalog.zh.md)中对应的锚定章节，仅说明该处缺失的差异。当作用域可以隐藏 prompt 或 schema 其中之一而不影响另一个时，将二者分开。填写 `KV Cache effect` 时，应区分仅追加增长、稳定重复的前缀、替换既有请求 token 和独立模型请求，并列出会使缓存复用失效、且由本包拥有的变化。“不使缓存失效”仅表示本包保留了已有的可复用前缀；缓存是否可用以及何时淘汰不属于本包约定。[行文标准](../../../.agents/skills/dsh-prose-standard/SKILL.md)约束完整性与归属；验证器强制执行所需章节结构。

没有上下文效果或仅有消费方拥有路径的包使用 [`SENTENCE_MODEL_EXPERIENCE`](../../Scripts/verify/verify-package-readme-model-experience.ts) 中经过审计的 `None, as ` 或 `Indirectly, through ` 语句，随后添加 `KV Cache effect` H4 和一个非空正文段落；与模型无关的通用包可以改为加入 `NO_MODEL_EXPERIENCE_SECTION`。两种情况都不要展开为对另一个包工作的描述。limitations [allowlist](../../Scripts/verify/verify-package-readme-limitations.ts) 独立管理。[Model Experience Agent Note](../../../.agents/notes/implemented/process/2026-07-12-package-model-experience-contract.zh.md) 记录了设计动机。

## 5. 验证

```sh
pnpm install        # registers the workspace
pnpm run doc-sync
pnpm run constraints && pnpm run typecheck && pnpm run lint
pnpm run build && pnpm run hygiene
```

请遵循[仓库测试政策](../testing.zh.md)，执行新包所需的行为专项检查并达到相应覆盖率。
