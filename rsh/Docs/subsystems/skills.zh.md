# Skills

[English](skills.md) | 中文

Native `skills` 服务合并本地、打包和运行时提供的 Skill。[dsh-skill](../../Modules/Official/skill/skill/README.zh.md) 管理注册表，[dsh-skill-filesystem](../../Modules/Official/skill/skill-filesystem/README.zh.md) 扫描本地目录，[dsh-tool-skill](../../Modules/Official/skill/tool-skill/README.zh.md) 记录会话目录并注册面向模型的加载工具。

源码见 [Native 注册表](../../Modules/Official/skill/skill/src/native.ts)、[文件系统提供方](../../Modules/Official/skill/skill-filesystem/src/native.ts)和 [Skill 工具](../../Modules/Official/skill/tool-skill/src/native.ts)。

## 提供方注册表

`skills` 组合本地、内嵌、远程或其他提供方。注册是同步的；远程初始化与发现属于 `list()` 的 await 阶段。提供方对象、选项与候选项以只读方式借用，语义字段会被校验。

注册表读取所选 Agent 作用域及其祖先中的注册。名称相同时，最近一层优先。同一层内按 rank 和注册顺序选取。目录缓存使用作用域及工作目录作为键。

在单层内，重名项依次按 rank、提供方顺序和本地顺序确定优先级；摘要按名称排序。提供方的 `list()` 被拒绝时，系统会记录日志，并从不完整观测中省略该提供方的结果；显式的不完整观测会提供可用候选项，但不会使结果变得可缓存；格式错误的候选项快速失败。每个提供方工厂都会接收一项注册作用域内的控制能力；仅当该精确注册仍处于活动状态时，其 `invalidate()` 才会清除已完成目录；注册失败或 dispose（资源释放）时，其信号会中止。若提供方代次在发现进行期间发生变化，该发现会重试一次；若再次变化，则返回最新候选项，并将结果标为不完整且不予缓存。提供方和运行时变更会发出不带过滤条件的 `skills/change` 失效事件；该事件不携带 diff，因此消费方会使用自身的查找选项重新获取 `snapshot()`。

`SkillProvider.list()` 返回的数组是完整发现的简写形式。`SkillProviderObservation` 允许提供方公开仍可直接加载的候选项，同时报告该观测不具权威性。

```ts type-equiv
/** Provider candidates plus whether the current discovery is authoritative. */
interface SkillProviderObservation {
  /** Candidates available from the current provider discovery. */
  readonly candidates: readonly SkillCandidate[]
  /** Whether discovery completed and these candidates may be cached. */
  readonly complete: boolean
}
```

```ts type-equiv
/** Provider interface for one source of skills, such as local directories or a remote registry. */
interface SkillProvider {
  /** Unique provider name in the registry. */
  readonly name: string
  /**
   * Discover candidates on demand. Registration is synchronous; defer asynchronous initialization,
   * authentication, and discovery until this method is awaited by the registry.
   * Stop promptly when `options.signal` is aborted. Returning an array asserts that discovery is
   * complete; return an observation with `complete: false` whenever a required source could not be
   * fully read.
   * @param options - lookup options; `cwd` selects workspace-sensitive skills and `signal` cancels work.
   * @returns candidates or an explicit completeness observation.
   */
  readonly list: (
    options: SkillLookupOptions,
  ) => Promise<
    readonly SkillCandidate[] | SkillProviderObservation
  >
  /** Load the winning candidate's full definition on demand.
   * @param candidate - the winning candidate originally returned by this provider.
   * @param options - lookup options.
   * @returns the full skill body, or `undefined` if it is no longer loadable.
   */
  readonly get: (candidate: SkillCandidate, options: SkillLookupOptions) => Promise<SkillDefinition | undefined>
}
```

```ts type-equiv
/** Registration-scoped lifecycle and invalidation capability borrowed by one provider. */
interface SkillProviderControl {
  /** Aborts if registration fails or when the exact provider registration is disposed. */
  readonly signal: AbortSignal
  /** Invalidates completed catalogs only while the exact registration remains active. */
  readonly invalidate: () => void
}
```

## Native Host 服务

`dsh-skill` 还会在 `skills` 键下提供 Native Host 服务。Native 提供方和运行时 skill 贡献按 `NativeScope` 注册；读取时选择一个 Agent scope，并包含其祖先中可见的条目。`NativeSkillLookupOptions` 在共享的 cwd 与取消选项上增加必需 scope。移除提供方会中止其注册信号，并等待该注册尚未完成的调用排空。

```ts type-equiv
/** Lookup context for one dynamic Agent scope. */
interface NativeSkillLookupOptions extends SkillLookupOptions {
  /** Agent scope whose local and ancestor skills are visible. */
  readonly scope: NativeScope
}
```

