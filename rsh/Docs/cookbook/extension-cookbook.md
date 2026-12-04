# Native extension patterns

English | [中文](extension-cookbook.zh.md)

Place capability code in a plugin that declares its required services. Register tool and prompt contributions through the selected service. Subscribe to live events through the installation context and use the Session owner for durable inputs and results.

<a id="extension-points"></a>

## Installation and registration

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

[Related reference](../architecture.md)
