# Client Slots

English | [中文](slots.zh.md)

The [React renderer](../../Programs/Web/client/ui-renderer/README.md) provides `clientSlots` to Native Client plugins. The [slot library](../../Programs/Web/client/ui-slots/README.md) defines slot names, scoped owner props, and registration types.

## Declare and contribute

A parent entry declares its child slots in the `children` field of its registration. Register a contribution with `clientSlots.register(options, component)` and keep the returned disposer in the installation's lifetime. When a slot may be declared after the contribution installs, use `clientSlots.inject(name, install)`. The runtime installs the effect whenever the declaration is live and disposes it when the declaration is withdrawn.

Slot declarations select cardinality and scope. Single slots select one contribution, list slots render multiple entries in order, keyed slots select by key, and chain slots route by their selectors and ordering. Use the name, key, owner props, and scope declared by the owning package.

## Render and bind state

The renderer binds the owner's data and callbacks, slot stores, injected values, and registered snapshot sources to component props. Keep state that belongs to one component local. Use a slot store for shared presentation state and a service for shared domain data.

The [layout package](../../Programs/Web/client/ui-layout/README.md) supplies the frame and its top-level slots. The [Native application](../../Programs/Web/client/native-application/README.md) and other installed features fill the frame. Read the [Web Client architecture](web-client.md) for the relationship between presentation, Connection, and Host services.
