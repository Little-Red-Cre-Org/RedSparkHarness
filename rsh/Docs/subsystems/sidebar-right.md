# Workspace and Session details

English | [中文](sidebar-right.zh.md)

The [Native right sidebar](../../Programs/Web/client/ui-sidebar-right/README.md) presents details for the selected Session. It combines Session metadata, activity derived from loaded history, and workspace file access when the corresponding Client service is installed.

## Ownership

The [layout package](../../Programs/Web/client/ui-layout/README.md) owns the visibility and presentation of the right column. The sidebar contributes content through the Native [Slots](slots.md) system and reads the selected Session from the [Native Session Client](../../Programs/Web/client/native-session/README.md).

The [Workspace Files service](../../Programs/Web/api/workspace-files/README.md) supplies directory listings and file reads. The Host checks the Session and workspace against the requested path before returning file data.
