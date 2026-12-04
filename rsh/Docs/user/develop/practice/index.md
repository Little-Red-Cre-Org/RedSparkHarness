# Three-role capability design

English | [中文](index.zh.md)

A replaceable capability has a Service Definition, a Service Provider, and a Consumer. After the [basic plugin path](../basic/index.md) and [services tutorial](../framework/service.md), put these roles in three modules.

## Service Definition

Declare the request and result types and add the service key to the Native Host service map.

```ts
import type {} from '@redspark/rsh-native-runtime'

interface ExampleTransform {
  execute(input: string): Promise<string>
}

declare module '@redspark/rsh-native-runtime' {
  interface NativeServices {
    exampleTransform: ExampleTransform
  }
}
```

## Local Provider

This Provider accepts text and returns uppercase text. Export it as the Provider package’s Native entry.

```ts
import type { NativePlugin } from '@redspark/rsh-native-runtime'

export const plugin = {
  apiVersion: 1,
  name: 'example-transform-local',
  targets: ['host'],
  requires: [],
  provides: ['exampleTransform'],
  resolve: () => context => {
    context.provide('exampleTransform', {
      async execute(input) {
        return input.toUpperCase()
      },
    })
  },
} satisfies NativePlugin
```

## Tool Consumer

Declare the required services and register the model tool in the current installation scope. The effect releases the tool when the installation stops.

```ts
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-native-tools/native'

export const plugin = {
  apiVersion: 1,
  name: 'example-transform-tool',
  targets: ['host'],
  requires: ['exampleTransform', 'tools'],
  provides: [],
  resolve: () => context => {
    const transform = context.require('exampleTransform')
    context.effect(context.require('tools').register({
      schema: {
        name: 'example_transform',
        description: 'Uppercase a text value.',
        parameters: {
          type: 'object',
          properties: { input: { type: 'string' } },
          required: ['input'],
        },
      },
      async execute(call) {
        const { input } = call.arguments as { input: string }
        return { content: [{ type: 'text', text: await transform.execute(input) }], isError: false }
      },
    }, context.scope))
  },
} satisfies NativePlugin
```

## Install

Install the Provider and Consumer in the same Native profile scope. Each package declares `dsh.native` metadata matching its entry. See the [capability seams](../../../capability-seams.md) and [model adapter](./llm-adapter.md).
