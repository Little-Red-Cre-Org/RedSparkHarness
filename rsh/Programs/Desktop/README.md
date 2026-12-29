# RedSpark Harness Desktop

English | [中文](README.zh.md)

The desktop application is an Electron shell around the RSH Web UI. It opens no listening port: a bundled upstream Node.js child boots the installed RSH project, versioned framed byte pipes carry Fetch requests and streaming responses without an outer Base64 envelope, Node IPC carries lifecycle control, and `dsh-app://` serves the matching client assets.

## Key technical decisions

Links requesting a new window from `dsh-app://app` open in the system browser when their URL uses HTTP or HTTPS and contains no embedded username or password. Electron still denies the new application window. Other schemes and unowned pages cannot invoke this opener. A failed browser launch displays localized recovery advice without logging the authorization URL.

On Windows, the integrated 40-pixel title bar retains native window buttons. Its RedSpark menu opens desktop actions, and its empty area moves the window. Colors follow the resolved application theme. macOS retains its system frame; Web pages receive no desktop chrome. The [title-bar decision](../../../.agents/notes/implemented/feature/2026-09-13-desktop-title-bar.md) documents ownership and verification limits.

| Decision | Why | Direct consequence |
|---|---|---|
| Release identity | The shell API, Web client, backend, and plugin graph are qualified as one combination; independent versions would create untested combinations and ambiguous update availability. | Electron and `@redspark/rsh` always have the same exact version. A RSH upgrade is a Desktop release, even when the shell code is unchanged. |
| Runtime | Electron's Node.js carries Electron patches, fuses, ABI, and lifecycle constraints, while system runtimes and package-manager state are uncontrolled. | RSH runs under the bundled upstream Node.js and every package operation uses the bundled pnpm. Electron's Node.js, system Node.js, system pnpm, and user package-manager configuration are outside the execution path. |
| Package sources | Core installation at startup adds work even when offline. | Desktop ships one signed Native assembly that bundles its production dependency tree; external plugins remain installable through Native module management. |
| Shared modules | Host APIs can depend on module identity. | Desktop links every bundled first-party package into the profile using directory symlinks, or Windows junctions; ordinary plugin dependencies remain local. |
| State ownership | Sharing executable dependency graphs would let CLI and Desktop change each other's RSH, plugin, or native-module versions, while two desktop processes could race on the same profile. | Electron acquires its process-lifetime single-instance lock before any profile access and exclusively owns `$RSH_HOME/profiles/desktop` plus its package-manager state. CLI and Desktop share supported product data under `$RSH_HOME`, but never executable packages, plugin activation, lockfiles, or `node_modules`. |
| Transport | A listening Web service adds port ownership, authentication, CORS, and exposure concerns; Electron and upstream Node.js also need an explicit cross-process protocol. | The application opens no Web port. `dsh-app://` carries Web assets and Fetch traffic; framed byte pipes carry bounded request and response chunks with backpressure, while Node IPC carries only child lifecycle control. |
| Native module changes | Package installation and Host startup can fail. | Desktop stops the Host and modifies the current profile directly. Failures restore the profile and package files when possible; otherwise the profile requires explicit repair. |
| Updates | Independent shell and RSH updates would recreate version splits, while unchanged shell blocks should not require a complete transfer. | The Electron shell, matching RSH runtime, Node.js, and pnpm form one signed update unit. Platform update artifacts may reuse unchanged blocks, but runtime version selection never splits from the Desktop release. |

The [Electron packaging and update Agent Note](../../../.agents/notes/implemented/architecture/2026-08-25-electron-desktop-packaging-and-updates.md) owns the rationale, alternatives, security constraints, and release qualification requirements behind these decisions.

The [Native Desktop Host Agent Note](../../../.agents/notes/implemented/architecture/2026-10-05-native-desktop-private-host.md) owns Host selection, Native package closure, and existing-profile upgrade behavior.

Desktop includes [Computer Use](../../Modules/Official/computer-use/computer-use/README.md) in its private Host, including when it opens an existing Native profile. The Session approval card handles each requested operation.

## Installation ownership

