// Readiness on Today: what the last four weeks of WHOOP nights say about a hard run. The nights
// are read from the server on demand and kept only in the card's state, never stored. The rule
// and its evidence live in core readiness.ts; this file only words it.
import { addDays, type HrvBand, hrvBand, runAdvice, shortNight } from '@gym-next/core'
import type { WhoopDay } from '../whoop/whoop-model.ts'

/** Days asked for: the server's limit, which covers the 28-day baseline. */
export const READINESS_DAYS = 31
export const readinessFrom = (today: string): string => addDays(today, -(READINESS_DAYS - 1))

export interface ReadinessView {
  headline: string
  lines: string[]
  caption: string
}

const HEADLINE = {
  inside: 'HRV is inside your usual range',
  below: 'HRV is below your usual range',
  above: 'HRV is above your usual range',
} as const
const count = (n: number) => (n === 1 ? 'There is 1.' : `There are ${n}.`)

/** What the coach's readiness rule reads: where HRV sits against the band, and last night. */
export interface ReadinessSignals {
  hrv: HrvBand['status']
  sleepHours: number | null
}

export function readinessSignals(days: readonly WhoopDay[], today: string): ReadinessSignals {
  return {
    hrv: hrvBand(
      days.map(({ date, hrvMs }) => ({ date, rmssdMs: hrvMs })),
      today,
    ).status,
    sleepHours: days.find(({ date }) => date === today)?.sleepHours ?? null,
  }
}

export function readinessView(days: readonly WhoopDay[], today: string): ReadinessView {
  const band = hrvBand(
    days.map(({ date, hrvMs }) => ({ date, rmssdMs: hrvMs })),
    today,
  )
  const lines: string[] = []
  let headline: string
  if (band.status === 'unknown') {
    headline = 'HRV range is not ready yet'
    lines.push(
      band.reason === 'history'
        ? 'It needs WHOOP nights going back 28 days.'
        : band.reason === 'recent'
          ? `It needs 3 nights with a reading in the last 7. ${count(band.recentNights)}`
          : `It needs 14 nights with a reading in the last 28. ${count(band.baselineNights)}`,
    )
  } else {
    headline = HEADLINE[band.status]
    const ms = (value: number) => Math.round(value)
    lines.push(
      `7-day average ${ms(band.mean7Ms)} ms. Your usual range is ${ms(band.lowMs)} to ${ms(band.highMs)} ms.`,
      runAdvice(band.status) === 'keep'
        ? 'Keep a planned hard run.'
        : 'Swap a hard run for an easy one today. Do not skip it.',
    )
  }
  lines.push('Lifting does not change with this: go by reps in reserve.')
  const hours = days.find(({ date }) => date === today)?.sleepHours ?? null
  if (hours !== null && shortNight(hours))
    lines.push(
      `Short night (${hours.toFixed(1)} h asleep): keep the session and your reps-in-reserve targets, skip max attempts, and move a key run a day if you can.`,
    )
  return {
    headline,
    lines,
    caption:
      'This times hard days better; it does not make you fitter faster. WHOOP’s HRV has little independent validation.',
  }
}
