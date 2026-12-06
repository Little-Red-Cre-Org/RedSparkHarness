# Client resources

English | [中文](client-resources.zh.md)

The [Native resource registry](../../Programs/Web/client/resources/README.md) resolves a `dsh-resource://<protocol>/…` address to a live snapshot. The address host selects the protocol and the protocol owner defines the path. The Native plugin provides `clientNativeResources` and binds `useResource` for slot components.

## Provider and reader

Declare the value type in `ResourceProtocolMap` and [register one provider](../../Programs/Web/client/resources/README.md#provide-a-protocol) for the protocol. Its stream sends the initial value and updates. A failure frame preserves the last successful value and includes the reported error.

The [slot renderer](slots.md) supplies `useResource`. A subscribed reader or explicit pin keeps the provider stream open. The last release aborts the stream and discards its current value. See the [resource README](../../Programs/Web/client/resources/README.md#lifecycle) for snapshots, disposal, and provider failure semantics.