Electron owns `$RSH_HOME/profiles/desktop`. Native profiles use exact direct dependencies for selected Host and Client modules; the signed application supplies RSH, the private Desktop Host, and its production packages from `resources/dsh`. Shared package links resolve to those actual directories. Both host and plugins execute in the same bundled upstream Node process, with normal realpath resolution; Desktop does not enable `--preserve-symlinks`. The CLI cannot boot or mutate this profile.

The local startup page exposes startup status and available recovery actions; the loaded RSH renderer receives only the desktop protocol marker. The separate plugin window receives Native module operations through `rshDesktop.plugins.native`; neither renderer receives filesystem access, raw Electron IPC, a shell, or arbitrary pnpm arguments. `rshDesktop.plugins.native` lists packages and persisted installations, installs, removes, updates, toggles rows, and disables optional rows. Every mutation uses the inventory revision; busy and stale requests are refused before profile writes. The Native page runs disable-all as one revisioned `plugins.native.disableAll` call. The Host disables every row outside the current required closure in that write and restarts once. Client `layout` and `session-presentation` stay enabled when the closure retains them; the page also keeps those two ids out of the button's enabled state because the closure omits them while the main UI still needs them. Configuration is represented only by `hasConfig`, never returned to the renderer. Composition rejection diagnostics contain only a configuration field path and validation rule; provider and header entries use numeric indexes, and configuration values and raw error text are omitted.

Electron chooses typed English or Chinese shell copy from its application locale and falls back to English. Menus, native dialogs, the startup page, and the plugin-management renderer use the same locale payload; the repository Client UI i18n gate checks these desktop sources.

### Explicit native composition

The Native Host serves its selected native Client at the application root and `/native.html`. An optional `rsh.client.json` in the desktop project root uses `formatVersion: 1` and an `installations` array; each row has a unique `id`, an installed package name in `plugin`, optional JSON `config`, and optional boolean `disabled`. Disabled rows and their configuration remain persisted but are omitted from the browser bundle and boot selections. The Native Host resolves packages only from the project or bundled runtime, validates each exported `package.json.dsh.native` entry for the `client` target, and rejects browser graphs containing Cordis. It bundles enabled entries together and serves the JavaScript, styles, and emitted assets under `/.dsh/native-client/`.

New profiles select the Native Host with `dsh.profile.runtime: "native"` and `dsh.profile.config: "rsh.profile.json"`; `rsh.profile.json` contains the composition. Desktop converts only the exact untouched legacy starter profile to Native. It preserves and rejects an existing profile directory with unrecognized files but no Desktop manifest. A profile that selects `runtime: "legacy"` or lists Cordis bundles is refused with a migration error naming `rsh/Docs/native-config-migration.md`; reset creates a Native profile. Native composition requires `configReload: "startup"` when specified, one native Session controller with its Providers, and `rsh.client.json`; the root page then serves the selected native Client. Host and Client packages must resolve within the profile or bundled runtime, and their exported files must remain within their package. Invalid configuration, nonempty Cordis patches, missing Client composition, and another application or Connection Provider prevent activation. Electron owns the private carrier; the profile cannot start another application or HTTP listener through it. The shared Session execution Provider owns turns and restoration. Enabled SDK and ACP child installations require a visible model Provider and inherit route configuration from the nearest pi-ai Provider. Desktop expands enabled Native preset folders through the CLI profile loader; generated scopes, installations, and configuration participate in dependency checks and `disableAll`, but are never written to `rsh.profile.json`. Inventory computes boot retention from selected package metadata without deriving routes for active child rows. Inventory reports the exact stock model-title row as disabled when boot will disable that omitted row. An explicit `disabled: false` or any other config stays as saved, and enabling that exact row persists `disabled: false`. Listing does not rewrite the profile. Enable/disable candidates and changed mutations still derive and validate routes through the CLI loader, so a malformed optional child remains visible and can be disabled while malformed retained configuration blocks a change before the Host stops. Before a mutation, Desktop resolves selected Host entries in a fresh worker with the CLI loader's root launch-environment and `pluginInventory` Providers, the private carrier, scope-local SDK or ACP child-runtime launchers, and any missing subprocess or sandbox support rows the loader adds for enabled child modules; it validates Client metadata and bundles for browsers without importing Client entries in the Electron main process. Selected optional dependencies participate in ordering and cycle checks. `disableAll` retains the Desktop boot's required-provider closure; if that closure retains a preset manager or generated preset row, it also keeps that manager's active generated rows and their required Providers. Otherwise, an optional preset manager and its Providers can be disabled together. Native module changes use the existing Desktop package lock and Host restart path. After any failure following Host handoff, Desktop restores the original bytes of `rsh.profile.json` and `rsh.client.json`; package operations also restore `package.json` and `pnpm-lock.yaml`, reinstall that locked dependency graph, and restart the old Host. If restoration or restart fails, the profile requires explicit repair. Package install, update, and remove operations also write the pending marker. Applied means the Host is ready and the Client bundle was generated. Browser activation and mount errors remain GUI acceptance because the manager has no browser health channel.

