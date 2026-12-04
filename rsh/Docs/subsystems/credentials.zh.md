# 用户凭据

[English](credentials.md) | 中文

[dsh-credentials](../../Modules/Official/credentials/credentials) 的凭据 seam 把机密挡在配置之外：settings 分节与 `cordis.yml` 条目携带的是*引用*（环境变量名），值归 [dsh-credentials-local](../../Modules/Official/credentials/credentials-local) 这类提供方所有，消费方每个操作解析一次引用——LLM（大语言模型）适配器每次模型请求解析一次，因此轮换后的凭据无需任何重启即可作用于紧随其后的下一次请求。一条 seam 级规则约束每个提供方：空的存储值在任何地方都视为不存在。

来源：[`rsh/Modules/Official/credentials/credentials/src/native.ts`](../../Modules/Official/credentials/credentials/src/native.ts)

## 标识

引用以 POSIX 风格环境变量名命名一条凭据。brand 防止调用方将凭据引用与在包或进程之间传递的其他字符串混用；构造时校验 shell 标识符语法。

```ts type-equiv
/** Nominal reference to one credential: a POSIX-style environment-variable name. */
type CredentialRef = Branded<'CredentialRef'>
```

## 解析

`resolve(ref)` 返回值及提供该值的来源层（由提供方定义）；未配置期间返回 `undefined`。消费方在每个操作中重新解析，绝不跨操作缓存——这种按操作进行的读取正是热更新机制。

```ts type-equiv
/** A resolved secret and the provider-defined source that supplied it. */
interface NativeResolvedCredential {
  readonly value: string
  readonly source: string
}
```

## 描述

`describe(ref)` 在绝不暴露值的前提下回应配置界面：引用当前是否可解析、来自哪一层、`set` 当前能否成功。本地提供方把由当前进程环境供值的引用报告为 `writable: false`——那样的写入会表面成功而解析持续返回遮蔽值，因此 seam 直接拒绝，界面也得以提前把该引用渲染为只读。

```ts type-equiv
/**
 * Source and writability facts for one reference, safe for configuration UIs —
 * never the value. The view has no slot a value could ride in, which is what
 * lets the whole read half cross the Remote wire.
 */
interface CredentialInfo {
  /** Whether resolving the reference would currently return a value. */
  configured: boolean
  /** Source layer currently supplying the value; absent while unconfigured. */
  source?: string
  /** Whether the active provider can write this reference. */
  writable: boolean
}
```

## 已提交的变更

`credentials/reference-updated (ref)` 在提供方管理的来源发生已提交变更后发出——`set`、`unset` 或在存储中观察到的外部编辑。进程环境自身的变化不可观测，永不发出事件。消费方不需要该事件（它们按操作重新解析）；它服务于配置界面刷新「已配置」徽标。

## Native Host service

Native Host 消费方从按其 scope 选出的 `credentials` Provider 接收记录变更。`onRecordUpdated` 在 Provider 提交已更新快照后传递带品牌的 key；回调会同步调用，但返回的异步工作不会延迟凭据写入。disposer 会关闭新回调的准入并等待已开始的回调，因此消费方应通过 `context.effect` 注册它，并在回调之外调用。此 service 通知与下方的 Cordis 事件分开。

凭据提供方还按 `CredentialKey` 存储拥有者私有的 JSON 元数据。元数据不会解析为凭据、不会出现在 `listRecords` 中，也不会发出记录更新事件。提供方可以在同一把锁下协调旧记录与元数据，并且只有在验证元数据已持久化后才移除旧记录。

```ts type-equiv
/** Service implemented by a native credential Provider. */
interface NativeCredentials {
  resolve(ref: CredentialRef): Promise<NativeResolvedCredential | undefined>
  describe(ref: CredentialRef): Promise<CredentialInfo>
  set(ref: CredentialRef, value: string): Promise<void>
  unset(ref: CredentialRef): Promise<void>
  readRecord(key: CredentialKey): Promise<CredentialRecord | undefined>
  /**
   * Read owner-private JSON metadata kept outside enumerable credential records.
   * @param key - owner-scoped address.
   * @returns the JSON value, or `undefined` while absent.
   */
  readMetadata(key: CredentialKey): Promise<unknown>
  /**
   * Read-decide-replace owner-private JSON metadata under the Provider's write lock.
   * Returning `undefined` leaves the current value unchanged.
   * @param key - owner-scoped address.
   * @param mutate - decides the next JSON value from the current one.
   * @param options - `signal` is checked before mutation begins; once it begins the value is committed.
   * @returns the committed value, or the unchanged current value.
   */
  modifyMetadata(
    key: CredentialKey,
    mutate: (current: unknown) => Promise<unknown>,
    options?: NativeCredentialWriteOptions,
  ): Promise<unknown>
  /**
   * Reconcile a legacy record and metadata value under the shared file lock.
   * Metadata is written and read back before the legacy record is removed; the two writes are not
   * one atomic transaction.
   * @param key - address shared by the old record and new metadata value.
   * @param migrate - validates detached metadata and legacy values; sibling records are detached copies read from the same locked snapshot.
   * @param options - checked when its queued operation starts, before lock acquisition; aborting
   *   afterward does not stop migration.
   * @returns the verified metadata value.
   */
  migrateRecordToMetadata(
    key: CredentialKey,
    migrate: (
      current: unknown,
      legacy: CredentialRecord | undefined,
      readRecord: (key: CredentialKey) => CredentialRecord | undefined,
    ) => Promise<CredentialMetadataMigration>,
    options?: NativeCredentialWriteOptions,
  ): Promise<unknown>
  describeRecord(key: CredentialKey): Promise<NativeCredentialRecordInfo>
  listRecords(): Promise<readonly NativeCredentialRecordEntry[]>
  /**
   * Receive a committed record change from this selected Provider instance.
   * The Provider invokes the listener synchronously after a durable write or
   * removal, or after adopting an observed external change. Asynchronous
   * listener work does not delay the operation. Listener failures are logged
   * and contained; the disposer stops later delivery and drains admitted work.
   * @param listener - callback receiving the changed record address, never its payload.
   * @returns an idempotent disposer; call it outside the listener so it cannot await itself.
   */
  onRecordUpdated(listener: (key: CredentialKey) => void | Promise<void>): () => Promise<void>
  /**
   * Read-decide-replace one record under the Provider's write queue.
   * @param key - record address.
   * @param mutate - decides the next record from the current one; undefined keeps it.
   * @param options - `signal` is checked when the queued write starts, before
   *   reading; once `mutate` begins the write always commits. A queued write
   *   rejects with the signal's reason and writes nothing.
   * @returns the committed record, or the unchanged current one.
   */
  modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
    options?: NativeCredentialWriteOptions,
  ): Promise<CredentialRecord | undefined>
  /**
   * Remove one record under the Provider's write queue.
   * @param key - record address.
   * @param options - `signal` is checked inside the queue before the removal commits;
   *   `when` decides against the record as it stands inside the queue, so a later write is never removed.
   */
  deleteRecord(key: CredentialKey, options?: NativeCredentialDeleteOptions): Promise<void>
}
```

Source: [`rsh/Modules/Official/credentials/credentials/src/native.ts`](../../Modules/Official/credentials/credentials/src/native.ts)

## 授权尝试

[Native 授权 Provider](../../Modules/Official/credentials/authorization/README.zh.md)接纳交互式登录流程。每次尝试持有凭据键直到尝试及其写入结束。`authorization/settled` 携带键、结果和释放的尝试标识，供配置界面更新以及诊断检查使用。
