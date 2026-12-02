# Extending the Web API

English | [中文](adding-a-remote-api.zh.md)

Add Web operations to the Native Host module that owns the capability. Start at the [Web API transport reference](../api-gateway.md) to find the Session, Workspace, and Connection owners.

Keep request validation and admission with the Host authority. Add the typed operation to the [Native Session Client](../../Programs/Web/client/native-session/README.md) when the UI uses it. Cover Host acceptance and refusal, then exercise the operation through the Native Web scenario that owns the user interaction.

The [Typert design note](../../../.agents/notes/implemented/architecture/2026-08-02-typert-remote-method-calls.md) records the retired Cordis Remote endpoint workflow.
