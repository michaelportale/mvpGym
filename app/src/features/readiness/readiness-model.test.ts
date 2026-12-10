import { addDays } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import type { WhoopDay } from '../whoop/whoop-model.ts'
import { READINESS_DAYS, readinessFrom, readinessView } from './readiness-model.ts'

const TODAY = '2026-12-09'
const day = (daysAgo: number, hrvMs: number | null, sleepHours: number | null = 7.5): WhoopDay => ({
  date: addDays(TODAY, -daysAgo),
  recoveryScore: 60,
  hrvMs,
  restingHr: 50,
  sleepPerformance: 80,
  sleepHours,
  strain: 10,
})
const steady = (daysAgo: number) => (daysAgo % 2 === 0 ? 50 : 60)
const month = (hrv: (daysAgo: number) => number | null, sleepToday: number | null = 7.5) =>
  Array.from({ length: 28 }, (_, i) => day(27 - i, hrv(27 - i), i === 27 ? sleepToday : 7.5))

const LIFTING = 'Lifting does not change with this: go by reps in reserve.'
const CAPTION =
  'This times hard days better; it does not make you fitter faster. WHOOP’s HRV has little independent validation.'

describe('readiness card (step 6c)', () => {
  it('asks for 31 days, the most the server gives', () => {
    expect(READINESS_DAYS).toBe(31)
    expect(readinessFrom(TODAY)).toBe('2026-11-09')
  })

  it('inside the range: keep the hard run, and say lifting is not affected', () => {
    expect(readinessView(month(steady), TODAY)).toEqual({
      headline: 'HRV is inside your usual range',
      lines: [
        '7-day average 54 ms. Your usual range is 52 to 57 ms.',
        'Keep a planned hard run.',
        LIFTING,
      ],
      caption: CAPTION,
    })
  })

  it('outside the range either way: swap the hard run for an easy one, never skip', () => {
    const low = readinessView(
      month((d) => (d < 7 ? 38 : steady(d))),
      TODAY,
    )
    expect(low.headline).toBe('HRV is below your usual range')
    expect(low.lines[1]).toBe('Swap a hard run for an easy one today. Do not skip it.')
    expect(low.lines).toContain(LIFTING)
    const high = readinessView(
      month((d) => (d < 7 ? 85 : steady(d))),
      TODAY,
    )
    expect(high.headline).toBe('HRV is above your usual range')
    expect(high.lines[1]).toBe('Swap a hard run for an easy one today. Do not skip it.')
  })

  it('says what is missing instead of guessing', () => {
    expect(readinessView(month(steady).slice(1), TODAY)).toEqual({
      headline: 'HRV range is not ready yet',
      lines: ['It needs WHOOP nights going back 28 days.', LIFTING],
      caption: CAPTION,
    })
    expect(
      readinessView(
        month((d) => (d < 7 && d !== 2 ? null : steady(d))),
        TODAY,
      ).lines[0],
    ).toBe('It needs 3 nights with a reading in the last 7. There is 1.')
    expect(
      readinessView(
        month((d) => (d === 27 || d < 10 ? steady(d) : null)),
        TODAY,
      ).lines[0],
    ).toBe('It needs 14 nights with a reading in the last 28. There are 11.')
    expect(readinessView([], TODAY).headline).toBe('HRV range is not ready yet')
  })

  it('after a short night: keep the session, skip max attempts', () => {
    const view = readinessView(month(steady, 5.6), TODAY)
    expect(view.lines).toContain(
      'Short night (5.6 h asleep): keep the session and your reps-in-reserve targets, skip max attempts, and move a key run a day if you can.',
    )
    expect(readinessView(month(steady, null), TODAY).lines.join(' ')).not.toMatch(/Short night/)
    expect(readinessView(month(steady, 6.4), TODAY).lines.join(' ')).not.toMatch(/Short night/)
  })

  it('never tells the owner not to train', () => {
    for (const hrv of [steady, (d: number) => (d < 7 ? 30 : steady(d))])
      expect(JSON.stringify(readinessView(month(hrv, 4), TODAY))).not.toMatch(
        /rest day|don't train|do not train|skip the session|skip your/i,
      )
  })
})
