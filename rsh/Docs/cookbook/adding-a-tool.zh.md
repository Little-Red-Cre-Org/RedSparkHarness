# 工具编写参考

[English](adding-a-tool.md) | 中文

通过 Native 工具服务注册作用域工具。架构描述经过验证的 JSON 参数。Program 记录已接纳的调用，工具返回类型化内容和错误标记。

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

[相关参考](../subsystems/tools.zh.md)
