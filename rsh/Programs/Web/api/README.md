---
description: "Native Web Host routes and shared workspace file types."
kind: "package-group"
---

# api/ — Web Host APIs

English | [中文](README.zh.md)

## Summary

Use the Web Host APIs to connect a Client to its Session, Workspace and settings operations. The package map leads to the route owners and the shared file response types.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Package | Responsibility
|---|---|
| [`native-web-session-controller/`](native-web-session-controller/README.md) | Session and Workspace operations |
| [`native-jobs-controller/`](native-jobs-controller/README.md) | Native job actions and subscriptions |
| [`session-log-export/`](session-log-export/README.md) | Authenticated Session archive download and `/export` command |
| [`workspace-files/`](workspace-files/README.md) | File response types and page cutting |

-----

<a id="related-documentation"></a>
## Related documentation

- [Web API transport](../../../Docs/api-gateway.md)
- [Web Client architecture](../../../Docs/subsystems/web-client.md)

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
