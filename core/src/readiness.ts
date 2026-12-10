// Readiness: what recent nights say about today's hard run. It never says anything about
// lifting: lifting is not gated by HRV or a recovery score and autoregulates in the session by
// reps in reserve. [E 04#9-10]
import { dayIndex } from './local-day.ts'

export interface HrvNight {
  /** The wake day, YYYY-MM-DD. */
  date: string
  /** Nightly RMSSD in milliseconds, or null when the night has no reading. */
  rmssdMs: number | null
}

/** The band is the baseline mean plus or minus this many standard deviations. [E 04#4-6] */
export const BAND_SD = 0.5
/** The baseline is the last four weeks of nights. [E 04#4-6] */
export const BASELINE_DAYS = 28
export const RECENT_DAYS = 7
/** Fewer valid nights than this in the last 7 and the mean says nothing. [E 04#4-6] */
export const MIN_RECENT_NIGHTS = 3
/** Valid nights the 28-day baseline needs. The evidence gives no number; half is this app's. [H] */
export const MIN_BASELINE_NIGHTS = 14

export type HrvBand =
  | {
      status: 'unknown'
      /** `history`: no night 28 days old yet. `baseline` or `recent`: too few valid nights. */
      reason: 'history' | 'baseline' | 'recent'
      recentNights: number
      baselineNights: number
    }
  | {
      status: 'inside' | 'below' | 'above'
      /** The 7-day mean and the band edges, as ln(RMSSD in ms). */
      mean7: number
      low: number
      high: number
      /** The same three back in milliseconds (geometric means), for display. */
      mean7Ms: number
      lowMs: number
      highMs: number
      recentNights: number
      baselineNights: number
    }

/**
 * The 7-day mean of nightly ln(RMSSD) against the owner's own 28-day mean +/- 0.5 SD.
 * [E 04#4-6] Needs a night at least 28 days old, 3 valid nights of the last 7, and enough
 * nights in the baseline; otherwise the answer is unknown, never a guess.
 */
export function hrvBand(nights: readonly HrvNight[], today: string): HrvBand {
  const todayIndex = dayIndex(today)
  if (todayIndex === null) throw new RangeError(`invalid day: ${today}`)
  const byDay = new Map<number, number | null>()
  for (const { date, rmssdMs } of nights) {
    const index = dayIndex(date)
    if (index === null || index > todayIndex) continue
    byDay.set(index, rmssdMs !== null && Number.isFinite(rmssdMs) && rmssdMs > 0 ? rmssdMs : null)
  }
  const lnOver = (days: number) => {
    const values: number[] = []
    for (let index = todayIndex - days + 1; index <= todayIndex; index++) {
      const ms = byDay.get(index) ?? null
      if (ms !== null) values.push(Math.log(ms))
    }
    return values
  }
  const recent = lnOver(RECENT_DAYS)
  const baseline = lnOver(BASELINE_DAYS)
  const counts = { recentNights: recent.length, baselineNights: baseline.length }
  const oldEnough = [...byDay].some(
    ([index, ms]) => ms !== null && index <= todayIndex - (BASELINE_DAYS - 1),
  )
  if (!oldEnough) return { status: 'unknown', reason: 'history', ...counts }
  if (baseline.length < MIN_BASELINE_NIGHTS)
    return { status: 'unknown', reason: 'baseline', ...counts }
  if (recent.length < MIN_RECENT_NIGHTS) return { status: 'unknown', reason: 'recent', ...counts }

  const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length
  const center = mean(baseline)
  const sd = Math.sqrt(
    baseline.reduce((sum, value) => sum + (value - center) ** 2, 0) / (baseline.length - 1),
  )
  const low = center - BAND_SD * sd
  const high = center + BAND_SD * sd
  const mean7 = mean(recent)
  return {
    status: mean7 < low ? 'below' : mean7 > high ? 'above' : 'inside',
    mean7,
    low,
    high,
    mean7Ms: Math.exp(mean7),
    lowMs: Math.exp(low),
    highMs: Math.exp(high),
    ...counts,
  }
}

/**
 * What the band says about a planned hard run: keep it inside the band; outside it either way,
 * swap it for an easy one (never skip). Null when the band is unknown. The promise is
 * better-timed hard days, not faster fitness. [E 04#1-6]
 */
export function runAdvice(status: HrvBand['status']): 'keep' | 'swap-easy' | null {
  if (status === 'unknown') return null
  return status === 'inside' ? 'keep' : 'swap-easy'
}

/** A night at or under this many hours is short. [E 04#16] */
export const SHORT_NIGHT_HOURS = 6

/**
 * After a short night: keep the session and its reps-in-reserve targets, skip max and record
 * attempts, and move a key run a day if possible. Unknown sleep is not short. [E 04#16]
 */
export function shortNight(sleepHours: number | null): boolean {
  return sleepHours !== null && sleepHours <= SHORT_NIGHT_HOURS
}
