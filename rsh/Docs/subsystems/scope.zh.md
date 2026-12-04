# Native Scopes

[English](scope.md) | 中文

[Native Scope](../../Core/runtime-diagnostics/native-runtime/README.zh.md) 标识已安装的可见域。注册作用域及其后代可以看到贡献。具名贡献解析到最近的注册祖先，随后应用所属包的选择规则。

## 所有权

Host 安装项持有副作用的释放器。选定的 Program 持有各 Agent 的生命周期，并在该 Agent 关闭时释放其贡献。调用者通过选定的能力注册，例如[工具](tools.zh.md)、[提示词区段](system-prompt.zh.md)或[命令](commands.zh.md)。
