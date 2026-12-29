# 参与 RedSpark Harness 贡献

[English](CONTRIBUTING.md) | 中文

RedSpark Harness 欢迎外部贡献者提交 PR。

## 提交 Issue

请在本仓库的 [GitHub Issues](https://github.com/Little-Red-Cre-Org/RedSparkHarness/issues) 报告问题、提问、讨论想法或分享模块。报告 Bug 时，请注明运行平台、RSH 版本与复现步骤。

## 提交 PR

不同材料适用的条款见[项目许可说明](LICENSING.md)。如果拟议改动需要按条款另行取得许可，可以先在 Issues 中与维护者讨论。

向 `main` 提交 [Pull Request](https://github.com/Little-Red-Cre-Org/RedSparkHarness/pulls)。在说明中写明改动内容和已运行的检查，并链接相关 Issue。

如何搭建环境见[开发指南](rsh/Docs/development.zh.md)。按改动范围选择[测试指南](rsh/Docs/testing.zh.md)中的检查项。

## 首次本地检查

执行 `pnpm install` 后，请运行 `pnpm run doctor`。对于基于 `origin/main` 的分支，运行 `pnpm run check:scope -- --base origin/main` 可获取聚焦的检查建议。纯文档变更可先运行 `pnpm run test:docs`；必需 CI 仍然适用。
