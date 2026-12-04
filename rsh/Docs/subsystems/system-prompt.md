# System Prompt

English | [中文](system-prompt.zh.md)

The [Native prompt registry](../../Engine/core/native-prompt/README.md) orders the sections visible to the active Agent. Contributions can supply complete sections, text variables, and runtime context. Each configured variable resolves before the resulting model-visible message is logged.

## Model request

[Headless](../../Engine/core/native-headless/README.md) captures the selected tool schemas and admitted context before dispatch. System prompt updates and runtime context are recorded in the [Session](session.md). Request reconstruction uses that log.
