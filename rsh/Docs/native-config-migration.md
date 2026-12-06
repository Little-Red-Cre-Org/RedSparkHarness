# Native configuration migration

English | [中文](native-config-migration.zh.md)

Use this reference when a profile selects the Native CLI runtime and older profile fields, `settings.yaml` values, or launch variables need a native destination. Native startup reads legacy settings before loading plugins, migrates only the supported values below, and leaves `settings.yaml` unchanged.

## Profile runtime markers

New profiles named `headless`, `sdk`, `acp`, or `rsh` initialize as `native-headless`, `native-sdk`, `native-acp`, or `native-tui`, respectively, while keeping the requested profile directory name. The eight `native-*` names remain explicit aliases. The launcher refuses the profile name `web` and its `--from-default-profile` template on boot, dump, and template creation; the browser deployment entry is retired and `--profile native-web` is the remaining Native Web profile. The launcher also refuses `sdk-minimal`; use `--profile sdk`. Existing directories are not rewritten. Any other missing name is not created; the launcher reports that the profile does not select Native execution. For an existing `package.json`, the runtime resolver honors its profile marker without rewriting the profile: a native marker selects Native. `runtime: "legacy"` or a `dsh.profile.bundles` array reports legacy, which the launcher refuses. A manifest with neither a valid native marker nor a legacy bundle array fails with instructions to declare `runtime: "native"` and `config: "rsh.profile.json"`. A bundle array with `config` or `configReload` and no runtime marker also fails. A legacy marker cannot include `config` or `configReload`; a native marker requires `config: "rsh.profile.json"` and cannot include Cordis `bundles` or `patchReload`.

The Native CLI checks configuration for installed, enabled plugins in `rsh.profile.json` and the Client profile selected by an installed `@redspark/rsh-native-web-host` `config.projectDir`. Without that Host installation, the profile has no Client surface. It checks a settings key only when its owning plugin is installed. A profile without the settings-file Provider has no `settings.yaml` checks. Profile templates and the legacy app-boot initializer write explicit runtime markers when they initialize a profile.

`--from-default-profile <template>` copies one shipped Native template into a new custom profile directory; the template may be a standard alias or an explicit `native-*` name. The target must be a non-shipped name, and its directory must be absent or empty. The launcher writes `rsh.profile.json`, the runtime marker, and, for `native-web`, `rsh.client.json`; it writes no Cordis bundle list, `cordis.patch.yml`, or pnpm workspace. Every shipped template name now creates a Native profile.

## Plugin-set differences

Move an existing profile to a valid Native manifest and `rsh.profile.json`. Renaming a directory does not convert its files. Electron owns the reserved `desktop` profile.

`sdk` becomes `native-sdk`. On non-Windows it installs `@redspark/rsh-tool-bash-persistent` with sandbox mode `danger-full-access` (`rsh/Programs/CLI/src/native-profile-template.ts:108-117`). Windows installs `@redspark/rsh-tool-pwsh-persistent` instead. The refused `sdk-minimal` bundle declares both persistent shell packages. `@redspark/rsh-tool-str-replace-editor` has no `./native` export, so no shipped template installs it.

`native-sdk` and `native-acp` return before the shared tool rows (`rsh/Programs/CLI/src/native-profile-template.ts:263`). A new `sdk` directory therefore has no file tools, web search or fetch, skill tool, goal tools, todo tool, plan mode, spill policy, session-title fallback, settings file, telemetry, or approval plugin. Its filesystem installation is `@redspark/rsh-fs-local`. The retired Cordis SDK template installed these features through its shared base bundle.

`native-headless`, `native-web`, and `native-tui` install `@redspark/rsh-code-runtime-process-sandbox` (`rsh/Programs/CLI/src/native-profile-template.ts:459`). `native-sdk` and `native-acp` return before that row. No shipped template installs `@redspark/rsh-experimental-code-runtime-python`.

