# 权限预设

[English](permission-presets.md) | 中文

权限预设将沙箱模式与审批策略组合成命名选项。Native Web 和命令服务使用同一套 Session 写入操作。选项表和当前值见[包说明](../../Modules/Official/interaction/permission-presets/README.zh.md)。

## 预设表

预设是一个表键，映射到一个沙箱／审批组合，外加可选的客户端展示信息；默认预设表自带 `workspace-write`（`workspace-write` + `ask`）和 `danger-full-access`（`danger-full-access` + `never`）。

```ts type-equiv
/** One sandbox/approval bundle and optional client presentation. */
interface PresetSpec {
  /** The `sandbox/mode` value the preset writes through. */
  sandbox: SandboxMode
  /** The `approval/policy` value the preset writes through. */
  approval: NativeApprovalPolicy
  /** The display label a client shows for this preset; the raw table key when omitted. */
  name?: string | null
  /** One user-facing sentence on what the value means; omitted when not configured. */
  description?: string | null
}
```

## 当前预设与派生的 `custom`

`controls(owner, signal)` 读取生效的两项策略，优先显示仍匹配的已记录预设。其次使用表中首个匹配项。没有匹配时才显示 `custom`。

```ts type-equiv
/** The select-option shape a presentation layer advertises for one preset (or for the derived `custom` state). */
interface PresetOption {
  /** Stable option value: the table key, or `custom`. */
  value: string
  /** The display label. */
  name: string
  /** One user-facing sentence on what the value means; omitted when not configured. */
  description?: string
}
```

## 切换权限

`apply(owner, name, signal)` 通过 Program 持有的根 Session 写入方原子接收选择记录和变动的策略事件，然后等待持久化。已完全匹配的选择不追加事件。沙箱与审批 Provider 分别执行其策略。

```ts type-equiv
/** A named sandbox-mode and approval-policy pair. */
type NativePermissionPresetSpec = Readonly<Omit<PresetSpec, 'name' | 'description'> & {
  name?: string | undefined
  description?: string | undefined
}>
```

```ts type-equiv
/** Program-owned validation and durable application of a configured preset. */
interface NativePermissionPresetOperations {
  /** @param owner - exact writable root Session. @param signal - read cancellation. @returns effective policy and configured choices. */
  controls(owner: NativeActiveSessionOwner, signal: AbortSignal): Promise<NativePermissionPresetControls>
  /** @param name - exact configured preset id. @returns detached immutable policy bundle. */
  resolve(name: string): Readonly<NativePermissionPresetSpec>
  /**
   * @param owner - exact writable root Session.
   * @param name - configured preset.
   * @param signal - effective maintenance cancellation.
   * @returns a promise fulfilled after the policy events are durable.
   */
  apply(owner: NativeActiveSessionOwner, name: string, signal: AbortSignal): Promise<void>
}
```
