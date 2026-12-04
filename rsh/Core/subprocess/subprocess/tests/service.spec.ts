import { describe, expect, it } from 'vitest'
import { scrubbedParentEnv } from '@redspark/rsh-subprocess/native'

describe('subprocess environment', () => {
  it('scrubbedParentEnv drops credential-shaped and RSH_ names (case-insensitively) but keeps PATH', () => {
    process.env.RSH_SCRUB_PROBE = 'stale'
    process.env.rsh_scrub_probe_lower = 'stale'
    process.env.SCRUB_PROBE_TOKEN = 'secret'
    process.env.SCRUB_PROBE_PASSWORD = 'secret'
    process.env.SCRUB_PROBE_PLAIN = 'visible'
    try {
      const env = scrubbedParentEnv()
      expect(env.RSH_SCRUB_PROBE).toBeUndefined()
      expect(env.rsh_scrub_probe_lower).toBeUndefined()
      expect(env.SCRUB_PROBE_TOKEN).toBeUndefined()
      expect(env.SCRUB_PROBE_PASSWORD).toBeUndefined()
      expect(env.SCRUB_PROBE_PLAIN).toBe('visible')
      expect(env.PATH).toBeDefined()
    } finally {
      delete process.env.RSH_SCRUB_PROBE
      delete process.env.rsh_scrub_probe_lower
      delete process.env.SCRUB_PROBE_TOKEN
      delete process.env.SCRUB_PROBE_PASSWORD
      delete process.env.SCRUB_PROBE_PLAIN
    }
  })
})
