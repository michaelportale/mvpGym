import { bestE1RM, type E1rmOptions } from './e1rm.ts'
import { setLoadMeans } from './load-meaning.ts'
import { machineOf } from './machine-history.ts'
import type { ExerciseLookup } from './prs.ts'
import { compareWorkouts, isFinished, type Workout } from './workout.ts'

/** The strength trend looks back this many weeks. */
export const STRENGTH_TREND_WEEKS = 8
/** At most this many lifts are listed. */
export const STRENGTH_TREND_LIMIT = 3
/** A lift needs at least this many session e1RM estimates in the window. */
export const MIN_TREND_ESTIMATES = 2

const MS_PER_WEEK = 7 * 86_400_000

export interface StrengthTrendRow {
  exerciseId: string
  name: string
  /** Sessions in the window with an e1RM estimate. */
  sessions: number
  /** The latest session's best e1RM, in kg. */
  currentKg: number
  /** Latest minus earliest session e1RM in the window, in kg. */
  changeKg: number
}

export interface StrengthTrendOptions {
  now: number
  weeks?: number
  limit?: number
  e1rm?: E1rmOptions
}

/**
 * Lifts with enough e1RM estimates in the last weeks, most-trained first (then by name).
 *
 * Step 3e: an estimate only compares with estimates from the same machine under the same load
 * meaning. A lift's trend is read from where it was trained last, so after a move to another
 * machine there is no trend until that machine has two sessions of its own.
 */
export function strengthTrend(
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  options: StrengthTrendOptions,
): StrengthTrendRow[] {
  const { now, weeks = STRENGTH_TREND_WEEKS, limit = STRENGTH_TREND_LIMIT } = options
  if (!Number.isFinite(now)) throw new RangeError(`now must be finite, got ${now}`)
  if (!(Number.isInteger(weeks) && weeks > 0)) throw new RangeError(`weeks must be > 0: ${weeks}`)
  if (!(Number.isInteger(limit) && limit >= 0)) throw new RangeError(`limit must be >= 0: ${limit}`)
  const from = now - weeks * MS_PER_WEEK

  const estimates = new Map<string, { bucket: string; kg: number }[]>()
  const ordered = workouts.filter(isFinished).sort(compareWorkouts)
  for (const workout of ordered) {
    const startedMs = Date.parse(workout.startedAt)
    if (!(startedMs >= from && startedMs <= now)) continue
    for (const exerciseId of new Set(workout.sets.map((set) => set.exerciseId))) {
      const exercise = lookup(exerciseId)
      if (exercise === undefined) continue
      const bucketOf = (set: (typeof workout.sets)[number]) =>
        `${machineOf(set, exercise) ?? ''}\u0000${setLoadMeans(set, exercise)}`
      const mine = workout.sets.filter((set) => set.exerciseId === exerciseId)
      for (const bucket of new Set(mine.map(bucketOf))) {
        const sets = mine.filter((set) => bucketOf(set) === bucket)
        const best = bestE1RM(sets, exercise, options.e1rm)
        if (best === null) continue
        const list = estimates.get(exerciseId) ?? []
        list.push({ bucket, kg: best.kg })
        estimates.set(exerciseId, list)
      }
    }
  }

  const rows: StrengthTrendRow[] = []
  for (const [exerciseId, all] of estimates) {
    const latest = all.at(-1)?.bucket
    const kgs = all.filter((entry) => entry.bucket === latest).map((entry) => entry.kg)
    const first = kgs[0]
    const last = kgs.at(-1)
    if (kgs.length < MIN_TREND_ESTIMATES || first === undefined || last === undefined) continue
    const name = lookup(exerciseId)?.name ?? exerciseId
    rows.push({ exerciseId, name, sessions: kgs.length, currentKg: last, changeKg: last - first })
  }
  return rows
    .sort((a, b) => b.sessions - a.sessions || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, limit)
}
