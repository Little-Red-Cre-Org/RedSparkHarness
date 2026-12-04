# 构建 Native 插件

[English](index.md) | 中文

Profile 通过包名和 Native 入口安装包。导出类型化插件并在 `package.json.dsh.native` 声明匹配元数据。从一项 Host 安装开始，通过 `dsh` 命令运行 profile。

```ts
import type { NativePlugin } from '@redspark/rsh-native-runtime'

export const plugin = {
  apiVersion: 1,
  name: 'example-tool',
  targets: ['host'],
  requires: ['tools'],
  provides: [],
  resolve: () => context => {
    const tools = context.require('tools')
    context.effect(tools.register({
      schema: {
        name: 'example_status',
        description: 'Report the example status.',
        parameters: { type: 'object', additionalProperties: false },
      },
      async execute() {
        return { content: [{ type: 'text', text: 'Ready' }], isError: false }
      },
    }, context.scope))
  },
} satisfies NativePlugin
```

[相关参考](../../../cookbook/adding-a-package.zh.md)
