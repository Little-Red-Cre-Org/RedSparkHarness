// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { readPreferences, writePreferences } from '../src/preferences.ts'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

it('restores explicit preferences and fills older partial records with defaults', () => {
  const defaults = readPreferences()
  expect(defaults).toEqual({
    range: 'month', granularity: 'steps', mode: 'total', placement: 'both', fleet: true, overview: true, balance: 'account',
  })
  writePreferences(defaults)
  expect(readPreferences()).toEqual(defaults)
  const personal = {
    range: 'week', granularity: 'turns', mode: 'delta', placement: 'rightbarOnly', fleet: false, overview: false, balance: 'api',
  } as const
  writePreferences(personal)
  expect(readPreferences()).toEqual(personal)
  writePreferences({ ...personal, placement: 'hidden' })
  expect(readPreferences().placement).toBe('hidden')
  localStorage.setItem('rsh.context-insights', JSON.stringify({ range: 'today', fleet: false, balance: 'hidden', mode: 'invalid' }))
  expect(readPreferences()).toEqual({ ...defaults, range: 'today', fleet: false, balance: 'hidden' })
})

it('surfaces unexpected storage failures', () => {
  const defaults = readPreferences()
  const failure = new Error('Storage adapter failed')
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw failure })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw failure })
  expect(readPreferences).toThrow(failure)
  expect(() => { writePreferences(defaults) }).toThrow(failure)
})

it('uses product defaults when saved settings are malformed or storage is denied', () => {
  const defaults = readPreferences()
  for (const invalid of ['{', 'null', '4']) {
    localStorage.setItem('rsh.context-insights', invalid)
    expect(readPreferences()).toEqual(defaults)
  }
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('storage denied', 'SecurityError') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('storage full', 'QuotaExceededError') })
  expect(readPreferences()).toEqual(defaults)
  expect(() => { writePreferences(defaults) }).not.toThrow()
})
