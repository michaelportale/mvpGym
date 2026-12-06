// Muscle balance over a trailing window: the coverage tally ranked, with each muscle's share.

import { type Coverage, coverage, type MuscleLookup } from './coverage.ts'
import type { Muscle } from './exercise.ts'
import type { Register } from './science.ts'

export interface MuscleBalanceRow {
  muscle: Muscle
  /** Done working sets with this muscle as a primary. */
  direct: number
  /** Done working sets with this muscle as a secondary only. */
  secondary: number
  /** direct + the register's secondary share × secondary. */
  weighted: number
  /** weighted / the sum of weighted over all muscles. */
  share: number
  directDays: number
}

export interface MuscleBalance {
  days: number
  /** Most-trained first; muscles with no work are left out. */
  muscles: MuscleBalanceRow[]
  unknown: Coverage['unknown']
}

/** Done working sets (never warm-ups) in the `days` local days ending with now's date. */
export function muscleBalance(
  workouts: Parameters<typeof coverage>[0],
  lookup: MuscleLookup,
  opts: { nowIso: string; days: number; register?: Register },
): MuscleBalance {
  if (!(Number.isInteger(opts.days) && opts.days > 0))
    throw new RangeError(`days must be a positive integer, got ${opts.days}`)
  const counted = coverage(workouts, lookup, opts)
  const entries = Object.entries(counted.muscles) as [
    Muscle,
    NonNullable<Coverage['muscles'][Muscle]>,
  ][]
  const total = entries.reduce((sum, [, m]) => sum + m.fractional, 0)
  const muscles = entries
    .map(([muscle, m]) => ({
      muscle,
      direct: m.direct,
      secondary: m.secondary,
      weighted: m.fractional,
      share: total > 0 ? m.fractional / total : 0,
      directDays: m.directDays,
    }))
    .sort(
      (a, b) =>
        b.weighted - a.weighted ||
        b.direct - a.direct ||
        (a.muscle < b.muscle ? -1 : a.muscle > b.muscle ? 1 : 0),
    )
  return { days: opts.days, muscles, unknown: counted.unknown }
}
