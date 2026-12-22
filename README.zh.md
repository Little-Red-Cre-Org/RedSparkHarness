# RedSpark Harness

[English](README.md) | 中文

**一切都是模块。**

RedSpark Harness（RSH）是 Little Red Cre 开发的模块化 Agent 运行时，提供面向本地工作区的桌面应用。配置模型、选择工作区后，可以让 Agent 执行任务、查看工具操作，并从会话历史继续工作。

Native profile 选择应用加载的模块。模型接入、工具执行、权限审批和会话持久化都有各自的实现，桌面端负责将这些能力组合成应用。详见 [Native 架构](rsh/Docs/architecture.zh.md)。

RSH 处于开发者预览阶段。运行前请阅读[安全说明](SAFETY.zh.md)。

<a id="run"></a>

## 运行

可以使用适合当前平台的桌面构建产物，也可以从源码运行。[桌面端 README](rsh/Programs/Desktop/README.zh.md)介绍运行时和打包方式。

<a id="run-from-source"></a>

### 从源码运行

使用 Node.js `^22.19.0 || >=24.0.0`、仓库固定版本的 pnpm，以及[开发指南](rsh/Docs/development.zh.md#prerequisites)列出的原生构建工具。

```sh
git clone https://github.com/Little-Red-Cre-Org/RedSparkHarness.git
cd RedSparkHarness
pnpm install
pnpm run build
pnpm run start:desktop
```

进入应用后，打开**设置 → 模型**配置服务商，然后选择工作区。参见[快速入门](rsh/Docs/user/guide/index.zh.md)和[模型配置指南](rsh/Docs/user/guide/providers.zh.md)。

<a id="development"></a>

## 开发

从[开发指南](rsh/Docs/development.zh.md)、[Native 架构](rsh/Docs/architecture.zh.md)和[包目录](rsh/README.zh.md)入手。仓库开发规则见 [AGENTS.md](AGENTS.md)。

完成源码构建后，可在浏览器中启动 Host 与 Client 进行开发：

```sh
pnpm dsh --profile native-web
```

打开启动器打印的本地地址。Profile、配置覆盖和查看有效配置的方式见 [CLI 参考](rsh/Programs/CLI/reference/README.zh.md)。按修改范围选择[测试指南](rsh/Docs/testing.zh.md)中的检查项。

RSI 引擎及相关设计位于本仓库。参见 [RSI 文档](rsi/docs/README.zh.md)。

## 参与贡献

欢迎提交外部 PR。问题反馈、建议和模块分享请使用 [GitHub Issues](https://github.com/Little-Red-Cre-Org/RedSparkHarness/issues)。提交方式见[贡献说明](CONTRIBUTING.zh.md)。

## 引用

```bibtex
@misc{redspark-harness,
  title = {RedSpark Harness},
  author = {{Little Red Cre}},
  url = {https://github.com/Little-Red-Cre-Org/RedSparkHarness},
}
```

## 来源与许可证

本仓库包含来自 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的上游内容，适用其 [MIT 许可与版权声明](LICENSE-UPSTREAM-MIT.txt)。Little Red Cre 创作的 RedSpark 内容适用[含 NO CLAUDE 排除条款的 RedSpark Restricted Evaluation License](LICENSE-REDSPARK-RESEARCH.txt)。适用范围见[许可说明](LICENSING.md)，依赖声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
