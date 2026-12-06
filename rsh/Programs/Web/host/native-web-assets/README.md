---
description: "Desktop native Client pages and compiled assets are served from an installed runtime without Cordis services."
kind: "package-reference"
---

# @redspark/rsh-native-web-assets

English | [中文](README.zh.md)

## Summary

`dsh-native-web-assets` resolves the installed frontend, serves a selected native Client page and its Host-built assets, and confines static-file reads to the frontend distribution. `listenNativeHttpHost` adds the Cordis-free node:http carrier: it binds the shared Connection registry, authenticates `/api` and registered RPC channels, and owns listener teardown. The Desktop Host uses these assets for explicit native composition and optional compatibility-mode previews.

## Table of Contents

- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="configuration"></a>
## Configuration

`createNativeDesktopAssetHandler(runtimeDir, nativeClient, transportScript)` requires an installed `@redspark/rsh-web-frontend` distribution containing `dist/index.html`, a validated Client bundle, and a Host-owned browser transport script. Its `update(bundle)` operation publishes a complete replacement asset map atomically for a live Host. It serves the native page at `/`, `/index.html`, `/native.html`, and unmatched application paths; compiled Client assets come only from the supplied asset map. `GET` and `HEAD` are supported, legacy `/plugins/` requests return 404, and decoded or symlinked static paths outside the installed frontend are rejected. `listenNativeHttpHost(registry, assets, bridge, config)` binds a loopback listener by default, routes `/api` and registered channels through the shared Connection policy, and exposes `close()` for deterministic teardown. The composing Host injects the native Connection bridge explicitly.

`prepareNativeClientBundle(projectDir, runtimeDir, installedOnly)` rejects workspace-source resolution when `installedOnly` is true; Desktop uses this mode. Other callers retain the source-development resolver by omitting the flag. The build compiles workspace packages through the repository's tsconfig paths, so its TypeScript and TSX inputs use the automatic JSX runtime (`react/jsx-runtime`); a workspace Client package must not rely on a classic React binding. Client installation rows accept optional `disabled?: boolean`; disabled rows stay in the saved profile but are omitted from emitted modules and boot selections. `prepareNativeClientBundle` returns the compiled assets and Host-only input directories for live observation. A failed build reports those directories, including existing `node_modules` locations for unresolved package imports, so the Host can rebuild after a missing import is restored without publishing an incomplete graph.

<a id="model-experience"></a>
## Model Experience

None, as the package serves browser assets and creates no model request content.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- This package does not select a Client profile or compose the full native Web application; callers provide the registry and selected asset bundle.
- The native-web first-use roster selects six optional shell installers alongside the application, renderer, Connection and Session Consumer: locale, theme, Session presentation, layout, left sidebar and right details sidebar. The Host also installs the Session-title projection and the first-prompt provider with `disabled: true`. This is a selected Native composition, not the complete legacy Client roster; the retired compatibility Host no longer serves the legacy application.

No invariant companion is published because route responses are derived from the installed frontend and the supplied immutable bundle, with no independent persistent state.

<a id="dev-note"></a>
### Dev Note

None.