The Native Host serves the selected Session Client capabilities at `/` and `/native.html`. Retired compatibility-plugin list and mutation actions are unavailable and report a localized message; Native profiles use `rshDesktop.plugins.native`.

Fresh profiles, exact starter conversion, reset, and development-project creation select the single canonical generation encoding under the shared Session root, including retained deletion payloads. An empty root selects `none`; mixed encodings or the obsolete flat live layout refuse before profile writes or Host stop. Existing Native profiles retain their configured encoding and do not scan the shared root during ordinary upgrades.

See the [Native Desktop module page decision](../../../.agents/notes/implemented/feature/2026-10-14-native-desktop-module-page.md) for request handling and inventory refresh in the renderer.

### Runtime and plugin activation

The signed `resources/dsh/desktop-runtime.json` binds the shell version, bundled Node version, platform, architecture, shared package versions, and final file inventory. Startup reads the metadata and checks shared package records. Release schema, shell version, target compatibility, and file integrity are verified during packaging. Core packages are never copied into profile storage or installed by pnpm at first launch.

1. The main window displays a local loading page before profile preparation or backend startup. A fresh profile creates its manifest and shared package links while preserving unrelated files, then starts the actual backend once. Unchanged startups reuse the profile without scanning installed plugin manifests.
2. A compatible application upgrade refreshes shared links in the current profile and checks enabled plugins’ peer requirements. Plugin files, configuration, versions, and lockfile remain in place; pnpm does not run.
3. A changed bundled Node version, platform, or architecture reinstalls the locked plugin graph with scripts disabled, validates and links host packages, then runs approved pending builds and validates again.
4. Plugin add, update, and remove operations use bundled pnpm and Desktop-owned package-manager state. Reserved host packages must be peers; nested copies and aliases of shared packages fail validation. Ordinary plugin dependencies must resolve inside the profile.
5. Native module changes stop the backend before modifying the current profile. Successful preparation starts the Host. Package or Host startup failures restore the recorded profile and package files when possible and report the error. Unfinished package operations retain a marker so the next launch retries the locked installation and pending builds. Desktop creates no staging directories or activation journals.

The loading page does not depend on the Host. Startup errors show a localized error type and sanitized configuration field path; pi-ai dictionary entries use their position in the configuration input. Desktop appends raw startup and backend error details, including Host stderr, to `app.getPath('logs')/desktop.log` and includes the path in state and error pages only when the write succeeds. If the write fails, the UI shows generic local-log advice. Renderer state contains only sanitized diagnostics and a path whose write succeeded. Backend retries report success only when the backend reaches `ready`; a failed retry leaves the sanitized backend error visible. Errors offer restart and reinstallation guidance. Resetting Desktop is offered only when packaged application resources support profile recovery; development and early initialization failures expose restart alone. The Native module manager remains available through the application menu. Runtime identity is checked before any backend starts.

Reset deletes every entry in `$RSH_HOME/profiles/desktop` except the held transaction lock, then initializes the built-in profile. It removes Desktop configuration and installed third-party packages without a backup. Shared tasks, settings, and the Harness-home `.env` are untouched. Shell resource and preload failures use a self-contained document with the same sanitized diagnostics and recovery actions; its controls do not require preload.

Package transactions hold `$RSH_HOME/profiles/desktop/lock` exclusively through pnpm process exit. Reset preserves the directory and its lock until initialization and Host startup finish. Shared links use directory symlinks on macOS/Linux and junctions on Windows; cleanup removes links without deleting their targets. Canonical filesystem paths identify shared packages, so Windows path casing alone does not trigger profile activation. Native builds follow the profile’s reviewed `allowBuilds` list; installing a new build-requiring package without approval in that list fails the transaction.

