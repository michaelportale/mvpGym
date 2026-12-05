import { describe, expect, it } from 'vitest'
import { createHaptics, HAPTIC_PATTERNS } from './haptics.ts'

describe('haptics', () => {
  it('haptic map has exactly saved, rest-ended, write-failed', () => {
    expect(Object.keys(HAPTIC_PATTERNS).sort()).toEqual(['rest-ended', 'saved', 'write-failed'])
    expect(HAPTIC_PATTERNS).toEqual({
      saved: 'success',
      'rest-ended': 'warning',
      'write-failed': 'error',
    })
  })

  it('plays one system pattern per event', () => {
    const played: string[] = []
    const haptics = createHaptics(async (pattern) => {
      played.push(pattern)
    })
    haptics.play('saved')
    haptics.play('write-failed')
    expect(played).toEqual(['success', 'error'])
  })

  it('a failing haptic never throws or rejects', async () => {
    const sync = createHaptics(() => {
      throw new Error('haptics off')
    })
    expect(() => sync.play('saved')).not.toThrow()
    let unhandled = false
    const onUnhandled = () => {
      unhandled = true
    }
    const async = createHaptics(() => Promise.reject(new Error('no engine')))
    globalThis.addEventListener?.('unhandledrejection', onUnhandled)
    async.play('rest-ended')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).toBe(false)
  })
})
