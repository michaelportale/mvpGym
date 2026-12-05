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
    // A rejection must be handled: the play attaches a rejection handler to the returned promise.
    let handled = false
    const rejected = Promise.reject(new Error('no engine'))
    const watched = {
      // biome-ignore lint/suspicious/noThenProperty: a thenable spy standing in for the promise
      then: (ok?: (v: never) => unknown, fail?: (e: unknown) => unknown) => {
        if (fail) handled = true
        return rejected.then(ok, fail)
      },
      catch: (fail: (e: unknown) => unknown) => {
        handled = true
        return rejected.catch(fail)
      },
    } as unknown as Promise<void>
    createHaptics(() => watched).play('rest-ended')
    await rejected.catch(() => {})
    expect(handled).toBe(true)
  })
})
