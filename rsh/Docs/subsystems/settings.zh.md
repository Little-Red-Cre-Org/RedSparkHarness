# 用户设置

[English](settings.md) | 中文

[dsh-settings](../../Modules/Official/settings/settings) 按命名空间管理一份用户文档。解析顺序为 schema 默认值、安装项的组合配置和用户分节。[dsh-settings-file](../../Modules/Official/settings/settings-file) 保存原始文档并重新读取外部编辑。Consumer 通过 [Native Settings](../../Core/settings/settings-definition/src/native.ts) 注册解析器、读取已接受的值并观察变更。

## 原生 Host

[Native Settings 声明](../../Core/settings/settings-definition/src/native.ts) 定义了由 [dsh-settings](../../Modules/Official/settings/settings/src/native.ts) Provider 实现的 `NativeSettingsService`。Provider 加载文档后提供 `NativeSettings.register(namespace, base, resolve, validateWrite, presentation)`。返回的 owner scope 读取深冻结值，只合并或替换自己的原始用户分节，支持可选的预期 revision，监听有效的解析值变化，并在释放时注销。原生 watcher 回调按各自的提交顺序串行执行；同步抛错和异步拒绝都会记入日志。释放 watcher 会跳过排队中的调用，Host 卸载会等待已开始的回调。[文件 Provider](../../Modules/Official/settings/settings-file/src/native.ts) 在跨进程锁下读写同一份 YAML/JSON 文档；`llm-pi-ai` 在下一次模型请求消费其 namespace。

原生配置界面通过 `presentation` 选择性公开注册项。`describe()` 只返回带 presentation metadata 的活动注册；descriptor 包含序列化 schema、脱敏后的解析值/base/user、机密路径及其存在状态、当前凭据引用、生效时机和用户分节 revision。`mutate(namespace, ops, expectedRevision)` 在一次 revision 检查提交中按路径编辑用户分节。调用方必须发送路径修改，不能从脱敏视图重建整个分节。只要 owner validator 通过，Service 允许对非机密数组字段的父路径执行整体 `set`，因此可替换为长度或顺序不同的数组。沿数组索引下钻时只能使用现有索引；不能创建空位，也不能 `unset` 删除数组项。Service 会拒绝触及 schema 声明机密字段的修改，也会拒绝替换包含机密字段的祖先。单独作为页面策略，JSON 编辑器会拒绝数组扩缩或行重排；只有数组长度和行顺序不变时才生成路径修改。

```ts type-equiv
/** When a namespace's changes take effect for its owner. */
type SettingsApplies = 'live' | 'restart'
```

```ts type-equiv
/** Raw per-namespace overrides in the Settings document. */
type NativeSettingsSection = Record<string, unknown>
```

```ts type-equiv
/** Storage commits a complete document against its latest durable revision. */
interface NativeSettingsStorage {
  /** Read the complete persisted settings document. @returns the stored raw sections. */
  load(): Promise<NativeSettingsSection>
  /**
   * Commit a document update against the latest persisted version.
   * @param update - transforms the latest raw document.
   * @returns the committed raw document.
   */
  persist(update: (document: NativeSettingsSection) => NativeSettingsSection): Promise<NativeSettingsSection>
  /** Local document a user may open in a text editor; absent when storage has no such file. */
  readonly documentPath?: string
}
```

```ts type-equiv
/** Optional metadata needed before a registration is exposed to Native UI. */
interface NativeSettingsPresentation {
  /** Live schema whose JSON and role metadata describe this registration. */
  readonly schema: { toJSON(): unknown }
  /** When the owner applies changes; defaults to `live`. */
  readonly applies?: SettingsApplies
}
```

```ts type-equiv
/** One redacted registration exposed to a Native settings page. */
interface NativeSettingsDescriptor {
  /** Owning Settings namespace. */
  readonly namespace: string
  /** Serialized schema without defaults. */
  readonly schema: unknown
  /** Redacted resolved values. */
  readonly value: unknown
  /** Redacted composition base. */
  readonly base: unknown
  /** Redacted stored user overrides. */
  readonly user: unknown
  /** When the owner applies changes. */
  readonly applies: SettingsApplies
  /** Secret paths and whether each hidden value is currently present. */
  readonly secrets: readonly { readonly path: string[]; readonly set: boolean }[]
  /** Active credential references. */
  readonly credentialRefs: readonly string[]
  /** Revision of the stored user section. */
  readonly revision: number
}
```

```ts type-equiv
/** One path-addressed change to a registered namespace's raw user section. */
type NativeSettingsPathOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] }
```

