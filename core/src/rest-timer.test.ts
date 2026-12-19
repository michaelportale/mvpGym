import { describe, expect, it } from 'vitest'
import {
  extendRest,
  isOver,
  pauseRest,
  type Rest,
  remainingMs,
  restAdjustMs,
  restSecondsFor,
  restsAfterSet,
  resumeRest,
  skipRest,
  startRest,
} from './rest-timer.ts'
import { stubRegister } from './testing/register.ts'

const T0 = 1_000_000
const working = { id: 's1', kind: 'working' as const }
const start = (seconds = 90): Rest => {
  const rest = startRest({ workoutId: 'w1', set: working, restSeconds: seconds, nowMs: T0 })
  if (rest === null) throw new Error('expected a rest')
  return rest
}

describe('rest timer', () => {
  it('starts a deadline-based rest for a working set', () => {
    expect(start()).toEqual({
      workoutId: 'w1',
      setId: 's1',
      deadlineMs: T0 + 90_000,
      pausedRemainingMs: null,
    })
  })

  it('remaining is deadline minus now, never negative', () => {
    const rest = start()
    expect(remainingMs(rest, T0)).toBe(90_000)
    expect(remainingMs(rest, T0 + 30_000)).toBe(60_000)
    expect(remainingMs(rest, T0 + 90_000)).toBe(0)
    expect(remainingMs(rest, T0 + 500_000)).toBe(0)
    expect(isOver(rest, T0 + 89_999)).toBe(false)
    expect(isOver(rest, T0 + 90_000)).toBe(true)
  })

  it('pause keeps the remaining time across any gap and resume sets a new deadline', () => {
    const paused = pauseRest(start(), T0 + 30_000)
    expect(paused).toEqual({
      workoutId: 'w1',
      setId: 's1',
      deadlineMs: null,
      pausedRemainingMs: 60_000,
    })
    expect(remainingMs(paused, T0 + 10_000_000)).toBe(60_000)
    expect(isOver(paused, T0 + 10_000_000)).toBe(false)
    expect(pauseRest(paused, T0 + 50_000)).toBe(paused)
    const resumed = resumeRest(paused, T0 + 10_000_000)
    expect(resumed.deadlineMs).toBe(T0 + 10_000_000 + 60_000)
    expect(resumed.pausedRemainingMs).toBeNull()
    const running = start()
    expect(resumeRest(running, T0)).toBe(running)
  })

  it('extend moves the deadline by the adjust step', () => {
    const step = restAdjustMs()
    expect(step).toBe(15_000)
    expect(extendRest(start(), step, T0 + 10_000)?.deadlineMs).toBe(T0 + 105_000)
    expect(extendRest(start(), -step, T0 + 10_000)?.deadlineMs).toBe(T0 + 75_000)
    expect(extendRest(start(), -step, T0 + 80_000)?.deadlineMs).toBe(T0 + 80_000)
    const paused = pauseRest(start(), T0 + 30_000)
    expect(extendRest(paused, step, T0 + 99_999)?.pausedRemainingMs).toBe(75_000)
  })

  it('extend that cannot change a full or finished rest returns null', () => {
    expect(extendRest(start(), -15_000, T0 + 90_000)).toBeNull()
    expect(extendRest(start(), 15_000, T0 + 95_000)).toBeNull()
    expect(extendRest(start(), 0, T0)).toBeNull()
    const pausedAtZero: Rest = { ...start(), deadlineMs: null, pausedRemainingMs: 0 }
    expect(extendRest(pausedAtZero, -15_000, T0)).toBeNull()
  })

  it('skip ends rest', () => {
    expect(skipRest(start())).toBeNull()
  })

  it('a warm-up, drop or burst starts no rest', () => {
    for (const kind of ['warmup', 'drop', 'burst'] as const) {
      expect(
        startRest({ workoutId: 'w1', set: { id: 's', kind }, restSeconds: 90, nowMs: T0 }),
      ).toBeNull()
    }
  })

  it('a superset rests after the last member with the longest member rest', () => {
    expect(restSecondsFor({ restSeconds: 60 }, [{ restSeconds: 120 }, { restSeconds: null }])).toBe(
      120,
    )
    expect(restSecondsFor({ restSeconds: 60 }, [{ restSeconds: 0 }])).toBe(120)
    const member = (id: string, exerciseId: string, completedAt: string | null = null) => ({
      id,
      exerciseId,
      kind: 'working' as const,
      group: 'g',
      completedAt,
    })
    const sets = [member('a1', 'a', 'x'), member('a2', 'a'), member('b1', 'b'), member('b2', 'b')]
    expect(restsAfterSet(sets, 'a2')).toBe(false)
    expect(restsAfterSet(sets, 'b1')).toBe(true)
  })

  it('an item rest of 0 or null uses the 120 s default from the register', () => {
    expect(restSecondsFor({ restSeconds: 0 })).toBe(120)
    expect(restSecondsFor({ restSeconds: null })).toBe(120)
    expect(restSecondsFor(null)).toBe(120)
    expect(restSecondsFor({ restSeconds: 45 })).toBe(45)
    const register = stubRegister('rest-defaults', 'restSeconds', 120)
    expect(restSecondsFor(null, [], register)).toBe(120)
    expect(restAdjustMs(stubRegister('rest-defaults', 'adjustSeconds', 30))).toBe(30_000)
  })

  it('a rest default from synced settings replaces the register default (D4)', () => {
    expect(restSecondsFor(null, [], undefined, 150)).toBe(150)
    expect(restSecondsFor({ restSeconds: 0 }, [], undefined, 150)).toBe(150)
    expect(restSecondsFor({ restSeconds: 45 }, [], undefined, 150)).toBe(45)
    expect(restSecondsFor({ restSeconds: null }, [], undefined, null)).toBe(120)
  })

  it('a clock jump backward never makes remaining negative', () => {
    const rest = start()
    expect(remainingMs(rest, T0 - 1_000_000)).toBeGreaterThanOrEqual(0)
    expect(remainingMs(pauseRest(rest, T0 - 1_000_000), T0)).toBeGreaterThanOrEqual(0)
  })

  it('rejects a negative or non-integer rest length', () => {
    expect(() => startRest({ workoutId: 'w1', set: working, restSeconds: -1, nowMs: T0 })).toThrow(
      RangeError,
    )
  })
})
