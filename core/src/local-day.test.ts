import { describe, expect, it } from 'vitest'
import {
  dayFromIndex,
  dayIndex,
  isoAtOffset,
  localDate,
  localDayOf,
  offsetMinutesOf,
} from './local-day.ts'

describe('offsetMinutesOf', () => {
  it.each([
    ['2026-12-05T10:00:00Z', 0],
    ['2026-12-05T10:00:00z', 0],
    ['2026-12-05T10:00:00+00:00', 0],
    ['2026-12-05T10:00:00-05:00', -300],
    ['2026-12-05T10:00:00+05:45', 345],
    ['2026-12-05T10:00:00-09:30', -570],
    ['2026-12-05T10:00:00.123+0100', 60],
    ['2026-12-05T10:00:00+14', 840],
  ])('reads %s as %i minutes', (iso, minutes) => {
    expect(offsetMinutesOf(iso)).toBe(minutes)
  })

  it('returns null without an offset', () => {
    expect(offsetMinutesOf('2026-12-05T10:00:00')).toBeNull()
    expect(offsetMinutesOf('')).toBeNull()
  })
})

describe('localDate', () => {
  it.each([
    ['2026-12-05T23:59:59-05:00', -300, '2026-12-05'],
    ['2026-12-06T00:00:00-05:00', -300, '2026-12-06'],
    ['2026-12-06T04:59:59Z', -300, '2026-12-05'],
    ['2026-12-06T05:00:00Z', -300, '2026-12-06'],
    ['2026-12-05T18:15:00Z', 345, '2026-12-06'],
    ['2026-12-05T18:14:59Z', 345, '2026-12-05'],
  ])('%s at offset %i is %s', (iso, offset, day) => {
    expect(localDate(iso, offset)).toBe(day)
  })

  it('accepts epoch milliseconds', () => {
    expect(localDate(Date.parse('2026-12-06T03:00:00Z'), -300)).toBe('2026-12-05')
  })

  it('throws RangeError on an unparseable time or offset', () => {
    expect(() => localDate('nope', 0)).toThrow(RangeError)
    expect(() => localDate(Number.NaN, 0)).toThrow(RangeError)
    expect(() => localDate(0, Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})

describe('dayIndex', () => {
  it('counts days since 1970-01-01 and round-trips', () => {
    expect(dayIndex('1970-01-01')).toBe(0)
    expect(dayIndex('1970-01-02')).toBe(1)
    expect(dayIndex('2024-03-01')).toBe((dayIndex('2024-02-28') ?? 0) + 2)
    expect(dayFromIndex(dayIndex('2026-12-05') ?? 0)).toBe('2026-12-05')
  })

  it('returns null for malformed or impossible days', () => {
    for (const day of ['', '2026-1-05', '2026-02-30', '2026-13-01', '2026-12-05T00:00Z', 'x']) {
      expect(dayIndex(day)).toBeNull()
    }
  })

  it('dayFromIndex throws RangeError on a non-integer', () => {
    expect(() => dayFromIndex(1.5)).toThrow(RangeError)
  })
})

describe('isoAtOffset', () => {
  const ms = Date.parse('2026-12-05T22:30:15.250Z')

  it.each([
    [0, '2026-12-05T22:30:15.250+00:00'],
    [60, '2026-12-05T23:30:15.250+01:00'],
    [120, '2026-12-06T00:30:15.250+02:00'],
    [-300, '2026-12-05T17:30:15.250-05:00'],
    [345, '2026-12-06T04:15:15.250+05:45'],
    [-570, '2026-12-05T13:00:15.250-09:30'],
  ])('writes the instant at offset %i as %s', (offset, iso) => {
    expect(isoAtOffset(ms, offset)).toBe(iso)
  })

  it('round-trips: same instant, the offset it was written at, never Z', () => {
    const iso = isoAtOffset(ms, -300)
    expect(Date.parse(iso)).toBe(ms)
    expect(offsetMinutesOf(iso)).toBe(-300)
    expect(iso.endsWith('Z')).toBe(false)
  })

  it('throws RangeError on a non-finite time or offset', () => {
    expect(() => isoAtOffset(Number.NaN, 0)).toThrow(RangeError)
    expect(() => isoAtOffset(ms, Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})

describe('localDayOf', () => {
  it('puts a late-evening Z stamp on the device local day, not the UTC day', () => {
    expect(localDayOf('2026-12-05T02:30:00.000Z', -300)).toBe('2026-12-04')
    expect(localDayOf('2026-11-30T23:30:00Z', 60)).toBe('2026-12-01')
  })
  it('keeps the stamp own offset', () => {
    expect(localDayOf('2026-12-05T23:30:00.000-05:00', 60)).toBe('2026-12-05')
  })
})
