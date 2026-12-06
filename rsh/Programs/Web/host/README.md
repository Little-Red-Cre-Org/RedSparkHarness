---
description: "Host packages for Native Web and Desktop: HTTP listening, Client assets, directory selection, and IDE integration."
kind: "package-group"
---

# host/ — web-GUI host half

English | [中文](README.zh.md)

## Summary

The `host/` group supplies the HTTP listener, Native Client assets, and Host integrations used by Native Web and Desktop. Use the [Web API group](../api/README.md) for Session and Workspace routes and the [Client group](../client/README.md) for presentation.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Each package README covers its configuration and behavior.

| Package | Role |
|---|---|
| [`native-web-host/`](native-web-host/README.md) | Authenticated HTTP listener for the Native Web profile |
| [`native-web-assets/`](native-web-assets/README.md) | Builds and serves the selected Native Client assets |
| [`native-ide/`](native-ide/README.md) | Manages Code OSS workspaces and server lifecycles |
| [`directory-picker/`](directory-picker/README.md) | Workspace-directory picking seam: capability contract and error vocabulary |
| [`directory-picker-native/`](directory-picker-native/README.md) | Native-OS-chooser backend for operators at the host display |
| [`directory-picker-browse/`](directory-picker-browse/README.md) | In-app directory-browser backend, including for remote clients |
| [`directory-picker-auto/`](directory-picker-auto/README.md) | Host-adaptive chooser that mounts the matching backend at boot |
| [`open-in-app/`](open-in-app/README.md) | Application probe, icon, and launch routes opening the workspace directory in an installed application |
| [`native-schedule-controller/`](native-schedule-controller/README.md) | Read-only authenticated Native schedule list and follow endpoints |

-----

<a id="related-documentation"></a>
## Related documentation

Start with the subsystem references for the transport and the workspace records, then the layering decision behind the Web client.

- [HTTP server subsystem](../../../Docs/subsystems/web-server.md) — the webserver's routes, matching order, and config.
- [Workspace subsystem](../../../Docs/subsystems/workspace.md) — the workspace records the directory picker feeds.
- [Web API transport](../../../Docs/api-gateway.md) identifies the request and stream owners.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
