# Vendored Packages

Cosmokit and Schemastery are pinned source copies distributed under the `@redspark` scope. Each directory preserves its upstream license.

## Manifest

| Directory | npm name | Upstream name | Version | Upstream repo | Commit |
|---|---|---|---|---|---|
| `cosmokit/` | `@redspark/cosmokit` | `cosmokit` | 1.8.1 | https://github.com/deepseek-harness/cosmokit | `16f6fc058ade66e8ac5da0033d35a8d0f279f544` |
| `schemastery/` | `@redspark/schemastery` | `schemastery` | 3.18.0 | https://github.com/deepseek-harness/schemastery (`rsh/Engine/core`) | `e67cee00ad725bd1534aee930a979ea3eec6f698` |

## Local modifications

Workspace manifests set explicit package exports, emitted declaration paths and publication files. TypeScript configurations reference the root configuration and declare the dependency projects. Relative source specifiers use explicit `.ts` extensions. Schemastery defines an ESM source export and publishes separate ESM and CJS entry points. Cosmokit publishes an ESM entry built from the TypeScript output.

## Sync procedure

1. Record the exact upstream commit.
2. Copy the reviewed source and license files into the owning directory.
3. Reapply the documented local changes and update the manifest table.
4. Run `pnpm install`, `pnpm run test`, and `pnpm run build`.
