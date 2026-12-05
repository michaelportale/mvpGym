import { describe, expect, it } from 'vitest'
import {
  defaultFinishEnd,
  elapsedMs,
  FREEZE_IDLE_MS,
  freezeState,
  lastActivityMs,
  sessionOffsetMinutes,
  undoneSets,
} from './session-clock.ts'

const ms = (iso: string): number => Date.parse(iso)
const HOUR = 3_600_000

const open = (startedAt: string) => ({ startedAt, endedAt: null })

describe('sessionOffsetMinutes', () => {
  it('reads the offset written in startedAt', () => {
    expect(sessionOffsetMinutes('2026-12-05T21:00:00-05:00')).toBe(-300)
    expect(sessionOffsetMinutes('2026-12-05T21:00:00Z')).toBe(0)
  })

  it('throws RangeError without an offset', () => {
    expect(() => sessionOffsetMinutes('2026-12-05T21:00:00')).toThrow(RangeError)
  })
})

describe('freezeState', () => {
  const start = '2026-12-05T21:00:00-05:00'

  it('a session started 21:00 is live at 23:59 the same local day', () => {
    expect(freezeState(open(start), ms(start), ms('2026-12-05T23:59:00-05:00'))).toBe('live')
  })

  it("a write after local midnight in the session's offset is frozen", () => {
    // Idle 4 h from 21:00, crossing midnight in -05:00.
    expect(freezeState(open(start), ms(start), ms('2026-12-06T01:00:00-05:00'))).toBe('frozen')
  })

  it('a late-night session that keeps going past midnight stays live', () => {
    const last = ms('2026-12-05T23:50:00-05:00')
    expect(freezeState(open(start), last, ms('2026-12-06T00:05:00-05:00'))).toBe('live')
    expect(freezeState(open(start), last, ms('2026-12-06T03:49:59-05:00'))).toBe('live')
  })

  it('freezes only once the idle gap reaches 4 h across midnight', () => {
    const last = ms('2026-12-05T22:00:00-05:00')
    expect(freezeState(open(start), last, last + FREEZE_IDLE_MS - 1)).toBe('live')
    expect(freezeState(open(start), last, last + FREEZE_IDLE_MS)).toBe('frozen')
  })

  it('a long idle gap that does not cross midnight stays live', () => {
    const morning = '2026-12-05T06:00:00-05:00'
    expect(freezeState(open(morning), ms(morning), ms('2026-12-05T23:59:59-05:00'))).toBe('live')
  })

  it('freeze uses last activity, so a rest that crosses midnight stays live until the next write', () => {
    const restStarted = ms('2026-12-05T23:58:00-05:00')
    expect(freezeState(open(start), restStarted, ms('2026-12-06T00:02:00-05:00'))).toBe('live')
  })

  it('a time-zone change on the device does not move the session local date', () => {
    // 18:30 to 23:00 in -05:00 is one local day, though it crosses midnight in UTC.
    const last = ms('2026-12-05T18:30:00-05:00')
    const now = ms('2026-12-05T23:00:00-05:00')
    expect(freezeState(open('2026-12-05T18:00:00-05:00'), last, now)).toBe('live')
    expect(freezeState(open('2026-12-05T23:00:00Z'), last, now)).toBe('frozen')
  })

  it('uses the start offset across a DST change', () => {
    // US DST starts 2026-03-08 02:00 local; the session keeps its -05:00 start offset.
    const dstStart = '2026-03-07T22:00:00-05:00'
    expect(freezeState(open(dstStart), ms(dstStart), ms('2026-03-08T03:30:00-04:00'))).toBe(
      'frozen',
    )
    expect(freezeState(open(dstStart), ms(dstStart), ms('2026-03-08T01:30:00-05:00'))).toBe('live')
  })

  it('a backward clock jump is live', () => {
    expect(freezeState(open(start), ms(start), ms(start) - 10 * HOUR)).toBe('live')
  })

  it('a finished workout is never frozen', () => {
    const done = { startedAt: start, endedAt: '2026-12-05T22:00:00-05:00' }
    expect(freezeState(done, ms(start), ms('2026-12-07T12:00:00-05:00'))).toBe('live')
  })

  it('throws RangeError on non-finite times', () => {
    expect(() => freezeState(open(start), Number.NaN, 0)).toThrow(RangeError)
    expect(() => freezeState(open(start), 0, Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})

describe('lastActivityMs', () => {
  const workout = {
    startedAt: '2026-12-05T21:00:00-05:00',
    sets: [
      { completedAt: '2026-12-05T21:30:00-05:00' },
      { completedAt: null },
      { completedAt: '2026-12-06T03:10:00Z' },
    ],
  }

  it('is the latest of startedAt and completed sets', () => {
    expect(lastActivityMs(workout, null)).toBe(ms('2026-12-06T03:10:00Z'))
    expect(lastActivityMs({ ...workout, sets: [] }, null)).toBe(ms(workout.startedAt))
  })

  it('includes a later local activity such as a draft or rest change', () => {
    const later = ms('2026-12-06T03:20:00Z')
    expect(lastActivityMs(workout, later)).toBe(later)
    expect(lastActivityMs(workout, 0)).toBe(ms('2026-12-06T03:10:00Z'))
  })
})

describe('defaultFinishEnd', () => {
  it('defaultFinishEnd is the last completed set, or startedAt with none', () => {
    const startedAt = '2026-12-05T21:00:00-05:00'
    const sets = [
      { completedAt: '2026-12-06T03:10:00Z' },
      { completedAt: '2026-12-05T22:15:00-05:00' },
      { completedAt: null },
    ]
    expect(defaultFinishEnd({ startedAt, sets })).toBe('2026-12-05T22:15:00-05:00')
    expect(defaultFinishEnd({ startedAt, sets: [{ completedAt: null }] })).toBe(startedAt)
    expect(defaultFinishEnd({ startedAt, sets: [] })).toBe(startedAt)
  })
})

describe('elapsedMs', () => {
  it('elapsed never goes negative after a backward clock jump', () => {
    const startedAt = '2026-12-05T21:00:00-05:00'
    expect(elapsedMs(startedAt, ms(startedAt) - HOUR)).toBe(0)
    expect(elapsedMs(startedAt, ms(startedAt))).toBe(0)
    expect(elapsedMs(startedAt, ms(startedAt) + 90_000)).toBe(90_000)
  })

  it('measures absolute time across a DST change', () => {
    expect(elapsedMs('2026-03-08T01:30:00-05:00', ms('2026-03-08T03:30:00-04:00'))).toBe(HOUR)
  })

  it('throws RangeError on a bad start or now', () => {
    expect(() => elapsedMs('nope', 0)).toThrow(RangeError)
    expect(() => elapsedMs('2026-12-05T21:00:00Z', Number.NaN)).toThrow(RangeError)
  })
})

describe('undoneSets', () => {
  it('finish deletes undone sets and keeps done ones', () => {
    const sets = [
      { id: 'a', completedAt: '2026-12-05T21:30:00Z' },
      { id: 'b', completedAt: null },
      { id: 'c', completedAt: null },
    ]
    expect(undoneSets(sets).map((set) => set.id)).toEqual(['b', 'c'])
    expect(undoneSets([])).toEqual([])
  })
})
