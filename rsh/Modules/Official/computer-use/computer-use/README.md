---
description: "Built-in Native window discovery, accessibility, screenshots, and background element input."
kind: "package-reference"
---

# @redspark/rsh-computer-use

English | [中文](README.zh.md)

## Summary

Desktop and the local interactive `rsh` and `native-tui` profiles include Computer Use. Ask the model to work with a running application and approve each request in the current Session. Discovery lists matching windows, observation reads one window, and an action clicks or enters text into a control from its latest observation.

## Table of Contents

- [Availability and approval](#availability-and-approval)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="availability-and-approval"></a>
## Availability and approval

The product supplies the installation every time it composes the Host. A saved profile needs no installation row. Profile plugin settings cannot toggle it. The tools require Native tools, approval, and active Session services. A reduced Host composition can start with those services omitted. The TUI requires a directly attached terminal and excludes SSH launches. The public Web profile, headless, ACP, SDK, scheduled Sessions, and delegated Agents have no desktop authority.

Every operation, including listing titles and capturing screenshots, waits for one approval from the exact interactive Session owner. The Session records the request and decision. Window and element references expire after two minutes and are invalid after Session detach or Host restart. Discovery requires exactly one process with the requested app name and an eligible visible window. That process can own multiple eligible windows. Revalidation checks the same process and refuses if another matching process has an eligible window. New discovery replaces earlier window references. Observation replaces that window's element references, and an approved action consumes them before dispatch. The Host rechecks the application instance information and window before use. After an unverifiable effect, observe again before deciding whether to repeat an action.

Screenshots require a verified image-capable model route and the Host attachment store. The adapter submits a verified window PNG to the attachment provider, which may re-encode it. The model receives an attachment reference with the stored media type, and Desktop can reopen the image from the Session. An unavailable screenshot leaves any verified accessibility observation and reports `screenshot: "unavailable"`.

<a id="model-experience"></a>
## Model Experience

### Computer Use tools

#### What the model sees

The [tool catalog](../../../../Docs/generated/tool-catalog.md#redsparkrsh-computer-use) lists the schemas. The model calls Computer Use directly from an interactive root Session and receives `confirmed`, `unverifiable`, or `refused`. A call nested inside program code is refused.

#### Token effect

The schemas add fixed request text while selected. The driver requests up to 64 accessibility elements at a maximum depth of 16. The tool returns up to 48 rows with bounded accessibility text and Session-local references. If more than 48 rows arrive, the tool omits unlabeled, valueless panels and sections before taking the first 48 remaining rows and marks the result partial. An admitted screenshot adds an image block.

#### KV Cache effect

The selected tool schemas remain part of the request catalog while mounted. Results append to Session history, and screenshot blocks increase the subsequent request's image input.

## Known Limitations and Deferred Work
<a id="known-limitations-and-deferred-work"></a>

- Linux uses X11 or XWayland, XRes 1.2, and a kernel with `pidfd_open` (Linux 5.3 or later). Discovery retains the original process and X11 window lifetime. The driver reports whether the AX tree belongs to that native window. An unproven tree produces a partial observation with any independently verified screenshot. RSH withholds composited screenshots. Native Wayland observation and input are unavailable.
- Linux input verifies the original accessibility object, name, role, and live ancestry before sending one local accessibility click or direct text insertion. The application can change after the final check. A control without the required accessibility operation is unavailable for input.
- Windows supports accessibility observation and input. Screenshots are unavailable because the pinned SDK can copy a desktop region without reporting its source.
- The APIs revalidate available process and window identifiers. Operating-system IDs can be reused and the SDK does not expose one generation identifier on every platform. Inputs also require the driver's snapshot-bound element token.
- Computer Use supports element click and plain-text entry. It has no whole-desktop capture, global input, clipboard tool, application launcher, or browser-session attachment feature.
- The packaged SDK loads on demand. OS permissions, executable compatibility, capture availability, and accessibility support vary by platform and application.

No invariant companion is published because the tool and its active owner hold the only live reference tables, and the Session logs outcomes through the existing tool writer.

<a id="dev-note"></a>
### Dev Note

The OS adapter loads the pinned [CUA Driver SDK](https://cua.ai/docs/cua-driver/guides/use-the-sdk) after approval. Linux x64 and arm64 load the package-local SDK from `lib/native` and check it for RSH's exact-window operations. The [Linux build script](../../../../Scripts/build/build-linux-computer-use.sh) applies the pinned source patch and stages the release library with the published Node bindings. Linux source builds use the pinned Rust toolchain, the C compiler, `pkg-config`, X11, XInput, xkbcommon and Wayland development libraries, and the shell staging utilities. The [release workflow](../../../../../.github/workflows/release-publish.yml) lists the build dependencies. The [integration decision](../../../../../.agents/notes/implemented/feature/2026-12-07-built-in-computer-use.md) describes ownership and release verification.
