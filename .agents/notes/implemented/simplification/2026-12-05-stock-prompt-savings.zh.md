# Agent Note：库存提示词、shell 预览与本地标题

Status: implemented

[English](2026-12-05-stock-prompt-savings.md) | 中文

## Problem

Work 和 Creation 请求重复携带 PTC 的 `tools:sdk` 声明，因为该段注册在提示词 Provider 的根作用域。过长的前台 `bash` 和 `pwsh` 结果一直内联到 50000 字节的 spill 上限，而 spill 定位路径在工作区之外，`read` 会拒绝它。库存 Desktop、Web 和 TUI profile 还会为每个新标题调用一次模型。

## Decision

`tools:sdk` 注册在 code-runtime 的安装作用域。PTC 仍然收到声明和工具绑定。同级作用域，包括库存 Work 和 Creation，不会收到。那里的内置 `run_code` 仍只接受 `{ "program": string }`，并且不绑定工具。

Headless 把已存储的系统提示词与当前渲染比较。只有已存储文本存在且与该渲染不一致时，才渲染记住的根段。续接只在当前渲染或那次精确的旧渲染上继续，比较前仍使用既有的 `{{variable}}` 插值。

配置与发行数字一致且省略 `disabled` 的库存 `session-title-llm` 行会在加载时禁用。`disabled: false` 或其他配置保持启用。新的 native-web 和 native-tui 模板以 `disabled: true` 安装该行。

库存 spill 策略保持 `maxInlineBytes` 为 50000，并把 `bash` 和 `pwsh` 的 `toolInlineBytes` 设为 8192。被点名的工具超过自己的上限时，用 `attachments.saveFile` 保存完整格式化 UTF-8，并在同一次工具结果里把 `file` 块放在首尾预览旁边。请求组装把该块投影成路径，`read` 通过 `fileAttachmentsIn` 接纳它。附件存储缺失或保存失败时保持 `maxInlineBytes`：不超过该上限的文本仍内联，超过它的文本使用既有 spill 通知。更低上限只在已接纳文件保存成功后生效。其他工具和嵌套 `run_code` 日志副本仍走 `maxInlineBytes` 的 spill 路径。Spill 存储保持私有默认根。工具的规范值保持完整。

## Alternatives considered

**把 spill 文件放到 Harness home。** `read` 仍会拒绝工作区外的路径。移动存储只会满足临时目录前缀检查。

**为文件另附一条用户消息。** `fileAttachmentsIn` 和 `projectFilesToText` 已经遍历工具结果里的 file 块，因此同一次结果就能同时携带预览和已接纳的文件。

**接受任何包含旧 SDK 标题的已存储提示词。** 这会让被改过的提示词绕过续接比较。

## Consequences

新的 Work 和 Creation 提示词不再重复那些声明。与旧根渲染完全一致的已存储提示词仍按原文续接。PTC 行为不变。库存会话使用确定性标题，除非模型标题行被显式启用。已接纳附件保存成功时，过长的 `bash` 和 `pwsh` 结果把预览文本限制在 8192 字节内，全文可通过该附件读取。 Bash 卡片为这段文本保留 terminal 退出行，并在展开后写明文件名。spill 通知仍使用通用行。该附件无法保存时，结果在 50000 字节以内保持内联，只有超过该上限才 spill。其他工具结果仍在 50000 字节处 spill。
