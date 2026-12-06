import { describe, expect, it } from 'vitest'
import { createDevicePrefs } from './device-prefs.ts'
import { nodeSqlDb } from './node-sql-db.ts'

describe('device prefs', () => {
  it('stores, reads and removes a value per key on this phone', () => {
    const prefs = createDevicePrefs(nodeSqlDb(':memory:'))
    expect(prefs.get('serverUrl')).toBeNull()
    prefs.set('serverUrl', 'https://a.test')
    expect(prefs.get('serverUrl')).toBe('https://a.test')
    prefs.set('serverUrl', 'https://b.test')
    expect(prefs.get('serverUrl')).toBe('https://b.test')
    prefs.remove('serverUrl')
    expect(prefs.get('serverUrl')).toBeNull()
  })
})