```ts type-equiv
/** Resolved namespace owner with writes restricted to its raw user section. */
interface NativeSettingsScope<T> {
  /** Read the current resolved namespace value. @returns the frozen value. */
  get(): T
  /** Current persisted revision of this namespace's user section. */
  readonly revision: number
  /**
   * Merge changes into this namespace's user section.
   * @param patch - raw user-section fields to merge.
   * @param expectedRevision - required current revision.
   * @returns a promise settled after persistence and resolved-value publication.
   *   Watcher callbacks run asynchronously and are drained at service disposal.
   */
  update(patch: NativeSettingsSection, expectedRevision?: number): Promise<void>
  /**
   * Replace this namespace's user section.
   * @param section - complete raw user section.
   * @param expectedRevision - required current revision.
   * @returns a promise settled after persistence and resolved-value publication.
   *   Watcher callbacks run asynchronously and are drained at service disposal.
   */
  replace(section: NativeSettingsSection, expectedRevision?: number): Promise<void>
  /**
   * Observe committed resolved values serially in commit order. The disposer
   * prevents queued callbacks from starting; a started callback settles
   * normally, and service disposal waits for started callbacks to finish.
   * @param callback - receives the next and previous resolved values.
   * @returns a disposer that stops queued and future callbacks from starting.
   */
  watch(callback: (next: T, previous: T) => void | Promise<void>): () => void
  /** Stop observing and release this registered namespace. */
  dispose(): void
}
```

```ts type-equiv
/** State service implemented by the selected Native Settings Provider. */
interface NativeSettingsService {
  /**
   * Load persisted state before namespace owners register.
   * @returns a promise settled when the document is ready.
   */
  start(): Promise<void>
  /**
   * Register one namespace owner.
   * @param namespace - lowercase namespace identifier.
   * @param base - composition values beneath stored user overrides.
   * @param resolve - validates and resolves the effective section.
   * @param validateWrite - optionally rejects a candidate before persistence.
   * @param presentation - metadata required for Native UI exposure.
   * @returns an owner scope for reads, updates, observation, and disposal.
   */
  register<const Namespace extends string, T>(
    namespace: Namespace & SettingsNamespaceInput<Namespace>,
    base: NativeSettingsSection,
    resolve: (value: NativeSettingsSection) => T,
    validateWrite?: (next: T, previous: T) => void,
    presentation?: NativeSettingsPresentation,
  ): NativeSettingsScope<T>
  /** Describe registrations exposed to Native configuration surfaces. @returns redacted descriptors. */
  describe(): NativeSettingsDescriptor[]
  /** Local settings document the Host may open for editing; absent when storage has none. */
  readonly documentPath?: string | undefined
  /**
   * Apply ordered path edits to a namespace's raw user section.
   * @param namespace - namespace to edit.
   * @param ops - ordered path operations.
   * @param expectedRevision - required current revision.
   * @returns a promise settled after persistence and resolved-value publication.
   *   Watcher callbacks run asynchronously and are drained at service disposal.
   */
  mutate<const Namespace extends string>(
    namespace: Namespace & SettingsNamespaceInput<Namespace>,
    ops: readonly NativeSettingsPathOp[], expectedRevision: number,
  ): Promise<void>
  /** Reload the stored document and publish valid resolved changes. @returns a promise settled after all work completes. */
  reload(): Promise<void>
  /** Drain writes and observers before releasing the service. @returns a promise settled after disposal. */
  dispose(): Promise<void>
}
```

## 标识

namespace 命名用户文档中一个归插件所有的分节。brand 防止调用方将设置 namespace 与在包或进程之间传递的其他 id 混用；构造时校验小写 kebab-case 语法。API 的字面量参数在编译期按此语法检查；动态字符串和带品牌的 namespace id 仍可使用。

```ts type-equiv
/** Nominal id of one registered settings namespace. */
type SettingsNamespace = Branded<'SettingsNamespace'>
```

## 变更提交

所有者通过 `scope.watch()` 观察有效的解析值变更。已注册的原始分节发生变化时，服务发布 `settings/document-updated`，载荷为命名空间和新版本号。即使解析值相等，该事件也会发出，因为配置界面需要刷新保存的覆盖项。无效的外部编辑保留该命名空间上次接受的分节和解析值。

## 浏览器账号授权

`AuthorizationEntryView` 将已启用流程的身份和方法与凭据元数据合并，不包含凭据载荷。`AuthorizationFrame` 承载 started、notice、prompt 或 settled 事件。带品牌的 `AuthorizationAttemptId` 和 `AuthorizationPromptId` 标识实时尝试与待回答问题；它们只存在于进程内，不是持久化 Session id。settings controller 的 `authorizationKeys` 决定浏览器可以列出和启动哪些已注册流程。关闭发起方事件流是浏览器唯一的取消路径；该操作会撤回本次尝试，并在清理完成前释放待回答问题。提供方失败只暴露固定安全文案和白名单授权错误码，原始 cause 保留在 Host。

## 原生文档操作

`SettingsDocumentOpenValue` 确认 `settings/openSettingsDocument` 已准备好 provider 持有的文档，并将其交给原生文本编辑器。`AgentPresetDirectoryOpenValue` 报告已完成的原生交接，或在桌面打开不可用时返回解析后的用户 preset 目录。两项操作都不接受由浏览器选择的 Host 路径。
