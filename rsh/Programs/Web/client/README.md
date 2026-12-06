---
description: "Package map for the web GUI browser half: shell boot, browser-host communication, shared client services, localization, development reload, and the UI feature plugins."
kind: "package-group"
---

# client/ — web-GUI browser half

English | [中文](README.zh.md)

## Summary

The `client/` group provides the browser experience for the dsh web GUI, including conversation, navigation, settings, approvals, file access, and other interactive features. Choose packages from this family when adding browser-visible behavior; use [`host/`](../host/README.md) for server-side page delivery and host integration. Packages cover both the shared browser foundation and focused UI features, while each child README owns its configuration and behavior. Authoring rules live in [AGENTS.md](AGENTS.md), and the related documentation below explains cross-package composition.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

The kernel packages boot and serve the page; the UI feature packages present it. Each package README owns its contract and configuration.

| Package | Role |
|---|---|
| [`web/`](web/README.md) | Boots the Native Client installation plan |
| [`modules/`](modules/README.md) | Resolves and loads selected browser modules |
| [`connection/`](connection/README.md) | Carries authenticated requests and live streams |
| [`native-session/`](native-session/README.md) | Native Session and Workspace client operations |
| [`native-application/`](native-application/README.md) | Conversation, composer, and application assembly |
| [`ui-sidebar-right/`](ui-sidebar-right/README.md) | Workspace and Session details sidebar |
| [`file-upload/`](file-upload/README.md) | Sends raw Blob and byte-stream request bodies outside the page thread |
| [`store/`](store/README.md) | Provides React-free observable and snapshot-store primitives |
| [`locale/`](locale/README.md) | Provides localization preferences and message dictionaries |
| [`test-runtime/`](../../../Tests/test-support/client-runtime/README.md) | Shared repository test support for client feature packages |
| [`ui-renderer/`](ui-renderer/README.md) | Binds slot data to React and mounts the assembled application |
| [`ui-slots/`](ui-slots/README.md) | Defines how UI features register and compose extension slots |
| [`ui-session/`](ui-session/README.md) | Binds Session presentation data to Native slots |
| [`ui-theme/`](ui-theme/README.md) | Applies the selected color theme |
| [`ui-primitives/`](ui-primitives/README.md) | Provides shared React controls, icons, and content renderers |
| [`ui-attachment/`](ui-attachment/README.md) | Registers composer and message-image attachment presentation |
| [`ui-layout/`](ui-layout/README.md) | Arranges the main application regions |
| [`ui-sidebar/`](ui-sidebar/README.md) | Presents workspace and session navigation |
| [`resources/`](resources/README.md) | Resolves addresses to observable snapshots through registered providers |
| [`ui-brand-official/`](ui-brand-official/README.md) | Fills the generic browser-brand slots with the official name and marks |
| [`ui-conversation/`](ui-conversation/README.md) | Defines shared Conversation types, tool records, and dictionaries |
| [`ui-approval/`](ui-approval/README.md) | Presents approval requests and returns user decisions |
| [`ui-tool/`](ui-tool/README.md) | Composes Tool call trees and keyed per-Tool views |
| [`ui-workflow-run/`](ui-workflow-run/README.md) | Replays durable workflow runs as nested chat disclosures |
| [`ui-goal/`](ui-goal/README.md) | Presents and manages the current goal |
| [`ui-trajectory/`](ui-trajectory/README.md) | Presents alternate views of agent activity |
| [`ui-context-insight/`](ui-context-insight/README.md) | Shows Session context, cross-Session usage, and Agent Fleet activity |
| [`ui-commands/`](ui-commands/README.md) | Provides session-aware command discovery and dispatch |
| [`ui-input-trigger/`](ui-input-trigger/README.md) | Coordinates inline command and reference suggestions |
| [`ui-skill/`](ui-skill/README.md) | Adds skill references to inline suggestions |
| [`ui-reference/`](ui-reference/README.md) | Unified Web `@file` / `@session` reference source |
| [`ui-subagent/`](ui-subagent/README.md) | Provides subagent navigation, child transcript states, and inline references |
| [`ui-schedule/`](ui-schedule/README.md) | Lists the current Session's active reminders in a read-only header catalog |
| [`ui-jobs/`](ui-jobs/README.md) | Lists this session's background jobs in the conversation header |
| [`ui-model-selection/`](ui-model-selection/README.md) | Provides model selection in conversation surfaces |
| [`ui-permission-presets/`](ui-permission-presets/README.md) | Configures default permissions and switches the current session's access |
| [`ui-plan/`](ui-plan/README.md) | Presents active plan-mode status and its exit control |
| [`ui-settings-plugins/`](ui-settings-plugins/README.md) | Owns the Plugins settings section, its tab extension point, and configurable host-plane plugin cards |
| [`ui-user-questions/`](ui-user-questions/README.md) | Presents interactive questions requested by the agent |
| [`ui-settings/`](ui-settings/README.md) | Hosts the settings interface and its extension areas |
| [`ui-settings-general/`](ui-settings-general/README.md) | Provides the general settings section |
| [`ui-settings-models/`](ui-settings-models/README.md) | Provides model-provider configuration and DeepSeek onboarding |
| [`ui-settings-plugin-inventory/`](ui-settings-plugin-inventory/README.md) | Contributes the read-only Host Loader inventory tab to Plugins settings |
| [`ui-deliverables/`](ui-deliverables/README.md) | Produces the produced-files turn tail and clickable final-response file references |
| [`ui-message-feedback/`](ui-message-feedback/README.md) | The feedback surface: per-message Like/Dislike in the assistant-message action strip, and the feedback dialog behind both ratings and `/feedback` |
| [`ui-open-in-app/`](ui-open-in-app/README.md) | Session-header split button opening the workspace directory in an installed application |

-----

<a id="related-documentation"></a>
## Related documentation

Start with module loading, UI composition, and communication with the Host.

- The [Client modules reference](../../../Docs/subsystems/client-modules.md) covers Native installations and module loading.
- [Client Slots](../../../Docs/subsystems/slots.md) covers registration, scope, and component state.
- [Web Client architecture](../../../Docs/subsystems/web-client.md) identifies the Host, Connection, and presentation owners.
- [Host group map](../host/README.md) — the host half that serves this browser half.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
