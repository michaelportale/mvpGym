import { describe, expect, it } from 'vitest'
import { type BodyweightWeighIn, bodyweightView } from './bodyweight-trend.ts'
import { dayFromIndex, dayIndex } from './local-day.ts'
import { toKg } from './units.ts'

const NOW = Date.parse('2026-12-05T20:00:00-05:00')
const options = { now: NOW, rangeDays: null, timeZoneOffset: -300 }
const TODAY = dayIndex('2026-12-05') ?? 0

const daysAgo = (n: number) => dayFromIndex(TODAY - n)
const kg = (day: string, value: number, source: 'manual' | 'health' = 'manual') =>
  ({ day, load: { value, unit: 'kg' }, source }) satisfies BodyweightWeighIn

const hasNaN = (value: unknown): boolean =>
  typeof value === 'number'
    ? Number.isNaN(value)
    : typeof value === 'object' && value !== null && Object.values(value).some(hasNaN)

describe('bodyweightView', () => {
  it('bodyweightView is empty for no weigh-ins and handles one', () => {
    expect(bodyweightView([], options)).toEqual({
      points: [],
      trend: [],
      weekChange: null,
      change30: null,
      enough: false,
      last7: [],
    })
    const one = bodyweightView([kg(daysAgo(0), 80)], options)
    expect(one.points).toEqual([{ day: daysAgo(0), kg: 80, source: 'manual' }])
    expect(one.trend).toEqual([{ day: daysAgo(0), kg: 80 }])
    expect(one.weekChange).toBeNull()
    expect(one.change30).toBeNull()
    expect(one.enough).toBe(false)
  })

  it('the 7-day average uses the weigh-ins of the 7 days up to each one', () => {
    const view = bodyweightView(
      [kg(daysAgo(10), 90), kg(daysAgo(6), 80), kg(daysAgo(3), 82), kg(daysAgo(0), 84)],
      options,
    )
    expect(view.trend.map((p) => p.kg)).toEqual([90, 85, 81, 82])
  })

  it('a single heavy morning is damped by the average', () => {
    const view = bodyweightView(
      [kg(daysAgo(3), 80), kg(daysAgo(2), 80), kg(daysAgo(1), 80), kg(daysAgo(0), 84)],
      options,
    )
    expect(view.trend.at(-1)?.kg).toBe(81)
  })

  it('weigh-ins out of order are sorted and the input is not mutated', () => {
    const input = [kg(daysAgo(0), 82), kg(daysAgo(2), 80)]
    const copy = JSON.parse(JSON.stringify(input))
    const view = bodyweightView(input, options)
    expect(view.points.map((p) => p.day)).toEqual([daysAgo(2), daysAgo(0)])
    expect(input).toEqual(copy)
  })

  it('morning and evening weigh-ins on one day fall in the same window', () => {
    const view = bodyweightView([kg(daysAgo(1), 80), kg(daysAgo(1), 81)], options)
    expect(view.trend.map((p) => p.kg)).toEqual([80.5, 80.5])
  })

  it('a weigh-in dated after today is held at today', () => {
    const view = bodyweightView([kg(daysAgo(-2), 81), kg(daysAgo(0), 80)], options)
    expect(view.points.map((p) => p.day)).toEqual([daysAgo(0), daysAgo(0)])
    expect(view.trend.at(-1)?.kg).toBe(80.5)
  })

  it('uses the time zone offset to find today', () => {
    // 2026-12-06T02:00Z is still Dec 5 at -05:00 but Dec 6 at +00:00.
    const now = Date.parse('2026-12-06T02:00:00Z')
    const tomorrow = [kg('2026-12-06', 80)]
    expect(bodyweightView(tomorrow, { ...options, now }).points[0]?.day).toBe('2026-12-05')
    expect(bodyweightView(tomorrow, { ...options, now, timeZoneOffset: 0 }).points[0]?.day).toBe(
      '2026-12-06',
    )
  })

  it('week change is null without a weigh-in a week back, or when it is more than 14 days back', () => {
    expect(bodyweightView([kg(daysAgo(6), 80), kg(daysAgo(0), 81)], options).weekChange).toBeNull()
    expect(bodyweightView([kg(daysAgo(15), 80), kg(daysAgo(0), 81)], options).weekChange).toBeNull()
    expect(bodyweightView([kg(daysAgo(14), 80), kg(daysAgo(0), 81)], options).weekChange).toBe(1)
    const view = bodyweightView(
      [kg(daysAgo(9), 78), kg(daysAgo(7), 80), kg(daysAgo(1), 82), kg(daysAgo(0), 84)],
      options,
    )
    // Newest at least 7 days back is daysAgo(7) with trend (78 + 80) / 2 = 79; latest trend 83.
    expect(view.weekChange).toBe(4)
  })

  it('30-day change counts back from now, not from the last weigh-in', () => {
    const view = bodyweightView(
      [kg(daysAgo(40), 70), kg(daysAgo(29), 80), kg(daysAgo(20), 82), kg(daysAgo(10), 84)],
      options,
    )
    expect(view.change30).toBe(4)
    const stale = bodyweightView([kg(daysAgo(40), 70), kg(daysAgo(31), 80)], options)
    expect(stale.change30).toBeNull()
  })

  it('the range cuts drawn points but the trend uses all weigh-ins', () => {
    const view = bodyweightView([kg(daysAgo(31), 90), kg(daysAgo(28), 80), kg(daysAgo(0), 81)], {
      ...options,
      rangeDays: 30,
    })
    expect(view.points.map((p) => p.day)).toEqual([daysAgo(28), daysAgo(0)])
    expect(view.trend[0]).toEqual({ day: daysAgo(28), kg: 85 })
    expect(view.last7).toHaveLength(3)
  })

  it('fewer than 3 weigh-ins is not enough for a trend', () => {
    expect(bodyweightView([kg(daysAgo(1), 80), kg(daysAgo(0), 80)], options).enough).toBe(false)
    expect(
      bodyweightView([kg(daysAgo(2), 80), kg(daysAgo(1), 80), kg(daysAgo(0), 80)], options).enough,
    ).toBe(true)
  })

  it('all-equal values and an empty range produce no NaN', () => {
    const flat = bodyweightView(
      Array.from({ length: 20 }, (_, i) => kg(daysAgo(i), 80)),
      options,
    )
    expect(flat.trend.every((p) => p.kg === 80)).toBe(true)
    expect(flat.weekChange).toBe(0)
    expect(flat.change30).toBe(0)
    expect(hasNaN(flat)).toBe(false)
    const emptyRange = bodyweightView([kg(daysAgo(100), 80), kg(daysAgo(90), 81)], {
      ...options,
      rangeDays: 30,
    })
    expect(emptyRange.points).toEqual([])
    expect(emptyRange.trend).toEqual([])
    expect(emptyRange.change30).toBeNull()
    expect(hasNaN(emptyRange)).toBe(false)
  })

  it('converts lb to kg and lists the last 7 newest first with their source', () => {
    const view = bodyweightView(
      Array.from({ length: 9 }, (_, i) => kg(daysAgo(i), 80 + i, i === 0 ? 'health' : 'manual')),
      options,
    )
    expect(view.last7.map((p) => p.day)).toEqual([0, 1, 2, 3, 4, 5, 6].map(daysAgo))
    expect(view.last7[0]?.source).toBe('health')
    const lb = bodyweightView(
      [{ day: daysAgo(0), load: { value: 180, unit: 'lb' }, source: 'manual' }],
      options,
    )
    expect(lb.points[0]?.kg).toBe(toKg(180, 'lb'))
  })

  it('throws RangeError on an invalid day or now', () => {
    expect(() => bodyweightView([kg('2026-02-30', 80)], options)).toThrow(RangeError)
    expect(() => bodyweightView([], { ...options, now: Number.NaN })).toThrow(RangeError)
    expect(() => bodyweightView([], { ...options, rangeDays: 0 })).toThrow(RangeError)
  })
})