```ts type-equiv
/** Native skill catalog and provider registration service. */
interface NativeSkills {
  /**
   * Register one provider in a Native scope.
   * @param scope - registration scope within this Provider realm.
   * @param create - provider factory receiving its exact lifecycle and invalidation control.
   * @returns exact idempotent removal that aborts and drains this registration's provider work.
   */
  registerProvider(scope: NativeScope, create: (control: SkillProviderControl) => SkillProvider): () => Promise<void>
  /**
   * Register an in-memory skill in a Native scope.
   * @param scope - registration scope within this Provider realm.
   * @param skill - skill definition; omitted invocation permits both callers and an omitted provider becomes runtime.
   * @returns exact idempotent removal of this skill.
   */
  register(scope: NativeScope, skill: SkillRegistration): () => Promise<void>
  /**
   * List sorted invocation-neutral summaries from the selected scope ancestry.
   * @param options - dynamic scope, optional workspace root, and cancellation.
   * @returns the current winning summaries.
   */
  list(options: NativeSkillLookupOptions): Promise<SkillSummary[]>
  /**
   * Observe the winning catalog and whether every provider completed against a stable registry revision.
   * @param options - dynamic scope, optional workspace root, and cancellation.
   * @returns the current summaries and completeness state.
   */
  snapshot(options: NativeSkillLookupOptions): Promise<SkillCatalogSnapshot>
  /**
   * Load the winning definition for one skill name.
   * @param name - kebab-case skill name.
   * @param options - dynamic scope, optional workspace root, and cancellation.
   * @returns the full definition, or `undefined` when no provider owns the name.
   */
  get(name: string, options: NativeSkillLookupOptions): Promise<SkillDefinition | undefined>
  /** Close provider admission and drain outstanding list and get operations. @returns completion of registry disposal. */
  dispose(): Promise<void>
}
```

`dsh-tool-skill` 提供 `skillInvocations`，供 Native 手动 Skill 路由使用。仅当调用方传入选定 Program 的精确 `requestContexts` 注册表、消费方安装 scope 包含所选 Agent scope，且消费方的精确 request-context 注册在 Skill 解析前后仍是最近的可见胜者时，能力才会接受该查询；请求取消时查询会拒绝。

```ts type-equiv
/** Lookup request from a Program that can route a manual invocation. */
interface NativeSkillInvocationOptions {
  /** Dynamic Agent scope whose winning Skill body is requested. */
  readonly scope: NativeScope
  /** Session working directory used by the Skill provider. */
  readonly cwd?: string | undefined
  /** Program and request cancellation. */
  readonly signal: AbortSignal
  /** Exact request-context registry captured by the selected Program. */
  readonly requestContexts: NativeRequestContexts
}
```

```ts type-equiv
/** Native capability supplied by the installed manual Skill consumer. */
interface NativeSkillInvocations {
  /**
   * Check whether the installed manual consumer can load and durably prepare this user-invocable Skill.
   * @param name - exact Skill name from the slash command.
   * @param options - selected Agent scope, Session cwd, cancellation, and Program request-context registry.
   * @returns whether the live consumer and exact durable provider can consume this invocation.
   */
  canInvoke(name: string, options: NativeSkillInvocationOptions): Promise<boolean>
}
```

## 本地发现优先级

随附的本地提供方按 rank 顺序扫描各根目录：

| Rank | Source | Root |
|---|---|---|
| 100 | `project-rsh` | `<projectRoot>/.rsh/skills` |
| 200 | `project-agents` | `<projectRoot>/.agents/skills` |
| 300 | `custom` | `Config.customSkillDirs` |
| 400 | `user-rsh` | `<rshHome>/skills` |
| 500 | `user-agents` | `<agentsHome>/skills` |
| 600 | `bundled` | 配置了 `Config.bundledSkillDir` 时使用该目录 |

项目根是包含 `.git` 的最近祖先目录，找不到时使用当前工作目录。所选文件系统负责发现工作区目录和读取文件。用户 RSH 根会跳过 `.system` 子目录。部署可通过配置的 bundle 根目录或专用提供方添加打包 Skill。

随附的创造预设在 `creation` scope 上增加第二个文件系统提供方，且 `includeDefaultRoots` 为 false。Profile 展开时把它的 `bundledSkillDir` 设为已安装 `@redspark/rsh-agent-presets` 包内的 `presets/creation/skills`。standard scope 不包含该提供方。

`dsh-skill-badge` 在 `BUNDLED_SKILL_RANK` 注册一个不可变的打包候选项，通过 `resourceBase` 提供资源目录。可从 Native profile 中禁用或省略该条目。

