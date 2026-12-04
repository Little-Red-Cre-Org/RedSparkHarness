# Cookbook: adding a settings card

English | [中文](adding-a-settings-card.zh.md)

A settings card reads one namespace from the Host and submits edits against the revision it read. This example uses `my-plugin`; pick a stable namespace for your deployment.

## 1. Register the Host namespace

Declare `settings` under the Native plugin’s `requires` and register the namespace during installation. Pass the composition values as the base. Supply the public schema through `presentation` so Web can read the descriptor.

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

Read the current value from the returned scope or observe valid changes with `watch()`. Use `validateWrite` to reject constraints outside the schema before persistence. Mark fields that name credentials as `credential-ref` and manage the referenced values through the [credentials service](../subsystems/credentials.md).

## 2. Register the Web card

Add the namespace, fields, and locale keys to the [Native plugin settings page](../../Programs/Web/client/native-application/src/plugins-section.tsx). This page owns the card roster and form behavior. Bind the card to the [client settings service](../../Programs/Web/client/ui-settings/src/native.ts) using `my-plugin` to read the descriptor and submit individual or batched edits.

## 3. Verify writes and conflicts

Launch the Web profile and check that the card shows the resolved value. Clear an override and check that the composition value appears. Edit one namespace from two places and verify that the stale form retains its draft and refreshes its revision after a conflict.
