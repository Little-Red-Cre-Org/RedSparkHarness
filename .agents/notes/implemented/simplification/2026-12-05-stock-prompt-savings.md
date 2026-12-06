# Agent Note: Stock prompt, shell preview, and local titles

Status: implemented

English | [中文](2026-12-05-stock-prompt-savings.zh.md)

## Problem

Work and Creation requests repeated the PTC `tools:sdk` declarations because that section was registered on the prompt Provider root. Long foreground `bash` and `pwsh` results stayed inline up to the 50000-byte spill cap, and the spill locator sits outside the workspace, so `read` denies it. Stock Desktop, Web, and TUI profiles also called a model for every new title.

## Decision

`tools:sdk` registers in the code-runtime installation scope. PTC still receives its declarations and tool bindings. Sibling scopes, including stock Work and Creation, do not. Builtin `run_code` there still accepts only `{ "program": string }` and runs with no tool bindings.

Headless compares a stored system prompt with the current render. It renders the remembered root section only when stored text exists and does not match that render. Resume continues only for the current render or that exact legacy render, after the existing `{{variable}}` interpolation.

Stock `session-title-llm` rows whose config matches the shipped numbers and omit `disabled` are disabled on load. `disabled: false` or any other config stays enabled. New native-web and native-tui templates install the row with `disabled: true`.

The stock spill policy keeps `maxInlineBytes` at 50000 and sets `toolInlineBytes` for `bash` and `pwsh` to 8192. A named tool over its cap saves the full formatted UTF-8 with `attachments.saveFile` and records a `file` block beside the head/tail preview in the same tool result. Request assembly projects that block to a path, and `read` admits it through `fileAttachmentsIn`. A missing attachment store or a failed save keeps `maxInlineBytes`: text within that cap stays inline, and text above it uses the existing spill notice. The lower cap applies only after the admitted file is saved. Other tools and nested `run_code` log copies keep the `maxInlineBytes` spill path. Spill storage keeps its private default root. The canonical tool value stays complete.

## Alternatives considered

**Put the spill file under the harness home.** `read` still denies a path outside the workspace. Moving the store would only satisfy a scratch-directory prefix check.

**Append a separate user message for the file.** `fileAttachmentsIn` and `projectFilesToText` already walk file blocks nested in a tool result, so the same result carries the preview and the admitted file.

**Accept any stored prompt that contains the old SDK heading.** That would bypass the resume comparison for edited prompts.

## Consequences

Fresh Work and Creation prompts omit the repeated declarations. An old stored prompt that is exactly the former root render still resumes unchanged. PTC behavior is unchanged. Stock sessions use the deterministic title unless the model-title row is explicitly enabled. Long `bash` and `pwsh` results stay within 8192 bytes of preview text when the admitted attachment is saved, and the full text is readable through that attachment. The Bash card keeps the terminal exit row for that text and names the file in the expanded row. A spill notice still uses the generic row. If that attachment cannot be saved, results stay inline through 50000 bytes and spill only above that cap. Other tool results still spill at 50000 bytes.
