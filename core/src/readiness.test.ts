import { describe, expect, it } from 'vitest'
import { type HrvNight, hrvBand, runAdvice, shortNight } from './readiness.ts'
import { addDays } from './schedule.ts'

const TODAY = '2026-12-09'
/** One night per day ending today, oldest first; `ms(i)` is the RMSSD `i` days ago, or null. */
const nights = (count: number, ms: (daysAgo: number) => number | null): HrvNight[] =>
  Array.from({ length: count }, (_, i) => {
    const daysAgo = count - 1 - i
    return { date: addDays(TODAY, -daysAgo), rmssdMs: ms(daysAgo) }
  })
const LOW = Math.exp(4)
const HIGH = Math.exp(4.2)
const steady = (daysAgo: number) => (daysAgo % 2 === 0 ? LOW : HIGH)

describe('HRV band: 7-day mean of ln(RMSSD) against the 28-day mean +/- 0.5 SD', () => {
  it('computes the band and the 7-day mean on the log scale', () => {
    const band = hrvBand(nights(28, steady), TODAY)
    expect(band.status).toBe('inside')
    if (band.status === 'unknown') throw new Error('unreachable')
    // 14 nights at ln 4 and 14 at ln 4.2: mean 4.1, sample SD sqrt(0.28 / 27).
    const sd = Math.sqrt(0.28 / 27)
    expect(band.low).toBeCloseTo(4.1 - 0.5 * sd, 10)
    expect(band.high).toBeCloseTo(4.1 + 0.5 * sd, 10)
    // Days 0, 2, 4, 6 ago at ln 4; days 1, 3, 5 at ln 4.2.
    expect(band.mean7).toBeCloseTo((4 * 4 + 3 * 4.2) / 7, 10)
    expect(band.mean7Ms).toBeCloseTo(Math.exp(band.mean7), 10)
    expect(band).toMatchObject({ recentNights: 7, baselineNights: 28 })
  })

  it('is below the band after a week of low nights, and above it after a week of high ones', () => {
    expect(
      hrvBand(
        nights(28, (d) => (d < 7 ? 40 : steady(d))),
        TODAY,
      ).status,
    ).toBe('below')
    expect(
      hrvBand(
        nights(28, (d) => (d < 7 ? 80 : steady(d))),
        TODAY,
      ).status,
    ).toBe('above')
  })

  it('one bad night does not move a 7-day mean out of the band', () => {
    expect(
      hrvBand(
        nights(28, (d) => (d === 0 ? 45 : steady(d))),
        TODAY,
      ).status,
    ).toBe('inside')
  })

  it('needs a night at least 28 days old', () => {
    expect(hrvBand(nights(27, steady), TODAY)).toEqual({
      status: 'unknown',
      reason: 'history',
      recentNights: 7,
      baselineNights: 27,
    })
    // An older night outside the baseline window still proves the history.
    const older = [{ date: addDays(TODAY, -30), rmssdMs: 55 }, ...nights(27, steady)]
    expect(hrvBand(older, TODAY).status).toBe('inside')
  })

  it('needs 3 valid nights of the last 7', () => {
    const gappy = nights(28, (d) => (d < 7 && d !== 1 && d !== 4 ? null : steady(d)))
    expect(hrvBand(gappy, TODAY)).toMatchObject({ status: 'unknown', reason: 'recent' })
    const three = nights(28, (d) => (d < 7 && d !== 1 && d !== 4 && d !== 6 ? null : steady(d)))
    expect(hrvBand(three, TODAY).status).not.toBe('unknown')
  })

  it('needs 14 valid nights in the 28-day baseline', () => {
    const sparse = nights(28, (d) => (d === 27 || d < 12 ? steady(d) : null))
    expect(hrvBand(sparse, TODAY)).toMatchObject({
      status: 'unknown',
      reason: 'baseline',
      baselineNights: 13,
    })
  })

  it('ignores nights after today, nights with no reading, and a zero reading', () => {
    const base = nights(28, steady)
    const noisy = [
      ...base,
      { date: addDays(TODAY, 1), rmssdMs: 5 },
      { date: 'not-a-day', rmssdMs: 5 },
    ]
    expect(hrvBand(noisy, TODAY)).toEqual(hrvBand(base, TODAY))
    const zeroed = nights(28, (d) => (d === 3 ? 0 : steady(d)))
    expect(hrvBand(zeroed, TODAY)).toMatchObject({ recentNights: 6, baselineNights: 27 })
  })

  it('a later reading for the same night replaces the earlier one', () => {
    const base = nights(28, steady)
    const twice = [...base, { date: TODAY, rmssdMs: 40 }]
    expect(hrvBand(twice, TODAY)).toEqual(
      hrvBand(
        nights(28, (d) => (d === 0 ? 40 : steady(d))),
        TODAY,
      ),
    )
  })
})

describe('what the band says about a hard run', () => {
  it('keeps it inside the band, swaps it for easy outside either way, and says nothing unknown', () => {
    expect(runAdvice('inside')).toBe('keep')
    expect(runAdvice('below')).toBe('swap-easy')
    expect(runAdvice('above')).toBe('swap-easy')
    expect(runAdvice('unknown')).toBeNull()
  })
})

describe('short night', () => {
  it('is 6 hours or less, and unknown sleep is not short', () => {
    expect(shortNight(5.9)).toBe(true)
    expect(shortNight(6)).toBe(true)
    expect(shortNight(6.1)).toBe(false)
    expect(shortNight(null)).toBe(false)
  })
})