## Develop

`dev:desktop` builds the current Host, client bundles, Web frontend, and Electron shell, projects the built CLI and private Desktop Host packages with their workspace dependencies into a disposable desktop npm project, and launches Electron without downloading the packaged Node.js runtime or resolving RSH from npm:

```sh
pnpm run dev:desktop
```

Development Harness state defaults to `rsh/Programs/Desktop/.desktop-build/development/home`, the disposable npm project lives at `rsh/Programs/Desktop/.desktop-build/development/project`, and Electron browser data lives at `rsh/Programs/Desktop/.desktop-build/development/electron-user-data`. Sessions, settings, credentials, package links, and browser data therefore stay out of the user's normal Harness home. An explicit `RSH_HOME` replaces only the development Harness home. Renderer DevTools opens automatically; Main, Renderer, and RSH Host debugging listen on ports 9229, 9222, and 9230. `RSH_DESKTOP_MAIN_INSPECT_PORT`, `RSH_DESKTOP_RENDERER_DEBUG_PORT`, and `RSH_DESKTOP_HOST_INSPECT_PORT` replace those ports, while `RSH_DESKTOP_OPEN_DEVTOOLS=0` keeps the detached Renderer tools closed.

After an explicit build, `start:desktop` reconstructs the disposable project and launches the existing artifacts without building again:

```sh
pnpm run start:desktop
```

To run a native Desktop composition during development, use `pnpm run dev:desktop --native-profile <dir>` or `pnpm run start:desktop --native-profile <dir>`. The directory must contain `rsh.profile.json` and `rsh.client.json`, where `rsh.profile.json` has no row providing `application` or `hostConnection` (Desktop supplies them) and exactly one native Session controller; this option is development-only.

Workspace development runs the current CLI and private Desktop Host packages under the invoking Node.js and disables desktop package mutations. Its explicitly linked disposable profile is the only mode allowed to resolve bundles outside its own directory. Use an unpacked application to exercise the bundled Node.js, bundled pnpm, bundled RSH resources, plugin installation and repair paths.

<a id="package"></a>
## Package

Windows production dependency installation applies the repository's [node-pty patch](../../../patches/node-pty@1.2.0-beta.15.patch) and compiles its ConPTY addons from source under the bundled Node.js. The build host requires Python, Visual C++ build tools, and the matching Spectre-mitigated libraries. `VCToolsVersion` selects an installed toolset when the default lacks those libraries; missing libraries fail compilation. These tools are build-time prerequisites, not installed-application prerequisites.

Keep Windows source-build paths short: MSBuild can reject deeply nested pnpm paths even when Node can access them. Desktop production preparation uses a temporary hoisted dependency tree; it copies the compiled runtime into the target output after installation.

Windows runtime preparation requires `RSH_DESKTOP_BASH_DIR` to name an explicitly prepared Bash distribution. The [Windows Bash source owner](../../Core/native/windows-bash/README.md) defines its source preparation, build, and assembly inputs. Preparation replaces only the build-owned `runtime/bash` tree; packaged Windows Host processes prepend its `usr/bin` directory to their own PATH and reject missing Bash or MSYS DLL files. Development mode does not select this packaged directory, and the system PATH is unchanged.

The normal packaging path is one complete command. It performs release preparation before creating the host platform's installers and update metadata. Every target requires a reverse-DNS `RSH_DESKTOP_APP_ID`. macOS targets additionally require the electron-builder certificate qualifier in `RSH_DESKTOP_MACOS_SIGNING_IDENTITY`, its 10-character Apple Team ID in `RSH_DESKTOP_MACOS_TEAM_ID`, and one complete notarytool credential strategy. The App Store Connect API-key strategy uses these variables:

```sh
export RSH_DESKTOP_APP_ID='<reverse-DNS application ID>'
export RSH_DESKTOP_MACOS_SIGNING_IDENTITY='<certificate name without the Developer ID Application prefix>'
export RSH_DESKTOP_MACOS_TEAM_ID='<10-character Apple Team ID>'
export APPLE_API_KEY='<absolute path to the .p8 file>'
export APPLE_API_KEY_ID='<App Store Connect API Key ID>'
export APPLE_API_ISSUER='<App Store Connect issuer UUID>'
```

