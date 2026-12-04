# Runtime Invariants

English | [中文](invariants.zh.md)

The [Native invariant registry](../../Core/runtime-diagnostics/invariants/README.md) admits named package checks and owns their subscriptions and release callbacks. Each companion exports `registerInvariant` and registers under its owning package's name. The registry can filter by package allowlist or blocklist.