`native-web` and `native-tui` install Minimal as its own scope. The standing row keeps only the platform persistent shell (`bash` or `pwsh`), skips compaction, and the persona row is the fixed complete prompt `You are a helpful software engineer assistant.` with runtime context suppressed. That scope does not load `rsh/Engine/preset/agent-presets/presets/minimal/agent.cordis.yml`.

## `settings.yaml` values

The settings document path follows the active `@redspark/rsh-settings-file` installation config after ordered `--patch` overlays. Surface selection also uses that effective composition. Supported migrations write to the original persistent Native profile or Client JSON file only when the target is unset; patch files are never written. A target already equal to the migration value is skipped. Any other persisted target value stops startup with both values and the exact source and target file keys in the conflict diagnostic. The CLI validates all selected migrations before writing either file and prints one stderr line for each value it writes.

A saved headless profile that already installs the stock capability rows and has no `agent-presets` row keeps that roster in memory. Its `settings.yaml` `agent-presets.default` stays with the Native settings provider, where `minimal` and `ptc` are read as `standard`. An effective `--patch` default of `minimal` or `ptc` matches the migrated `standard` value. A custom id that differs from the persisted target reports the existing migration conflict. A `--patch` that inserts the whole `@redspark/rsh-agent-presets` installation is not written back: a retired default in that overlay still runs as `standard`, and a custom overlay default keeps precedence over a stored retired id.

| Legacy setting | Checked when this plugin is installed | Native handling |
|---|---|---|
| `llm-pi-ai` | `@redspark/rsh-llm-pi-ai` | Leave it in `settings.yaml`; Native pi-ai reads the same namespace and validates its fields. |
| `web-search-deepseek` | `@redspark/rsh-web-search-deepseek` | Leave it in `settings.yaml`; the Native provider reads the same namespace. |
| `ui-conversation.busyEnter` | `@redspark/rsh-native-web-session-controller` | Leave it in `settings.yaml`; Native Web reads the same field. |
| `agent-default-model.provider` | `@redspark/rsh-native-web-session-controller` | Leave it in `settings.yaml`; Native Web reads the same field. |
| `agent-default-model.model` | `@redspark/rsh-native-web-session-controller` | Leave it in `settings.yaml`; Native Web reads the same field. |
| `agent-default-model.reasoningEffort` | `@redspark/rsh-native-web-session-controller` | Error: this field is deleted; remove it. |
| `agent-presets.default` | `@redspark/rsh-agent-presets` | Migrate a ready preset id to that installation's `config.default` in `rsh.profile.json`; error when the id is missing or still uses `agent.cordis.yml`. |
| `permission.defaultPreset` | `@redspark/rsh-native-sandbox-policy` | Migrate `read-only` or `workspace-write` to sandbox `config.mode` and approval `config.policy: "ask"`; migrate `danger-full-access` to sandbox `config.mode` and approval `config.policy: "never"`. Other values error. |
| `locale.preference` | `@redspark/rsh-client-locale` in `rsh.client.json` | Migrate `en` or `zh` to Client `config.locale`. Leave `system` unset so the Client follows the browser language; an explicitly set Native locale conflicts. Other values error. |
| `ui-theme.preference` | `@redspark/rsh-client-ui-theme` in `rsh.client.json` | Migrate `light`, `dark`, or `system` to Client `config.preference`. |
| `llm-deepseek` | `@redspark/rsh-llm-deepseek` | Error: move provider values to `llm-pi-ai.providers`, or install `@redspark/rsh-llm-deepseek` and put them in its `rsh.profile.json` installation config. |
| `agent-loop.maxParallelToolCalls` | `@redspark/rsh-native-agent` | Error: Native has no parallel-call limit setting; remove this key. |
| `subagent-model-selection.*` | `@redspark/rsh-tool-subagent` | Error: move `provider` and `model` to that installation's `config.provider` and `config.model`; remove `enabled` and `allowedModels`, which have no Native equivalent. |
| `agent-presets.modeSelectionEnabled` | `@redspark/rsh-agent-presets` | Error: this field is deleted; remove it. |
| `shell` | `@redspark/rsh-bash-sandbox`, `@redspark/rsh-pwsh-sandbox`, `@redspark/rsh-bash-local`, or `@redspark/rsh-pwsh-local` | Error: remove this namespace; set the applicable Native shell config on the selected installation. |
| `ui-theme.fontSize` | `@redspark/rsh-client-ui-theme` in `rsh.client.json` | Error: it has no persistent Native profile setting; remove it. |
| `ui-chat.transcriptView` | `@redspark/rsh-client-ui-chat` in `rsh.client.json` | Error: this field is deleted; remove it. |
| `ui-pet` | `@redspark/rsh-client-ui-pet` in `rsh.client.json` | Error: this namespace is deleted; remove it. |
| `ui-onboarding` | `@redspark/rsh-client-ui-settings-general` in `rsh.client.json` | Error: this namespace is deleted; remove it. |

