# Agent Note: Built-in Computer Use

Status: implemented

English | [中文](2026-12-07-built-in-computer-use.zh.md)

## Problem

An agent working in the local RSH products needs to observe a running application's window and act on its controls while the user stays in charge. Installing the complete CUA MCP catalog would give the model operations outside that scope and make Desktop's default capability depend on a saved profile row.

## Decision

Desktop and the local TUI compose [Computer Use](../../../../rsh/Modules/Official/computer-use/computer-use/README.md) as a Host-owned installation. RSH owns the Definition, provider adapter, and tool consumer in one package. Desktop injects it on every boot, including with existing Native profiles, and excludes it from editable installation rows. The CLI adds it only for the local interactive shipped TUI application. The pinned CUA SDK provides OS operations inside that process and its configured constructor avoids daemon discovery.

An approval request addressed to the Session owner uses the exact live Program's local UI callback. Registered general answerers and remembered Session grants cannot grant that request. The Engine writes before asking and flushes the decision before dispatch. The UI uses its existing authority for follow attachment and interactive answers. Tool output uses validated Native values and the existing Session attachment route. The attachment provider can re-encode admitted window PNGs. The Session uses the provider's stored media type.

Window references hold the available OS identity facts and belong to the exact live Agent and Session. Expiry and detach invalidate them. After approval, the consumer rechecks identity and consumes the observation's handles before input. Input uses CUA's background delivery and never repeats an uncertain action.

Linux uses a private build of the pinned CUA SDK for X11 and XWayland. Discovery binds the process through a pidfd and subscribes to X11 destruction on the original XID. The native adapter checks the XRes owner, correlates a unique AT-SPI top-level with the native client rectangle or its exact window-manager frame, and walks that pinned D-Bus top-level. Input retains the original snapshot's object, frame, role and label. The native worker checks live ancestry and dispatches one local `Action.DoAction` or `EditableText.InsertText` call. Index lookup, delegated activation, focus, pointer, and keyboard fallback are excluded. Cancellation before dispatch prevents the write. The target application can change after the final check.

The Linux adapter checks the raw response for window-frame validation and rejects captures marked as composites. Windows omits screenshots because the SDK can copy a desktop rectangle without identifying the source. Native Wayland windows lack usable scope evidence. The Desktop payload smoke imports the materialized SDK under the bundled Node process without opening the desktop.

The Linux package stages the patched MIT-licensed Rust library and the official SDK's generated Node bindings. Those bindings resolve the unmodified `@ubjs/core` runtime (MPL-2.0) and Node bridge from the installed CUA SDK's dependency tree.

## Alternatives considered

A generic MCP bridge could expose CUA’s larger tool catalog, but it would lack product-owned window references and make the capability dependent on separate driver registration. A dedicated process could isolate SDK failures, but the bundled in-process import supports version-matched loading after approval.

## Consequences

The Host accepts exact-window background work through the existing approval and attachment surfaces. Older Native profile files retain their existing contents. Native Wayland applications wait for a driver that can prove window scope.

## Evidence

Private X11 fixtures reproduce the composited PNG and same-process sibling AX cases. GTK fixtures on Xvfb and nested KWin XWayland verify semantic click, Unicode insertion at the existing caret, and refusal after moving a control to a sibling window. A replacement control with the same label receives no action. The keyless Desktop recording exercises one-shot denial through the private carrier with a generic approving answerer also present. Targeted tests cover rejected initialization, unleased detach, consumed handles, and window data admission.
