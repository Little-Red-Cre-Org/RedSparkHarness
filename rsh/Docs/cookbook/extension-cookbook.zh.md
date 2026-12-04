# Native 扩展模式

[English](extension-cookbook.md) | 中文

能力代码位于声明所需服务的插件。通过选定服务注册工具和提示词贡献。通过安装上下文订阅活动事件，并使用 Session 所有者记录持久输入和结果。

<a id="extension-points"></a>

## 安装与注册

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

[相关参考](../architecture.zh.md)