`prepare:desktop` is not a prerequisite:

```sh
pnpm run package:desktop
```

Release automation uses fixed target commands so runtime preparation, RSH preparation, and electron-builder receive the same platform and architecture:

```sh
pnpm run package:desktop:mac:arm64
pnpm run package:desktop:mac:x64
pnpm run package:desktop:win:x64
```

The macOS arm64 command requires Apple Silicon. The macOS x64 command runs on Intel macOS or Apple Silicon with Rosetta. The Windows x64 command requires Windows x64. Linux is not a supported Desktop release target.

On Apple Silicon, `package:mac:x64` needs `rustup target add x86_64-apple-darwin`, or a checked `darwin-x64` addon in `RSH_TURN_CONTROL_NODE`. Node and TypeScript still build for the host. Desktop ships only that architecture's addon. An explicit Desktop platform and architecture always passes Cargo `--target`, even when that pair matches this Node process, because a Rosetta x64 Node can see an arm64 Cargo host.

### Native assembly

Fixed-target package commands build the Native assembly. The [packaged dependency selection](scripts/prepare-package-set.ts) rejects Cordis and Typert dependencies. The retired compatibility assembly and any `--assembly` value other than `native` fail with a migration error naming `rsh/Docs/native-config-migration.md`.

Each target owns its packed package inputs, prepared runtime, package set, RSH tree, pnpm preparation state, unpacked application, update metadata, and final artifacts under `rsh/Programs/Desktop/.desktop-build/targets/<target>/`. The Node.js archive cache remains shared under `.desktop-build/downloads` because every archive name includes its version, platform, and architecture and is verified before extraction. A target build never consumes another target's mutable preparation state.

### Runtime file selection

Production packages first pass through npm's publication rules and dependency installation. [Desktop's file policy](scripts/runtime-file-policy.ts) then filters the immutable `resources/dsh/node_modules` copy before signing and integrity sealing. It omits TypeScript declarations, recognized JavaScript/CSS/TypeScript source maps, TypeScript build caches, Domino's test directory, selected native compiler outputs, node-pty prebuilds for other platforms, and turn-controller payloads for other architectures. It preserves runtime JavaScript, native modules and their DLL/EXE helpers, WASM, unknown assets, licenses, and notices. The policy does not alter npm tarballs, the bundled package manager, or user-installed plugin files.

The packaged application loads compiled JavaScript for RSH and its built-in plugins. Source-level debugger navigation and editor declarations remain available in development packages. [Copy-policy tests](tests/runtime-file-policy.spec.ts) cover exclusions and retained assets; `prepare:dsh` runs the [payload smoke](tests/fixtures/runtime-payload-smoke.mjs) under the bundled Node before the Host smoke and final inventory verification.

Windows release qualification also runs [native cleanup and replacement checks](scripts/smoke-windows.ps1) manually after the Desktop build. Set `$Electron` to the prepared Electron executable and `$Makensis`, `$SevenZip`, and `$PluginDir` to the pinned builder’s NSIS compiler, 7-Zip executable, and x86-unicode NSIS plugin directory. From the repository root, run the command below. It verifies Electron junction cleanup, installer scratch cleanup, and both locked-file replacement modes; it is not part of the unit-test lane.

```powershell
pwsh -NoProfile -File rsh/Programs/Desktop/scripts/smoke-windows.ps1 -Electron $Electron -Makensis $Makensis -SevenZip $SevenZip -PluginDir $PluginDir
```

### Upload updates

`RSH_DESKTOP_AUTO_UPDATE_ENV` selects `test` or `production` for both the URL embedded during packaging and the later COS upload; an absent value selects `test`. Test packaging requires its HTTPS origin in `DOWNLOAD_TEST_ORIGIN`, while the production origin remains `https://download.deepseek.com`. Upload additionally requires the selected deployment's COS bucket in `DOWNLOAD_TEST_COS_BUCKET` or `DOWNLOAD_PROD_COS_BUCKET`. The target path is `_/harness/desktop/stable/<target>/`, where `target` is `mac-arm64`, `mac-x64`, or `win-x64`.

