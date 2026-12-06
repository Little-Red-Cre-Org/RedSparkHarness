# HTTP Routes

English | [中文](http-routes.zh.md)

`@redspark/rsh-http-routes` defines Node HTTP handlers and the scoped route table used by the Native Web listener. Feature packages acquire the `httpRoutes` service to install routes owned by their Native installation.

## Definitions

```ts type-equiv
/** Path-matching rule for a named HTTP route. */
type HttpRouteKind = 'exact' | 'prefix'
```

```ts type-equiv
/** One named HTTP route; the handler owns its full response lifecycle. */
interface HttpRoute {
  readonly kind: HttpRouteKind
  readonly path: string
  readonly handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
}
```

```ts type-equiv
/** One exact-path protocol-upgrade route. */
interface HttpUpgradeRoute {
  readonly path: string
  readonly handler: (request: IncomingMessage, socket: Duplex, head: Buffer) => void | Promise<void>
}
```

```ts type-equiv
/** Route registration and admitted-handler lifecycle supplied by one listener. */
interface HttpRouteListener {
  /** Register one route and remove future admission on disposal.
   * @param route - path, match kind, and handler for the request.
   * @returns a disposer that disconnects incomplete bodies and waits for admitted handlers.
   */
  register(route: HttpRoute): () => Promise<void>
}
```

Source: [`rsh/Core/util/http-routes/src/host.ts`](../../Core/util/http-routes/src/host.ts)

## Matching and disposal

`HttpRouteTable` rejects duplicate `(kind, path)` registrations. HTTP requests check exact routes before prefixes, then choose the longest matching prefix; prefix registrations may overlap. HTTP and upgrade registrations use separate tables, so one route of each protocol may claim the same pathname. Upgrade matching is exact.

A registration disposer first removes that route from future matching, disconnects admitted requests whose HTTP bodies are incomplete, then waits for its handlers to settle. `close()` prevents further registration, removes every route, disconnects incomplete HTTP requests, and drains all admitted HTTP and upgrade handlers, including handlers for routes already removed by their disposers. The table does not own the listener socket, route authentication, reserved paths, browser `/api` policy, or static page policy; the selected listener and feature owner retain those decisions.

## Consumers

Native Web Host owns the listener and authenticates Connection requests. It serves the Client assets prepared by Native Web Assets and exposes the route registration capability to the selected Host plugins. The [Webhook subsystem](webhook.md) describes a feature that registers a verified ingress on that table.

The [HTTP Server reference](web-server.md) covers listener ownership. The [Core library README](../../Core/util/http-routes/README.md) documents the package entries.
