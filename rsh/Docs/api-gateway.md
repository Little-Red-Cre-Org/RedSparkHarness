# Web API transport

English | [中文](api-gateway.zh.md)

Native Web and Desktop use the same Host routes for Conversation, workspaces, settings, and file access. The Client translates a user action into a request to its connected Host. The Host checks the request against the addressed Session or Workspace before invoking the selected runtime service.

## Request and stream ownership

The [Native Session Client](../Programs/Web/client/native-session/README.md) sends calls over the shared [Connection](../Programs/Web/client/connection/README.md). The [Native Web Session controller](../Programs/Web/api/native-web-session-controller/README.md) owns Session and Workspace routes. It uses bounded Session history reads and separately admitted event streams for live delivery.

The [Web Client architecture](subsystems/web-client.md) shows where UI state is kept and how the Host and Client are composed. The [Typert reference](subsystems/typert.md) describes the declaration and generation tools used by compatibility packages.

## Compatibility history

The Cordis API Gateway and API Remotes assembly were retired with their Web callers. The [original Gateway design](../../.agents/notes/implemented/architecture/2026-08-02-typert-remote-method-calls.md) records the previous request and stream protocol.
