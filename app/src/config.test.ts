import { describe, expect, it } from 'vitest'
import { serverUrlFrom } from './config.ts'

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
