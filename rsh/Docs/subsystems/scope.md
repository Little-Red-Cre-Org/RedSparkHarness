# Native Scopes

English | [中文](scope.zh.md)

A [Native Scope](../../Core/runtime-diagnostics/native-runtime/README.md) is the identity of one installed visibility domain. Contributions are visible in the registering scope and its descendants. A named contribution resolves to the closest registering ancestor, with package-specific selection rules applied after visibility.

## Ownership

A Host installation owns effect disposers. The selected Program owns each Agent's lifetime and releases its contributions when that Agent closes. Callers register through the selected capability, such as [tools](tools.md), [prompt sections](system-prompt.md), or [commands](commands.md).
