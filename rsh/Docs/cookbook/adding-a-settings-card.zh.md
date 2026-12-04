# Cookbook: 新增设置卡片

[English](adding-a-settings-card.md) | 中文

设置卡片读取 Host 提供的命名空间，并按读取到的版本提交编辑。示例使用 `my-plugin`，实际部署应选择稳定的命名空间。

## 1. 注册 Host 命名空间

在 Native 插件的 `requires` 中声明 `settings`，在安装时注册命名空间。组合值作为 base 传入。公开的 schema 通过 `presentation` 提供给 Web。

```ts
import type { NativeContext } from '@redspark/rsh-native-runtime'
import type {} from '@redspark/rsh-settings-definition/native'
import z from '@redspark/schemastery'

interface Config {
  retries?: number
}

const schema: z<Config> = z.object({
  retries: z.number().step(1).min(0).default(3),
})

export function registerSettings(context: NativeContext, base: Config) {
  const settings = context.require('settings')
  const scope = settings.register('my-plugin', { ...base }, value => schema(value), undefined, { schema })
  context.effect(() => scope.dispose())
  return scope
}
```

从返回的 scope 读取当前值，或通过 `watch()` 在有效变更后执行更新。用 `validateWrite` 在持久化前检查超出 schema 范围的约束。需要凭据的字段使用 `credential-ref`，并通过[凭据服务](../subsystems/credentials.zh.md)管理对应的值。

## 2. 注册 Web 卡片

在 [Native 插件设置页](../../Programs/Web/client/native-application/src/plugins-section.tsx)中添加命名空间、字段与本地化键。该页面拥有卡片清单和表单交互。卡片绑定 [客户端设置服务](../../Programs/Web/client/ui-settings/src/native.ts)，通过 `my-plugin` 读取描述符并保存单个字段或批量修改。

## 3. 验证保存与冲突

启动 Web profile，检查卡片包含已解析值。清除覆盖项后应显示组合值。通过两处编辑同一个分节，确认较早读取的表单在写入冲突后保留草稿并重新读取版本。
