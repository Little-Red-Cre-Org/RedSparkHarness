# Quick start

English | [中文](index.zh.md)

[Start Desktop](../../../../README.md#run). The same steps apply to the [Native Web development profile](../../../../README.md#development).

## Configure a model

Open **Settings → Models**, enter a [DeepSeek API key](https://platform.deepseek.com/), and save it. The model route becomes usable immediately without restarting the server.

The [model configuration guide](./providers.md) covers other providers and custom OpenAI-compatible endpoints.

## Choose a workspace

Click **Choose workspace**, add your project directory, and select it. The Session composer becomes available after you select a workspace.

## Run a task

Start a session and send:

> Summarize this repository and identify its main packages.

The agent can read and edit workspace files, run commands, delegate work, and maintain a plan. The app asks before operations that require approval under the current permission policy.

## Continue

- [Configure models](./providers.md)
- [Use the Python SDK](./python-sdk.md)
- [Use other CLI modes](../../../Programs/CLI/README.md)
- [Develop a plugin](../develop/basic/index.md)
