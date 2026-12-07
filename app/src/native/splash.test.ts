import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { colors } from '../theme/tokens.ts'
import { bootBehindSplash, holdSplash, SPLASH_FAILSAFE_MS, type SplashPlatform } from './splash.ts'

function fakePlatform(): SplashPlatform & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    preventAutoHide: async () => {
      calls.push('hold')
    },
    hide: async () => {
      calls.push('hide')
    },
  }
}

function fakeTimer() {
  const timers: { fn: () => void; ms: number }[] = []
  return { timers, set: (fn: () => void, ms: number) => timers.push({ fn, ms }) }
}

describe('launch splash', () => {
  it('is painted in the app background, so the hand-off to the first frame does not flash', () => {
    const config = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8'))
    const plugin = config.expo.plugins.find(
      (p: unknown) => Array.isArray(p) && p[0] === 'expo-splash-screen',
    )
    expect(plugin?.[1]?.backgroundColor).toBe(colors.background)
  })

  it('holds at once and hides exactly once on release', () => {
    const platform = fakePlatform()
    const splash = holdSplash(platform, fakeTimer().set)
    expect(platform.calls).toEqual(['hold'])
    splash.release()
    splash.release()
    expect(platform.calls).toEqual(['hold', 'hide'])
  })

  it('the failsafe hides a splash nothing released', () => {
    const platform = fakePlatform()
    const timer = fakeTimer()
    holdSplash(platform, timer.set)
    expect(timer.timers.map((t) => t.ms)).toEqual([SPLASH_FAILSAFE_MS])
    timer.timers[0]?.fn()
    expect(platform.calls).toEqual(['hold', 'hide'])
  })

  it('the failsafe does nothing after a release', () => {
    const platform = fakePlatform()
    const timer = fakeTimer()
    holdSplash(platform, timer.set).release()
    timer.timers[0]?.fn()
    expect(platform.calls).toEqual(['hold', 'hide'])
  })

  it('a boot that throws hides the splash and still surfaces the error', () => {
    const platform = fakePlatform()
    const splash = holdSplash(platform, fakeTimer().set)
    expect(() =>
      bootBehindSplash(splash, () => {
        throw new Error('database would not open')
      }),
    ).toThrow('database would not open')
    expect(platform.calls).toEqual(['hold', 'hide'])
  })

  it('a boot that works returns its value and leaves the splash up for the first frame', () => {
    const platform = fakePlatform()
    const splash = holdSplash(platform, fakeTimer().set)
    expect(bootBehindSplash(splash, () => 42)).toBe(42)
    expect(platform.calls).toEqual(['hold'])
  })

  it('failing platform calls never throw or reject', () => {
    const splash = holdSplash(
      {
        preventAutoHide: () => {
          throw new Error('unavailable')
        },
        hide: () => Promise.reject(new Error('unavailable')),
      },
      fakeTimer().set,
    )
    expect(() => splash.release()).not.toThrow()
  })
})
