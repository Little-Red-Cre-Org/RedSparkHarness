# 构建工具

[English](tool.md) | 中文

声明工具名、面向模型的说明和 JSON 参数架构。通过工具服务为安装作用域注册工具。所属安装停止时，副作用释放贡献。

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

[相关参考](../../../cookbook/adding-a-tool.zh.md)
