import { describe, expect, it } from 'vitest'
import { readPreference } from './preferences.ts'

describe('readPreference', () => {
  it('missing platform preference reader means no preference', async () => {
    expect(await readPreference(undefined)).toBe(false)
    expect(await readPreference(() => Promise.reject(new Error('unsupported')))).toBe(false)
    expect(
      await readPreference(() => {
        throw new Error('not a function on this platform')
      }),
    ).toBe(false)
  })

  it('passes through what the platform reports', async () => {
    expect(await readPreference(() => Promise.resolve(true))).toBe(true)
    expect(await readPreference(() => Promise.resolve(false))).toBe(false)
  })
})
