# redspark-harness-runtime-bin

English | [中文](README.zh.md)

Platform runtime wheel for the RedSpark Harness Python SDK. It packages the normal `dsh` CLI and its closed Node dependency tree into a native executable, so SDK use requires no system Node.js. This package publishes wheels only.

## Installed commands and artifacts

The wheel installs a `dsh` console command and the `redspark_harness_runtime` Python module. `dsh` forwards its arguments to the bundled executable and requires a non-empty `RSH_HOME`; it never falls back to `~/.dsh`. The wheel includes `redspark-harness-runtime.json` beside the Python module. Release verification checks that its name and version match the wheel metadata.

Production executables are named `redspark-harness-sdk-runtime-<platform>-<arch>` under the module's `runtime/` directory; Windows uses the `.exe` suffix. Linux and macOS wheels include a target-native `-rg` sidecar, Windows includes `-rg.exe`, and macOS also includes `-spawn-helper` for `node-pty`. Published targets are Linux x64, Linux arm64, macOS arm64, macOS x64, and Windows x64. The wheel tag and payload must match exactly; no Windows arm64 wheel is published.

Repository builds also materialize a dev-only `runtime/node/` carrier. It runs `node runtime/node/node_modules/@redspark/rsh/lib/bin.js` on system Node 22.19 or newer. It is never selected automatically and is excluded from wheels and sdists.

Both carriers run the shipped Native SDK profile through `dsh --profile sdk`. The private `dsh-python-runtime-closure` manifest declares each bare package installed by that profile across the published wheel targets.

The closure supplies the workspace dependencies and peer providers used by the staged runtime. The verifier uses the same dependency rules as the packaging prune when it checks whether a direct declaration belongs in the wheel.

The wheel packages the Native runtime. Packaging rejects Cordis and Typert packages anywhere in the staged dependency tree, including nested copies.

## Python module API

- `bundled_package_dir() -> Path` returns the installed module-data root and verifies its release metadata.
- `bundled_runtime_path() -> Path` returns the current platform executable and verifies required sidecars.
- `resolve_bundled_launch_args(mode=None) -> tuple[str, ...]` returns the executable argv by default. Explicit `mode="node"` or `RSH_RUNTIME_MODE=node` selects the repo-only Node carrier.
- `main()` implements the installed `dsh` console command and rejects an absent or blank `RSH_HOME`. On Windows it waits for the bundled process with inherited standard streams and forwards its exit status; on POSIX it replaces the Python process.

Unsupported platforms and missing executables or sidecars raise `FileNotFoundError` with the build and installation routes. Unknown runtime modes raise `ValueError`.

## Packaged profile resolution

`dsh` initializes shipped profiles under the explicit home and loads their Native plugin entries from the executable's virtual filesystem. Because operating-system symlinks cannot enter that filesystem, packaged launches maintain small real ESM proxy packages under `$RSH_HOME/profiles/node_modules`. Each proxy mirrors explicit runtime exports, records the original package identity, and re-exports the virtual module URL. Built-in rows and external plugin peers therefore share one module instance. Native shared libraries and Windows ConPTY addons are packaged with native addons, while ripgrep and the macOS PTY helper remain executable sidecars.

External profile management installs packages into the profile directory with `pnpm` and edits that profile's `rsh.profile.json`. Only that management path requires `pnpm` on `PATH`; ordinary SDK/profile execution does not.

## Build and distribution

Run packaging only after installing workspace dependencies, and do not run another package-manager operation in the same checkout concurrently. Legacy production deployment writes pnpm's workspace inventory; the builder restores the installed inventory after deployment succeeds or fails, then invokes the installed pkg entry directly under Node. A missing inventory prevents deployment.

Production deployment permits unused workspace patches for packages outside the runtime closure; patches for included packages must still apply successfully. This exception is confined to the deploy command; repository installation still rejects unused patches.

From the repository root, `pnpm exec tsx rsh/Scripts/build/build-exe-for-python-sdk.ts` verifies the closure, builds packages, deploys a symlink-free tree, packages the selected target, and syncs the executable and sidecars into this module. `rsh/Scripts/build/build-python-release.py` stages release-shaped wheels at the root repository version and pins `redspark-harness-sdk` to the exact runtime version.

The runtime wheel includes its [license index](LICENSE), the Python launcher's MIT terms, and the licenses and notices for the bundled components. Wheel metadata links to the copies under `.dist-info/licenses/`.

The installed-wheel smoke creates a clean virtual environment outside the checkout, proves distribution and executable provenance, then exercises default and customized SDK profiles, external plugins, MCP, native tools, canonical Native SDK Sessions for external operations, Inbox moves, staged files, Skills loading and cold recovery, direct JSON-RPC, committed snapshots, and the real provider on trusted runs. See the [Python contributor workflow](../development.md) and [installed-wheel testing decision](../../../../../.agents/notes/implemented/testing/2026-08-23-installed-python-wheel-black-box-ci.md).