The update destination and upload credentials follow the selected deployment:

| Environment | Public origin | COS bucket | COS credentials |
|---|---|---|---|
| `test` or unset | `DOWNLOAD_TEST_ORIGIN` | `DOWNLOAD_TEST_COS_BUCKET` | `DOWNLOAD_TEST_COS_SECRET_ID`, `DOWNLOAD_TEST_COS_SECRET_KEY` |
| `production` | `https://download.deepseek.com` | `DOWNLOAD_PROD_COS_BUCKET` | `DOWNLOAD_PROD_COS_SECRET_ID`, `DOWNLOAD_PROD_COS_SECRET_KEY` |

Package and upload one target under the same environment. For example, the default test deployment uses:

```sh
export DOWNLOAD_TEST_ORIGIN='https://desktop-updates.example.com'
pnpm run package:desktop:mac:arm64

export DOWNLOAD_TEST_COS_BUCKET='<test COS bucket>'
export DOWNLOAD_TEST_COS_SECRET_ID='<test COS SecretId>'
export DOWNLOAD_TEST_COS_SECRET_KEY='<test COS SecretKey>'
pnpm run upload:mac:arm64
```

Set `RSH_DESKTOP_AUTO_UPDATE_ENV=production` before packaging, then provide `DOWNLOAD_PROD_COS_BUCKET` and the production credential pair before running `upload:mac:arm64`, `upload:mac:x64`, or `upload:win:x64`. Packaging does not require a COS bucket or credentials. It explicitly disables electron-builder publishing, strips all four COS credential fields from its subprocesses, and writes a target completion record only after electron-builder and every signing or notarization hook succeeds. Upload requires that record to match the selected environment, target, public URL, and current RSH version; it also requires the root RSH version, Desktop version, channel metadata version, artifact names, sizes, and SHA-512 values to agree before it reads the selected COS credential pair. It uploads only that target's immutable versioned artifacts, uploads the version-derived channel metadata last with `no-cache`, and never deletes historical objects. Stable releases use `latest-mac.yml` or `latest.yml`; a prerelease such as `alpha` uses `alpha-mac.yml` or `alpha.yml`, matching electron-builder's emitted filename.

The macOS configuration uses the required release environment instead of accepting whichever certificate appears first in a keychain. It rejects empty values, a malformed Team ID, a signing identity that includes electron-builder's unsupported `Developer ID Application:` prefix, and incomplete notarization credentials. macOS packaging requires the configured identity and its private key. Runtime preparation applies that identity, a secure timestamp, and hardened runtime to every embedded Mach-O file; after signing the application, a deep strict check rejects any other leaf authority or Team ID before artifact creation. The fixed-target macOS installer commands create separate copies of the signed application and run two artifact lanes concurrently. One lane notarizes and staples the App before generating the ZIP and its update metadata. The other encloses its signed App copy in a signed DMG, then notarizes, staples, and verifies the DMG; its inner App has no individually stapled ticket. Both lanes must finish successfully before their artifacts reach the final directory and the release completion record is written. Directory-only commands also require notarization credentials and wait for Apple notarization and App stapling. The [parallel notarization decision](../../../.agents/notes/implemented/process/2026-09-09-parallel-macos-notarization.md) owns copy isolation and container ticket semantics. The private key can come from the login keychain or electron-builder's standard `CSC_LINK` input; ambient `CSC_NAME` and certificate discovery order do not select the release owner. Notary credentials may instead use electron-builder's complete Apple ID or keychain-profile strategy. The two macOS identity variables are also required when repeating the application check manually with `pnpm --dir rsh/Programs/Desktop run verify:mac-signature -- <path-to-app>`.

macOS signing visits real files without following Framework symlink aliases. PAK resources retain all shipped languages and are sealed by the enclosing Framework or application signature instead of receiving individual signatures. The [release policy](../../../.agents/notes/implemented/architecture/2026-08-25-electron-desktop-packaging-and-updates.md) owns the dependency patch and verification requirements.

Company proxies can accelerate uploads to Apple's notarization service. See the company internal documentation for configuration.

### Unsigned Windows test installer

On Windows x64, use the complete unsigned packaging command for local installation testing:

```sh
pnpm run package:desktop:win:x64:unsigned
```

