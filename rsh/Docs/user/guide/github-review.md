# Create review Sessions from GitHub webhooks

English | [中文](github-review.zh.md)

Native Web can admit signed GitHub webhook deliveries into a root Session. Select the existing Native Web listener, configure a dynamic Workspace route, and register a trusted rule that selects the repository and event.

The [Native ingress configuration](../../../Modules/Official/webhook/webhook-github/README.md#native-ingress) describes the required Providers and route options. A reverse proxy can expose only the configured webhook path. The GitHub delivery uses HMAC verification, and the listener uses its own authorization for the application routes.

For a draft-to-ready review rule, match the configured repository, the `pull_request` event, and the `ready_for_review` action. Return a Session request with the repository’s local Workspace path, a title, the `standard` Agent preset, the `read-only` permission preset, and a prompt that treats the delivery payload as untrusted input. Include the PR number and head SHA in the prompt so the reviewer can verify the current revision.

A `202` response confirms durable inbox admission for each matching rule that returned a Session request. A repeated delivery can create another Session.
