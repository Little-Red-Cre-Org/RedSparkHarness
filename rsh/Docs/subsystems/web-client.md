# Web Client architecture

English | [中文](web-client.zh.md)

The Native Web Client presents a Host-owned Session. The same Client runs in a browser and in the Desktop shell. The [Native application](../../Programs/Web/client/native-application/README.md) assembles Conversation, composer, settings, and Session navigation over the Client profile.

## Layers and ownership

| Layer | Owner | Responsibilities |
|---|---|---|
| Host | [Native Web Session controller](../../Programs/Web/api/native-web-session-controller/README.md) | Session and Workspace requests, live turn admission, history, and authorized file operations |
| Connection | [Connection](../../Programs/Web/client/connection/README.md), [Native Session Client](../../Programs/Web/client/native-session/README.md) | Request and stream transport, cancellation, and translation into typed operations |
| Presentation | [Native application](../../Programs/Web/client/native-application/README.md), [Slots](slots.md) | Session selection, view and draft state, React rendering, and optional feature entries |

The [Connection package](../../Programs/Web/client/connection/README.md) keeps its Host implementation under `src/host/` and browser implementation under `src/client/`. Host programs consume its published Host entries and the [shared Session protocol exports](../../Programs/Web/client/native-session/README.md). Workspace records use the `workspace-protocol` entry.

## Browser boot

The Web entry starts the Native Client profile and installs its enabled plugins. The [Native Web Host](../../Programs/Web/host/native-web-host/README.md) serves the app and publishes its Connection address. The [CLI profile template](../../Programs/CLI/src/native-profile-template.ts) names the default Host and Client entries.

## Conversation and presentation

The Client reads durable Session history on selection and follows the accepted turn for live output. It folds events into transcript and Trajectory presentation and passes those views to React. The Host remains the authority for durable messages and model execution. [Web API transport](../api-gateway.md) identifies the route owners.

The sidebar and layout share panel selection through an observable. Optional features contribute through typed Slots whose owner supplies the data needed to render each entry. Renderers subscribe to presentation state and forward user actions through explicit callbacks.

## Verification

The [Native Web browser scenarios](../../Programs/Web/application/tests/native-scaffold.ts) use the shipped Client with a controlled Host and replay inputs. The [Desktop program](../../Programs/Desktop/README.md) launches the same Native application shell.
