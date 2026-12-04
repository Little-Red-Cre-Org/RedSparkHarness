// @vitest-environment jsdom
/** Native ui-theme entry owns the global styles in dependency order. */
import { NativeHost, NativeScope, resolveInstallation } from '@redspark/rsh-native-runtime'
import { afterEach, describe, expect, it } from 'vitest'
import { plugin } from '../src/native.ts'

const PLUGIN_ID = '@redspark/rsh-client-ui-theme'

afterEach(() => {
  document.head.querySelectorAll(`style[data-plugin="${PLUGIN_ID}"]`).forEach((node) => { node.remove() })
})

describe('ui-theme client styles', () => {
  it('mounts every global sheet in dependency order and removes them on dispose', async () => {
    const host = new NativeHost(resolveInstallation([{ plugin, scope: new NativeScope(), config: { preference: 'system' } }], 'client'))
    await host.start()
    try {

      const styles = [...document.head.querySelectorAll<HTMLStyleElement>(`style[data-plugin="${PLUGIN_ID}"]`)]
      expect(styles.map(style => style.dataset.pluginCss)).toEqual([
        `${PLUGIN_ID}/base.css`,
        `${PLUGIN_ID}/corner-shape.css`,
        `${PLUGIN_ID}/design-platform.css`,
        `${PLUGIN_ID}/scrollbar.css`,
        `${PLUGIN_ID}/gradient-shadow-text.css`,
        `${PLUGIN_ID}/shiki.css`,
        `${PLUGIN_ID}/redspark.css`,
      ])
    } finally {
      await host.stop()
    }
    expect(document.head.querySelectorAll(`style[data-plugin="${PLUGIN_ID}"]`)).toHaveLength(0)
  })
})
