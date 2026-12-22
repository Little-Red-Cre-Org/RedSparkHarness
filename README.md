# RedSpark Harness

English | [中文](README.zh.md)

**Everything is a Module.**

RedSpark Harness (RSH) is a modular agent runtime developed by Little Red Cre. Its desktop app connects a model provider to a local workspace so you can delegate tasks, review tool actions, and resume Sessions from their history.

A Native profile selects the modules an application loads. Model providers, tool execution, approvals, and Session persistence have their own implementations that the desktop app assembles. See the [Native architecture](rsh/Docs/architecture.md).

RSH is in developer preview. Read the [safety notice](SAFETY.md) before running it.

<a id="run"></a>

## Run

Use a Desktop build for your platform, or run the application from a source checkout. The [Desktop package README](rsh/Programs/Desktop/README.md) covers the runtime and packaging.

<a id="run-from-source"></a>

### Run from source

Use Node.js `^22.19.0 || >=24.0.0`, the repository's pinned pnpm, and the native build tools listed in the [development guide](rsh/Docs/development.md#prerequisites).

```sh
git clone https://github.com/Little-Red-Cre-Org/RedSparkHarness.git
cd RedSparkHarness
pnpm install
pnpm run build
pnpm run start:desktop
```

In the app, open **Settings → Models**, configure a provider, then choose a workspace. See the [quick start](rsh/Docs/user/guide/index.md) and [model configuration guide](rsh/Docs/user/guide/providers.md).

## Development

Start with the [development guide](rsh/Docs/development.md), [Native architecture](rsh/Docs/architecture.md), and [package map](rsh/README.md). Repository instructions are in [AGENTS.md](AGENTS.md).

After a source build, launch the Host and Client in a browser for development:

```sh
pnpm dsh --profile native-web
```

Open the local URL printed by the launcher. See the [CLI reference](rsh/Programs/CLI/reference/README.md) for profiles, overlays, and configuration inspection. See the [testing guide](rsh/Docs/testing.md) to select checks for your change.

The RSI engine and its design documentation live in this repository. See the [RSI documentation](rsi/docs/README.md).

## Contributing

External pull requests are welcome. Report bugs, discuss ideas, or share modules in [GitHub Issues](https://github.com/Little-Red-Cre-Org/RedSparkHarness/issues). See the [contribution guide](CONTRIBUTING.md) for pull requests.

## Citation

```bibtex
@misc{redspark-harness,
  title = {RedSpark Harness},
  author = {{Little Red Cre}},
  url = {https://github.com/Little-Red-Cre-Org/RedSparkHarness},
}
```

## Attribution and licenses

This repository includes material from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) under its [MIT license and copyright notice](LICENSE-UPSTREAM-MIT.txt). Original RedSpark material by Little Red Cre uses the [RedSpark Restricted Evaluation License with the NO CLAUDE Exclusion](LICENSE-REDSPARK-RESEARCH.txt). See [LICENSING.md](LICENSING.md) for scope and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for dependency notices.
