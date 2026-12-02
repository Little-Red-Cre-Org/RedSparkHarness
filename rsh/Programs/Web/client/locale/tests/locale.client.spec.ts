// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { NativeHost, NativeScope, resolveInstallation, type NativePlugin } from '@redspark/rsh-native-runtime'
import { plugin as nativeRendererPlugin } from '@redspark/rsh-client-ui-renderer/native'
import { plugin as nativeLocalePlugin, type NativeLocaleService } from '../src/native.ts'

it('contains native locale listener failures and drains subscriptions when a consumer is removed', async () => {
  const scope = new NativeScope()
  const localeRequest = { plugin: nativeLocalePlugin, scope, config: { locale: 'en' } }
  const listenerFailure = new Error('native locale listener failed')
  let service: NativeLocaleService | undefined
  const seen: number[] = []
  const observer: NativePlugin = {
    apiVersion: 1,
    name: 'native-locale-observer-test',
    targets: ['client'],
    requires: ['clientLocale'],
    provides: [],
    resolve: () => (context) => {
      service = context.require('clientLocale')
      context.own(service.subscribe(() => { throw listenerFailure }))
      context.own(service.subscribe(() => { seen.push(service!.getSnapshot().revision) }))
    },
  }
  const observerRequest = { plugin: observer, scope, config: undefined }
  const host = new NativeHost(resolveInstallation([
    { plugin: nativeRendererPlugin, scope, config: undefined }, localeRequest, observerRequest,
  ], 'client'))
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await host.start()
    service!.setLocale('zh')
    expect(service!.getSnapshot()).toEqual({ locale: 'zh', revision: 1 })
    expect(seen).toEqual([1])
    expect(error).toHaveBeenCalledWith('[native-locale] subscriber failed:', listenerFailure)
    expect(error).toHaveBeenCalledOnce()

    await host.remove(observerRequest)
    service!.setLocale('en')
    expect(seen).toEqual([1])
    expect(error).toHaveBeenCalledOnce()
  } finally {
    await host.stop()
    error.mockRestore()
  }
})