Unlisted namespaces and fields are not migration inputs. A conflict leaves both Native files untouched. The migration never deletes or edits the old settings document, so a legacy profile can continue to use it.

## Launch environment

The Native CLI checks the inherited process layer for process-only variables below. `.env` files continue to reject bootstrap-only `RSH_*` variables before profile startup.

| Variable | Checked when this plugin or app is installed | Native handling |
|---|---|---|
| `RSH_PERMISSION_MODE` | `@redspark/rsh-native-sandbox-policy` | Error: remove it and set sandbox `config.mode` plus approval `config.policy` in `rsh.profile.json`. |
| `RSH_TOOLS_MODE` | `@redspark/rsh-native-headless` or `@redspark/rsh-native-web-host` | Error: select tools through `rsh.profile.json` installations and remove this variable. |
| `RSH_CONTEXT_WINDOW` | `@redspark/rsh-llm-pi-ai` | Error: this variable is deleted; set the provider context window in that installation's `config.providers.<provider>.models[].contextWindow`. |
| `RSH_SYSTEM_PROMPT` | `@redspark/rsh-native-sdk-server` | Error: this variable is deleted; remove it. |
| `RSH_MAX_TOKENS_AS_SUCCESS` | `@redspark/rsh-native-sdk-server` | Error: this variable is deleted; remove it. |
| `RSH_TUI_BG` | `@redspark/rsh-native-tui` | Error: this variable is deleted; remove it. |
| `RSH_TELEMETRY_MODE` | `@redspark/rsh-session-telemetry-otel` | `DISABLED` passes through; other values error and must move to installation `config.mode`. |
| `RSH_TELEMETRY_OTLP_URL` | `@redspark/rsh-session-telemetry-otel` | Error: set installation `config.exporter.url` in `rsh.profile.json`. |
| `CORDIS_SHARED` | Every Native CLI launch | Error: Native does not use the Cordis Loader; remove this variable. |
Native CLI startup refuses a nonempty `$RSH_HOME/profiles/<name>/cordis.yml` and nonempty Cordis patch files. Native `--patch` accepts only `{formatVersion:1, installations:[…]}` JSON. `--dump-config` does not run the settings migration.

Native `--patch` rows also insert installations. A row carrying `plugin` and `scope` appends a new installation, must use an unused id, and must target a declared scope; a row without `plugin` updates the existing installation named by `id`. One patch names each installation once.

## Global proxy

Native CLI startup resolves the process proxy from the launch environment snapshot and installs it before loading profile plugins. The same global dispatcher covers Native model and tool HTTP requests. Overlapping launches share one installation, which the last Host shutdown releases. See the [network proxy guide](user/guide/network-proxy.md) for the supported proxy variables and routes.

## Resolve a conflict

Use the exact source or target file and key named in the conflict diagnostic. Keep the Native value by removing the matching legacy setting, or set the Native key to the value produced by that legacy setting and start again. The migration document describes the source setting and Native target for each supported key.

See the [CLI behavior reference](../Programs/CLI/reference/README.md) for profile startup and patch behavior.
