# 能力的三种角色设计

[English](index.md) | 中文

可替换能力由 Service Definition、Service Provider 和 Consumer 共同提供。阅读[基础插件路径](../basic/index.zh.md)和[服务教程](../framework/service.zh.md)后，可以按下面三个模块组织一项能力。

## 服务定义

声明请求与结果的类型，并把服务名称加入 Native Host 服务表。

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

## 本地提供方

本例 Provider 接收文本并返回大写文本。将它导出为 Provider 包的 Native 插件入口。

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

## 工具消费方

Consumer 声明所需服务，并把模型工具注册到当前安装作用域。停止安装时释放该注册项。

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

## 安装

在 Native profile 的同一作用域内安装提供方和消费方。每个包的清单需声明与入口一致的 `dsh.native`。参见[能力 seam](../../../capability-seams.zh.md)和[模型适配器](./llm-adapter.zh.md)。
