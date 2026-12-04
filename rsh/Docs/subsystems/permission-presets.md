# Permission Presets

English | [中文](permission-presets.zh.md)

Permission presets bundle a sandbox mode and an approval policy under one name. Native Web and the command service use the same Session write operations. The [package reference](../../Modules/Official/interaction/permission-presets/README.md) describes the table and selection controls.

## The preset table

A preset is a table key mapping to one sandbox/approval bundle plus optional client presentation; the default table ships `workspace-write` (`workspace-write` + `ask`) and `danger-full-access` (`danger-full-access` + `never`).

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

## Current preset and derived custom value

`controls(owner, signal)` reads the effective policy pair. A recorded preset is preferred when it still matches, followed by the first match in the installed table. An unmatched pair displays `custom`.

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

## Switching permissions

`apply(owner, name, signal)` admits the selection and changed policy facts as one batch through the Program’s root Session writer, then waits for durability. Re-selecting a fully recorded match appends nothing. The sandbox and approval Providers enforce their respective settings.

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