Chokidar 会监视现有根目录中直属 bundle 和平铺条目的添加与移除，以及直属 skill 条目的变更。缺失的根目录会从最近的现有祖先开始，逐个跟踪缺失路径段，直至 Chokidar 可以附加。bundle 下的资源文件变更不属于目录变更。面向模型的 `write` 和 `edit` 观测会在目标路径与目录相关时同步使提供方目录失效，而宿主 watcher 覆盖 IDE、Git、shell 和外部进程产生的变更。watcher 失败会使当前观测不完整，但不会在直接加载时隐藏可读候选项；项目作用域 watcher 使用按配置设限的 LRU。

## skill 身份

skill 名称为 kebab-case（`^[a-z0-9]+(?:-[a-z0-9]+)*$`）。来源标签是面向提示的元数据，本身不决定优先级。本地提供方接受目录包（`<name>/SKILL.md`）和扁平 Markdown 文件（`<name>.md`）。嵌套递归的 `**/SKILL.md` 发现不受支持。

```ts type-equiv
/** Origin bucket for a skill contribution. */
type SkillSource = 'project-rsh' | 'project-agents' | 'runtime' | 'user-rsh' | 'user-agents' | 'custom' | 'bundled' | (string & {})
```

## 摘要、候选项与完整定义

`SkillSummary` 是注册表中与调用策略无关的摘要形状。消费方自行选择渲染哪些条目和字段；模型会话目录仅使用模型可调用 skill 的 `name` 和 `description`，从不使用正文或绝对文件路径。`SkillInvocationPolicy` 将两个独立调用控制规范化为正向布尔值，且每个已解析的摘要、候选项和定义都携带该策略，而不会把任意 frontmatter 纳入领域模型。

```ts type-equiv
/** Invocation controls shared by skill discovery consumers. */
interface SkillInvocationPolicy {
  /** Whether model-facing catalogs and loaders include this skill. */
  readonly modelInvocable: boolean
  /** Whether human-facing command catalogs and loaders include this skill. */
  readonly userInvocable: boolean
}
```

```ts type-equiv
/** Invocation-neutral skill metadata returned by a registry lookup. */
interface SkillSummary {
  /** Absolute instruction file path when supplied by the provider; absent for virtual skills. */
  readonly path?: string
  /** Kebab-case identifier used to address the skill. */
  readonly name: string
  /** Short routing description shown by discovery consumers. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Resolved model and user invocation controls. */
  readonly invocation: SkillInvocationPolicy
  /** Discovery source that produced this winning skill. */
  readonly source: SkillSource
  /** Provider that owns this skill body. */
  readonly provider: string
  /** Provider-specific base for relative resources. */
  readonly resourceBase?: SkillResourceBase
}
```

`skills.list()` 保留全部四种策略组合。`isModelInvocable(skill)` 和 `isUserInvocable(skill)` 分别读取对应的必填字段。仅供模型调用的 skill 设置 `{ modelInvocable: true, userInvocable: false }`，仅供用户调用的 skill 设置 `{ modelInvocable: false, userInvocable: true }`，两个字段均设为 `false` 后，该 skill 只能由受信的 `skills.get()` 调用方获取。本地提供方读取名称完全匹配的 kebab-case frontmatter 键 `disable-model-invocation` 和 `user-invocable`，将省略的字段默认为 `true`，并为每个解析出的 skill 生成这个规范化策略。

`SkillCatalogSnapshot` 用于区分已确定的不存在与提供方的瞬时失败或发现期间持续变化的目录。`skills` 包含该次观测中收集、排序且与调用策略无关的摘要；只有每个已注册提供方都在没有并发目录修订时完成发现，`complete` 才为 true。不完整快照不会缓存，因此每个消费方可以保留上一份经过自身过滤的可用目录并重试。

```ts type-equiv
/** One catalog observation plus whether discovery completed within a stable catalog revision. */
interface SkillCatalogSnapshot {
  /** Sorted invocation-neutral summaries collected in this observation. */
  readonly skills: SkillSummary[]
  /** Whether every registered provider completed without a concurrent catalog revision. */
  readonly complete: boolean
}
```

`SkillCandidate` 是提供方到注册表的形状。`locator` 是提供方的不透明状态；注册表只存储它并在调用获胜提供方的 `get()` 时传回。

```ts type-equiv
/** Provider catalog entry used by a registry to merge and later load skills. */
interface SkillCandidate extends SkillSummary {
  /** Lower ranks win duplicate skill names before provider registration order is considered. */
  readonly rank: number
  /** Opaque provider-owned handle passed back to `provider.get()`. */
  readonly locator: unknown
  /** Parsed optional metadata object from provider-specific skill frontmatter. */
  readonly metadata?: Readonly<Record<string, unknown>>
}
```

