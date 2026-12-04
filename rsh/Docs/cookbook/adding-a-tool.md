# Tool authoring reference

English | [中文](adding-a-tool.zh.md)

Register a scoped tool through the Native tool service. Its schema describes validated JSON arguments. The Program records the accepted call, and the tool returns typed content and an error flag.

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

[Related reference](../subsystems/tools.md)
