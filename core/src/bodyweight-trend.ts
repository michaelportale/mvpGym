import { dayFromIndex, dayIndex, localDate } from './local-day.ts'
import type { WeighInSource } from './weigh-in.ts'
import { type Load, loadKg } from './workout.ts'

/** The trend is the mean of the weigh-ins in this many days up to and including each one. */
export const TREND_WINDOW_DAYS = 7
/** Week change compares with the newest weigh-in at least this many days back... */
export const WEEK_CHANGE_MIN_DAYS = 7
/** ...and none when that weigh-in is further back than this. */
export const WEEK_CHANGE_MAX_DAYS = 14
/** The window, counted back from today, for the 30-day change. */
export const CHANGE_WINDOW_DAYS = 30
/** Fewer weigh-ins than this show dots only. */
export const MIN_TREND_WEIGH_INS = 3
export const LAST_WEIGH_INS = 7

export interface BodyweightWeighIn {
  day: string
  load: Load
  source: WeighInSource
}

export interface BodyweightPoint {
  day: string
  kg: number
  source: WeighInSource
}

export interface TrendPoint {
  day: string
  kg: number
}

export interface BodyweightView {
  /** Weigh-ins inside the range, oldest first. */
  points: BodyweightPoint[]
  /** The 7-day average at each weigh-in inside the range, computed over all weigh-ins. */
  trend: TrendPoint[]
  weekChange: number | null
  change30: number | null
  enough: boolean
  /** The newest weigh-ins, newest first, ignoring the range. */
  last7: BodyweightPoint[]
}

export interface BodyweightOptions {
  now: number
  /** Days drawn, counting today; null draws everything. */
  rangeDays: number | null
  /** The device's UTC offset in minutes, used to find today. */
  timeZoneOffset: number
}

interface Placed {
  index: number
  point: BodyweightPoint
  trendKg: number
}

/** Body-weight trend view. All weights are kg; days are whole local days (each read at noon). */
export function bodyweightView(
  weighIns: readonly BodyweightWeighIn[],
  options: BodyweightOptions,
): BodyweightView {
  const { rangeDays } = options
  if (rangeDays !== null && !(Number.isInteger(rangeDays) && rangeDays > 0)) {
    throw new RangeError(`rangeDays must be a positive integer or null, got ${rangeDays}`)
  }
  const today = dayIndex(localDate(options.now, options.timeZoneOffset)) ?? 0

  const placed: Placed[] = weighIns
    .map((weighIn) => {
      const index = dayIndex(weighIn.day)
      const kg = loadKg(weighIn.load)
      if (index === null || kg === null || !Number.isFinite(kg)) {
        throw new RangeError(`invalid weigh-in on ${weighIn.day}`)
      }
      const held = Math.min(index, today)
      return {
        index: held,
        point: { day: dayFromIndex(held), kg, source: weighIn.source },
        trendKg: 0,
      }
    })
    .sort((a, b) => a.index - b.index)

  // The window [lo, hi) holds every weigh-in whose day is within TREND_WINDOW_DAYS up to this one.
  let lo = 0
  let hi = 0
  for (const entry of placed) {
    while (hi < placed.length && (placed[hi]?.index ?? 0) <= entry.index) hi++
    while ((placed[lo]?.index ?? 0) <= entry.index - TREND_WINDOW_DAYS) lo++
    const window = placed.slice(lo, hi)
    entry.trendKg = window.reduce((sum, p) => sum + p.point.kg, 0) / window.length
  }

  const last = placed.at(-1)
  let weekChange: number | null = null
  if (last !== undefined) {
    const back = placed.findLast((p) => p.index <= last.index - WEEK_CHANGE_MIN_DAYS)
    if (back !== undefined && back.index >= last.index - WEEK_CHANGE_MAX_DAYS) {
      weekChange = last.trendKg - back.trendKg
    }
  }

  const recent = placed.filter((p) => p.index > today - CHANGE_WINDOW_DAYS)
  const first30 = recent[0]
  const last30 = recent.at(-1)
  const change30 =
    first30 !== undefined && last30 !== undefined && recent.length > 1
      ? last30.trendKg - first30.trendKg
      : null

  const drawn = rangeDays === null ? placed : placed.filter((p) => p.index > today - rangeDays)
  return {
    points: drawn.map((p) => p.point),
    trend: drawn.map((p) => ({ day: p.point.day, kg: p.trendKg })),
    weekChange,
    change30,
    enough: placed.length >= MIN_TREND_WEIGH_INS,
    last7: placed
      .slice(-LAST_WEIGH_INS)
      .reverse()
      .map((p) => p.point),
  }
}
