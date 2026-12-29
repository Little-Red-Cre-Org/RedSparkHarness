# Contributing to RedSpark Harness

English | [中文](CONTRIBUTING.zh.md)

RedSpark Harness welcomes pull requests from external contributors.

## Open an issue

Use [GitHub Issues](https://github.com/Little-Red-Cre-Org/RedSparkHarness/issues) to report a bug, ask a question, discuss a proposal, or share a module. For a bug, include your platform, RSH version, and the steps to reproduce it.

## Submit a pull request

The [project licenses](LICENSING.md) apply according to the material you change. If a proposed change needs permission under those terms, use the repository’s Issues to discuss it with the maintainers.

Open a [pull request](https://github.com/Little-Red-Cre-Org/RedSparkHarness/pulls) against `main`. Explain what changes and include the checks you ran. Link any related issue.

The [development guide](rsh/Docs/development.md) covers setup, and the [testing guide](rsh/Docs/testing.md) helps you choose checks for the change.

## First local check

After `pnpm install`, run `pnpm run doctor`. For a branch based on `origin/main`, run `pnpm run check:scope -- --base origin/main` to get focused check recommendations. Documentation-only changes can start with `pnpm run test:docs`; required CI still applies.