The command requires `RSH_DESKTOP_APP_ID` and the normal build dependencies, including Python and Visual C++ build tools for native modules. Set `PYTHON` to the Python executable when it is absent from `PATH`. It writes the installer to `.desktop-build/targets/win-x64/unsigned-artifacts/`, omits automatic-update configuration, strips signing credentials, and creates no release completion record. It does not require EV credentials or an update origin. The signed packaging and upload commands retain their release requirements.

### Windows EV signing

Windows packaging fixes the 7-Zip filter to `BCJ` for compatibility with the bundled NSIS decoder. This preserves ARM64 binaries carried by dependencies in x64 installers; automatic ARM64 filtering produces entries that this decoder cannot extract.

NSIS removes its temporary extraction tree during installation, before the completion page or an automatic launch. The installed production packages remain ordinary files; startup does not extract them again. Installation still writes the complete application tree.

Ordinary Windows uninstall removes `resources/dsh` with the bundled Node and the Desktop-owned directory cleaner before NSIS removes the remaining application files. The cleaner handles long paths and unlinks directory junctions without deleting their targets. Missing Node or a cleanup error stops uninstall before registration removal; Node remains outside the cleaned tree so cleanup can be retried. Updated-install mode skips this hook and retains electron-builder's atomic move and rollback logic. The native smoke also checks missing Node, locked-file failure and retry, long paths, junction targets, and the upgrade skip; its optional `-Node` argument overrides the prepared Windows target's Node executable.

Windows release packaging requires `RSH_DESKTOP_WINDOWS_CER_FILE` to identify the public GlobalSign EV leaf certificate, `RSH_DESKTOP_WINDOWS_SIGNTOOL` to identify the SafeNet-compatible SignTool executable, `RSH_DESKTOP_WINDOWS_KEY_CONTAINER` to identify the matching private-key container, and `RSH_DESKTOP_WINDOWS_TOKEN_PIN` to contain the SafeNet Token Password. The certificate file remains outside source control, and the matching private key stays on the USB token. Set the four inputs before running the fixed Windows target:

```powershell
$env:RSH_DESKTOP_WINDOWS_CER_FILE = 'C:\path\to\server.cer'
$env:RSH_DESKTOP_WINDOWS_SIGNTOOL = 'C:\path\to\the\validated\signtool.exe'
$env:RSH_DESKTOP_WINDOWS_KEY_CONTAINER = '<SafeNet private-key container name>'
$env:RSH_DESKTOP_WINDOWS_TOKEN_PIN = '<SafeNet Token Password>'
pnpm run package:desktop:win:x64
```

Insert and unlock the token before packaging. The electron-builder hook passes each artifact to the CRLF `rsh/Scripts/windows-sign.cmd`, which invokes the configured SignTool once with `/f`, SafeNet `/kc "[{{PIN}}]=container"`, `/csp "eToken Base Cryptographic Provider"`, a SHA-256 file digest, and a DigiCert SHA-256 RFC 3161 timestamp. The hook never substitutes electron-builder's bundled SignTool and never retries a failed signing request. Windows release packaging fails instead of emitting unsigned artifacts when the SignTool, certificate, container, PIN, token, or signature is unavailable.

The PIN cannot contain `]`, a quote, or a line break because those characters delimit the SafeNet `/kc` value or its CMD argument. The CMD disables delayed expansion so a PIN containing `!` reaches SafeNet unchanged. Packaging withholds every `RSH_DESKTOP_WINDOWS_*` field from build and runtime-preparation subprocesses, gives electron-builder only the four configured inputs, gives the signing CMD only the validated signing fields in an otherwise scrubbed environment, clears those fields before SignTool starts, and redacts SignTool diagnostics. SafeNet still requires the PIN in the SignTool process command line. Inject it as an ephemeral secret only on a controlled self-hosted Windows runner with the physical token attached; never commit it, put it in `.env`, or persist it as a Windows user or system environment variable.

Create a runnable application directory instead of an installer by using the matching `:dir` command, such as:

```sh
pnpm run package:desktop:dir
pnpm run package:desktop:mac:arm64:dir
```

To inspect or troubleshoot the prepared host-target resources without invoking electron-builder, stop the same pipeline after preparation:

```sh
pnpm run prepare:desktop
```

