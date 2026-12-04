---
description: "Native Host RPC, browser authentication and generation recovery."
kind: "package-reference"
---

# @redspark/rsh-client-connection

English | [中文](README.zh.md)

## Summary

Connection carries Native Client requests to the selected Web or Desktop Host and publishes Client connection state.

## Table of Contents

- [Use this package](#use-this-package)
- [Browser authentication and request trust](#browser-authentication-and-request-trust)
- [Connection generation](#connection-generation)
- [Model Experience](#model-experience)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Select `./native` in the Client profile to provide `clientConnection`. It uses the page’s RPC carrier when supplied. Web defaults to HTTP and Desktop supplies its own transport. Native Hosts use `./native-host` for the RPC and exact Fetch registry. Web serves that registry through the Node bridge at `./native-http-bridge`.

-----

<a id="browser-authentication-and-request-trust"></a>
## Browser authentication and request trust

For Web, the Host checks the request authority, Origin and browser-session cookie before dispatch. Opening the authenticated application URL exchanges its launch token for a signed cookie bound to the hostname and port. The local credentials provider persists the signing key. The Web Host configures the cookie lifetime and any additional trusted authorities.

Ordinary RPC calls send a correlated JSON request. Browser streaming requests on `/api` share one downstream HTTP response. Each subscription and cancellation sends a separate finite POST, and each subscription repeats the authority, Origin and cookie checks. The same request-size policy applies to buffered requests and buffered subscription payloads.

-----

<a id="connection-generation"></a>
## Connection generation

The active Client consumer registers a generation source and owns the retry loop. The Connection exposes generation data after the source signals readiness. Network loss or an ended generation retracts that data. The consumer’s stop cancels the loop, and installation disposal waits for generation cleanup.

-----

<a id="model-experience"></a>
## Model Experience

None, as the transport provides Client state and sends no model requests.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Reconnect policy belongs to the consumer.** Connection carries requests for the selected generation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

No invariant companion is published. The Connection registry owns request admission and closes admitted work when its owner is disposed. Its HTTP integration tests exercise the registry through the real transport.
