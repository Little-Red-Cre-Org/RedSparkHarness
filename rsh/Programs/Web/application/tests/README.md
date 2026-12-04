# rsh/Programs/Web/application browser e2e

English | [中文](README.zh.md)

Native browser tests start the built CLI with a temporary Harness home and drive its loopback listener in Chromium. [`native-scaffold.ts`](native-scaffold.ts) owns Host startup and teardown. [`scaffold.ts`](scaffold.ts) owns recorded Session and ARIA golden helpers. The [Native migration Agent Note](../../../../../.agents/notes/proposed/architecture/2026-11-24-native-web-scaffold-and-scenario-migration.md) records the change in coverage.

## Completion observations

State-sensitive cases use Workspace, admission, attachment, and model-stream barriers to separate visible intermediate states from completed operations. Details close waits for frame transitions; archive verification assigns an explicit title to the seeded Session and follows that identity across reload. See the [CI fixture synchronization decision](../../../../../.agents/notes/implemented/testing/2026-09-08-ci-completion-observations.md).

Native-page tests cover Host-injection failure, module loading progress, startup cancellation, pagehide cleanup, and the built `native.html` entry. Desktop Host unit tests exercise profile validation, installed-package resolution, single-graph bundling, Cordis rejection, boot-data injection, and native asset routing. The production browser smoke still serves a synthetic Host-routed renderer bundle, so it verifies the Cordis-free boot page, browser handoff and lifecycle rather than the Desktop Host process itself.

## These are Host-face tests

The browser drivers type-check in the root `tsconfig.host.json`. They run in Node, start a Host process, and interact with the client through Playwright. The two compatibility faces merge Cordis `Context` under the same keys with different services, so Host and Client project graphs must stay separate.

## Do not import `@redspark/rsh-client-*` here

Importing a Client package pulls its TypeScript project and references into the Host build. The scaffold uses the Native transport and Host APIs to keep the two compiler faces independent.

Use public browser output and wire data for Native assertions.

Nothing mechanically enforces this rule; keep it in review.
