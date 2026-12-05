import { describe, expect, it } from 'vitest'
import { hapticFor, LIVE_TICK_GAP_MS, restEndedNow } from './feedback.ts'

describe('haptics for writes and rest (S6, F5)', () => {
  it('success for a user-tapped saved set, including a warm-up', () => {
    expect(hapticFor({ status: 'logged' }, 'tap')).toBe('saved')
    // The haptic does not depend on the set kind: a logged warm-up buzzes the same.
    expect(hapticFor({ status: 'logged' }, 'tap')).toBe('saved')
  })

  it('error for any failed write', () => {
    expect(hapticFor({ status: 'failed' }, 'tap')).toBe('write-failed')
  })

  it('silent for already_done and for writes the user did not tap', () => {
    expect(hapticFor({ status: 'already_done' }, 'tap')).toBeNull()
    expect(hapticFor({ status: 'confirm' }, 'tap')).toBeNull()
    expect(hapticFor({ status: 'frozen' }, 'tap')).toBeNull()
    expect(hapticFor({ status: 'blocked' }, 'tap')).toBeNull()
    expect(hapticFor({ status: 'logged' }, 'system')).toBeNull()
    expect(hapticFor({ status: 'failed' }, 'system')).toBeNull()
  })

  it('restEndedNow is true only on a live crossing while active and unpaused', () => {
    const tick = (atMs: number, remainingMs: number, paused = false) => ({
      atMs,
      remainingMs,
      paused,
    })
    expect(restEndedNow(tick(0, 400), tick(500, 0), true)).toBe(true)
    // Not active, already over before, no previous tick, or paused.
    expect(restEndedNow(tick(0, 400), tick(500, 0), false)).toBe(false)
    expect(restEndedNow(tick(0, 0), tick(500, 0), true)).toBe(false)
    expect(restEndedNow(null, tick(500, 0), true)).toBe(false)
    expect(restEndedNow(tick(0, 400, true), tick(500, 0, true), true)).toBe(false)
    expect(restEndedNow(tick(0, 400), tick(500, 100), true)).toBe(false)
    // Back from background with the rest already over: the gap is too long to be live.
    expect(restEndedNow(tick(0, 30_000), tick(LIVE_TICK_GAP_MS + 1, 0), true)).toBe(false)
  })
})
