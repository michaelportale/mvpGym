import { describe, expect, it } from 'vitest'
import { effectiveServerUrl, parseServerUrl, serverUrlFrom } from './config.ts'

describe('serverUrlFrom', () => {
  it('reads extra.serverUrl', () => {
    expect(serverUrlFrom({ serverUrl: 'https://gym.example.ts.net' })).toBe(
      'https://gym.example.ts.net',
    )
  })

  it('refuses a missing or non-http value', () => {
    expect(() => serverUrlFrom(undefined)).toThrow(/serverUrl/)
    expect(() => serverUrlFrom({ serverUrl: 3 })).toThrow(/serverUrl/)
    expect(() => serverUrlFrom({ serverUrl: 'ftp://x' })).toThrow(/serverUrl/)
  })
})

describe('editable server URL (D23)', () => {
  it('accepts an http(s) origin and trims a trailing slash', () => {
    expect(parseServerUrl(' https://gym.example.ts.net/ ')).toEqual({
      ok: true,
      url: 'https://gym.example.ts.net',
    })
    expect(parseServerUrl('http://192.168.1.20:3000')).toEqual({
      ok: true,
      url: 'http://192.168.1.20:3000',
    })
  })

  it('refuses anything that is not a plain http(s) address', () => {
    for (const bad of [
      '',
      'gym.local',
      'http://gym.example.com',
      'ftp://x.test',
      'https://user:pw@x.test',
      'https://x.test/?a=1',
      'https://x.test/#f',
      'https://',
    ]) {
      expect(parseServerUrl(bad).ok, bad).toBe(false)
    }
  })

  it('uses the saved address over the build one', () => {
    expect(effectiveServerUrl({ serverUrl: 'https://a.test' }, 'https://b.test')).toBe(
      'https://b.test',
    )
    expect(effectiveServerUrl({ serverUrl: 'https://a.test' }, null)).toBe('https://a.test')
    // A saved value that no longer parses is ignored rather than breaking launch.
    expect(effectiveServerUrl({ serverUrl: 'https://a.test' }, 'nonsense')).toBe('https://a.test')
  })
})