This diagnostic command is an alternative stopping point, not the first half of a two-command build. A later `package:desktop*` command repeats the official build and preparation so it cannot consume stale RSH packages, runtime files, or RSH content.

Every package command builds the repository, packs the first-party production closures rooted at RSH and the private Desktop Host, and prepares target-specific Node and pnpm executables. `prepare:dsh` installs the production graph once at build time, copies materialized packages into `extraResources/dsh`, removes package-manager metadata, and writes `desktop-runtime.json` with shared package versions and final file hashes. On macOS it signs and verifies native files before inventory generation; electron-builder excludes this already-signed tree from nested re-signing. Resource mappings explicitly include `dsh/node_modules`, which the default root-directory filter omits; the copied inventory is checked before signing and again after signing. Signed installer, notarization, installed upgrade, and target-specific native-module qualification require the release environment.

An unpacked artifact contains Electron, the materialized RSH production tree, upstream Node.js and pnpm, and the shell application. Installer size and filesystem size differ; release qualification measures both, plus the profile’s plugin storage and first-launch latency. The runtime trades more application files for eliminating core package installation on the user’s machine.

## Updates

A packaged application checks its target-specific release stream ten seconds after the main window opens; the localized **Check for Updates…** menu item triggers the same check manually. An available release opens one native confirmation dialog. Accepting it waits for an in-flight check, downloads and verifies the signed Desktop release, stops the RSH child, and hands installation plus restart to electron-updater. The next launch displays the local loading page while reconciling the version-bound runtime.

If the installation handoff fails and the user has not requested an ordinary quit, Desktop restarts the Host, retains the available version, and reports the error so the user can retry.

Update failures are logged with their raw details. Update state exposes only a fixed error type and includes the log path only when the write succeeds; localized error dialogs show that type and either the path or generic local-log advice.

For installed-update qualification, snapshot the Session root before the update and verify it afterward:

```sh
pnpm --dir rsh/Programs/Desktop run verify:session-tree -- snapshot "$RSH_HOME/sessions" /tmp/sessions-before.json
pnpm --dir rsh/Programs/Desktop run verify:session-tree -- verify "$RSH_HOME/sessions" /tmp/sessions-before.json --allow-successor <current-version>
```

The verifier hashes every Session file, rejects changed or missing predecessors, and permits only the named current successor beside them. It does not prove application rollback or downgrade compatibility.

The manual and pull-request `Desktop Windows installer smoke` GitHub Actions workflow builds unsigned installers for a previous and candidate ref, installs them in sequence on a Windows runner, verifies the packaged dsh runtime and native-headless profile, and checks Session-file preservation. It does not qualify signed auto-update metadata or GUI task approval.

Signed packaging emits generic-provider channel metadata for the deployment selected by `RSH_DESKTOP_AUTO_UPDATE_ENV`. NSIS differential packages and the macOS ZIP target allow electron-updater to reuse unchanged blocks; the manually installed DMG is notarized without a blockmap because it is not a macOS updater payload. The runtime and shell still form one signed Desktop release. macOS signing and notarization credentials use electron-builder's standard environment; Windows EV signing uses the public certificate, validated SignTool, SafeNet container, and runner PIN described above. The required Desktop release environment selects the application and platform signature identities that the build verifies.

## Low-level development overrides

An unpackaged Electron process uses `.desktop-build/development/project` under its application directory as its development project. `RSH_DESKTOP_NODE_BINARY`, `RSH_DESKTOP_PNPM_ENTRY`, and `RSH_DESKTOP_RSH_DIR` select explicit runtime resources. Packaged applications ignore these variables, resolve signed resources from `process.resourcesPath`, and use the managed Desktop profile.

## Known limitations

- The Web "Open In..." action is disabled in Desktop because its host plugin requires HTTP routes; Desktop does not provide a `webServer`.
- Release signing, notarization, update hosting, and previous-version installed-artifact qualification require the production release environment.
- Desktop plugins with dependency lifecycle scripts are rejected unless their package appears in the desktop project's reviewed `allowBuilds` policy.
- The desktop shell shares sessions, settings, credentials, workspaces, and storage under `$RSH_HOME` with the RSH CLI, while executable packages, plugin activation, lockfiles, and package-manager state remain separate.
