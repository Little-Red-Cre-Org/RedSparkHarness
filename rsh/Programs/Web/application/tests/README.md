# rsh/Programs/Web/application browser e2e

English | [中文](README.zh.md)

Native browser tests start the built CLI with a temporary Harness home and drive its loopback listener in Chromium. [`native-scaffold.ts`](native-scaffold.ts) owns Host startup and teardown. [`scaffold.ts`](scaffold.ts) owns recorded Session and ARIA golden helpers. The [Native migration Agent Note](../../../../../.agents/notes/proposed/architecture/2026-11-24-native-web-scaffold-and-scenario-migration.md) records the change in coverage.

## Completion observations

State-sensitive cases use Workspace, admission, attachment, and model-stream barriers to separate visible intermediate states from completed operations. Details close waits for frame transitions; archive verification assigns an explicit title to the seeded Session and follows that identity across reload. See the [CI fixture synchronization decision](../../../../../.agents/notes/implemented/testing/2026-09-08-ci-completion-observations.md).

Native-page tests cover Host-injection failure, module loading progress, startup cancellation, pagehide cleanup, and the built `native.html` entry. Desktop Host unit tests exercise profile validation, installed-package resolution, single-graph bundling, Cordis rejection, boot-data injection, and native asset routing. The production browser smoke still serves a synthetic Host-routed renderer bundle, so it verifies the Cordis-free boot page, browser handoff and lifecycle rather than the Desktop Host process itself.

## These are Host-face tests

The browser drivers type-check in the root `tsconfig.host.json`. They run in Node, start a Host process, and interact with the client through Playwright. The two compatibility faces merge Cordis `Context` under the same keys with different services, so Host and Client project graphs must stay separate.

## Do not import `@redspark/rsh-client-*` here

Importing a Client package — a value or a type — pulls its whole TypeScript project, and every project it references, into the **Host build graph**. That has bitten this lane once already: four Client consumer packages reference `api/remotes`' Client face, which cannot compile until Host tsdown has generated `@redspark/rsh-goal/remote`, so the Host build phase ended up waiting on an artifact it produces itself.

Use public browser output and wire data for Native assertions. For the remaining compatibility snapshots, `assembled-boot.ts` drives the built Cordis client graph in jsdom against a fixture transport. It imports `AppWebEntry` from `@redspark/rsh-web-compatibility` and the boot-manifest type from `@redspark/rsh-client-modules/client`. Both packages are already in the Host graph.

Nothing mechanically enforces this rule; keep it in review.
