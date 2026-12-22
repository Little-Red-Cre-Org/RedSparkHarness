# Agent Note: RedSpark 评估材料的 NO CLAUDE 排除条款

Status: implemented

[English](2026-12-22-redspark-no-claude-exclusion.md) | 中文

## Problem

[RedSpark 评估许可](../../../../LICENSE-REDSPARK-RESEARCH.txt)需要针对其中定义的 Anthropic 相关主体保留权利，同时仅授权私下评估。未来发行的授权条件也须保留该排除条款。

## Decision

RedSpark 许可对 Little Red Cre 有权许可的材料采用[固定版本的 MITNC 模板](https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE)中的排除条款和下游义务。该排除条款适用于评估授权，也适用于将来依照[发布条件](../../../../LICENSING.md#conditions-for-a-future-release-on-mit-derived-terms)作出的 MIT 衍生授权。

## Alternatives considered

- **采用完整的 MITNC 许可。** 该许可的授权范围会超出私下评估。
- **保留未来按未经修改的 MIT 许可授权的条件。** 该授权会允许被排除主体使用指定材料。

## Consequences

[ACP child 软件包](../../../../rsh/Modules/Official/subagent/acp-child/LICENSE-REDSPARK-RESEARCH.txt)依照[软件包许可规则](2026-10-13-dsh-package-research-license-exception.zh.md)附带一份逐字节一致的评估许可。[许可说明](../../../../LICENSING.md)阐明评估许可与上游许可、软件包单独许可及既有授权如何各自适用。

[CLI 软件包](../../../../rsh/Programs/CLI/LICENSE)和 [Python 客户端 wheel](../../../../rsh/Programs/SDK/python/sdk/LICENSE)随附各自独立的 MIT 条款。[ACP child 许可索引](../../../../rsh/Modules/Official/subagent/acp-child/LICENSE)和 [Python 运行时 wheel 许可索引](../../../../rsh/Programs/SDK/python/sdk-runtime/LICENSE)分别标示适用评估许可及其他独立许可的材料。运行时 wheel 以自定义许可标识描述组合产物，并逐字节校验元数据所列的许可文件。