`SkillDefinition` 是 `skills.get()` 返回的完整解析结果，供 `skill` 工具使用。`resourceBase` 告知工具如何为本地、URL 或提供方管理的 skill 渲染相对资源引导。

```ts type-equiv
/** Optional provider-specific base used by loaded skill bodies to resolve relative resources. */
type SkillResourceBase =
  | { readonly kind: 'directory'; readonly path: string }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'opaque'; readonly description: string }
```

```ts type-equiv
/** Complete parsed skill definition, including the body loaded from a candidate. */
interface SkillDefinition extends SkillSummary {
  /** Markdown instruction body after any provider-specific metadata removal. */
  readonly content: string
  /** Parsed optional metadata object from frontmatter. */
  readonly metadata?: Readonly<Record<string, unknown>>
}
```

运行时 skill 输入可以省略调用控制和提供方标签。注册表会一次性补全这两项默认值，随后使用与提供方相同的完整定义形状和先到先得收集顺序。返回的 disposer 移除该贡献并使发现缓存失效。

```ts type-equiv
/** Runtime skill contribution accepted by a registry. */
type SkillRegistration = Omit<SkillDefinition, 'invocation' | 'provider'> & {
  /** Invocation controls; omission permits both model and user surfaces. */
  readonly invocation?: SkillInvocationPolicy
  /** Provider label; omission uses the registry-owned runtime provider. */
  readonly provider?: string
}
```

## 查找与配置

调用方通过 `NativeSkillLookupOptions` 传入 Agent 作用域、工作目录和可选中止信号。提供方的发现与加载使用同一个工作目录，并响应调用方取消或提供方卸载。缓存命中也会检查取消状态。

注册表不缓存完整定义。每次调用 `get()` 都会携所选候选项调用胜出提供方，因此本地提供方会重新读取当前正文。名称与该候选项不再匹配的定义会被拒绝，并使该提供方实例失效以便重新发现。

```ts type-equiv
/** Caller context used for cwd-sensitive and abortable provider work. */
interface SkillLookupOptions {
  /** Workspace selector for the current lookup. */
  readonly cwd?: string | undefined
  /** Abort discovery or loading work for the current caller. */
  readonly signal?: AbortSignal | undefined
}
```

注册表的 `collectCacheMaxEntries` 默认为 128，最小为 1。[文件系统提供方](../../Modules/Official/skill/skill-filesystem/README.zh.md)定义目录和监视配置，[工具包](../../Modules/Official/skill/tool-skill/README.zh.md)定义目录描述长度。

## 会话目录与工具约定

`dsh-tool-skill` 在首次完整观察到非空目录且 `skill` 工具可见时，写入持久化的用户角色 `<system-reminder>`。目录只显示排序后的名称及规范化、XML 转义后的描述。

请求上下文提供方根据请求捕获的确切工具注册判断可见性，并比较目录条目与适用会话历史中的最新 `skill-catalog`。目录变化会追加完整替换，所有条目消失时写入空目录。不完整的观察保留上一份视图。

面向模型的 `skill({ name })` 工具校验 kebab-case 名称，在与调用策略无关的目录中查找摘要，并在加载前通过 `isModelInvocable` 拒绝无权访问的 skill；随后它根据调用方 agent 的 cwd 重新读取完整定义，并在返回内容前再次检查策略。该工具将无法解析的 skill 报告为未知或已不可用，并返回包含 `<skill_content name="...">`、`<skill_resources>` 和 `<skill_instructions>` 的工具结果。`resourceBase` 仅按需解析显式引用的脚本、参考资料和资产；加载结果不枚举 skill 目录。因此，仅修改正文会改变后续工具调用，而不会生成目录消息或改写先前工具结果。

<a id="automatic-archify-invocation"></a>

## Archify 自动调用

[`@redspark/rsh-archify`](../../Modules/Official/skill/archify/README.zh.md)使用此消息来源标识直接用户请求触发的图表交付指令。

```ts type-equiv
/** Durable source for one host-selected Archify instruction injection. */
interface ArchifyAutoInvocationSource {
  readonly kind: 'archify-auto-invocation'
  /** The Skill body is injected as model instructions. */
  readonly form: 'instructions'
  /** The exact deterministic route that selected Archify. */
  readonly reason: 'diagram-delivery-request'
}
```

## 浏览器 Session 目录

`SkillListRequest` 通过 `sessionId` 指定一个 Session；`SkillListValue` 返回允许用户调用的条目，其中包含名称、描述、可选使用提示与模型调用可用性。`SessionSkillCatalog` 在不激活 Agent 的前提下读取 Session cwd 与记录的 preset。live Agent 可以提供其作用域 registry，冷 Session 则使用 preset 的 standing scope。
