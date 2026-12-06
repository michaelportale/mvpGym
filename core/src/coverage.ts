// Training coverage per muscle: done work in a trailing window, planned work from the schedule,
// and a glance against editable aims. Observed is only ever compared with an aim, never judged.

import { MUSCLES, type Muscle } from './exercise.ts'
import { dayIndex } from './local-day.ts'
import { addDays, type Plan, type PlanPatch, scheduledOn } from './schedule.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'

export type MuscleLookup = (
  exerciseId: string,
) => { primary: readonly Muscle[]; secondary: readonly Muscle[] } | undefined

export interface MuscleCoverage {
  direct: number
  secondary: number
  /** direct + share × secondary (an estimate). */
  fractional: number
  /** Local days with at least one direct set. */
  directDays: number
  /** Local days with secondary work but no direct work. */
  secondaryOnlyDays: number
}

export interface Coverage {
  muscles: Partial<Record<Muscle, MuscleCoverage>>
  /** Sets whose exercise does not resolve or has no muscles; never counted or guessed. */
  unknown: { sets: number; exerciseIds: string[] }
}

export type MuscleAim = { days?: number; sets?: number }
export type Aims = Partial<Record<Muscle, MuscleAim>>

interface Tally {
  direct: number
  secondary: number
  directDays: Set<string>
  secondaryDays: Set<string>
}

/** Counts sets, each `{ exerciseId, day, count }`, into per-muscle coverage. */
function tallySets(
  entries: Iterable<{ exerciseId: string; day: string; count: number }>,
  lookup: MuscleLookup,
  register: Register,
): Coverage {
  const share = ruleValue('coverage-counting', 'secondaryShare', register)
  const tallies = new Map<Muscle, Tally>()
  const tally = (muscle: Muscle) => {
    let entry = tallies.get(muscle)
    if (!entry) {
      entry = { direct: 0, secondary: 0, directDays: new Set(), secondaryDays: new Set() }
      tallies.set(muscle, entry)
    }
    return entry
  }
  let unknownSets = 0
  const unknownIds = new Set<string>()
  for (const { exerciseId, day, count } of entries) {
    const exercise = lookup(exerciseId)
    if (exercise === undefined || exercise.primary.length + exercise.secondary.length === 0) {
      unknownSets += count
      unknownIds.add(exerciseId)
      continue
    }
    const primary = new Set(exercise.primary)
    for (const muscle of primary) {
      const entry = tally(muscle)
      entry.direct += count
      entry.directDays.add(day)
    }
    for (const muscle of new Set(exercise.secondary)) {
      if (primary.has(muscle)) continue
      const entry = tally(muscle)
      entry.secondary += count
      entry.secondaryDays.add(day)
    }
  }
  const muscles: Coverage['muscles'] = {}
  for (const [muscle, { direct, secondary, directDays, secondaryDays }] of tallies) {
    muscles[muscle] = {
      direct,
      secondary,
      fractional: direct + share * secondary,
      directDays: directDays.size,
      secondaryOnlyDays: [...secondaryDays].filter((day) => !directDays.has(day)).length,
    }
  }
  return { muscles, unknown: { sets: unknownSets, exerciseIds: [...unknownIds].sort() } }
}

/**
 * Done working sets in the `days` local days ending with now's date, by each set's completion
 * date (the date part of its offset timestamp). A set id counts once.
 */
export function coverage(
  workouts: readonly {
    sets: readonly {
      id: string
      exerciseId: string
      kind: string
      completedAt: string | null
    }[]
  }[],
  lookup: MuscleLookup,
  opts: { nowIso: string; days: number; register?: Register },
): Coverage {
  const nowMs = Date.parse(opts.nowIso)
  const last = dayIndex(opts.nowIso.slice(0, 10))
  if (last === null || !Number.isFinite(nowMs)) throw new RangeError(`invalid now: ${opts.nowIso}`)
  const seen = new Set<string>()
  const entries: { exerciseId: string; day: string; count: number }[] = []
  for (const workout of workouts) {
    for (const set of workout.sets) {
      if (set.kind !== 'working' || set.completedAt === null || seen.has(set.id)) continue
      const day = set.completedAt.slice(0, 10)
      const index = dayIndex(day)
      if (index === null || index > last || index <= last - opts.days) continue
      if (Date.parse(set.completedAt) > nowMs) continue
      seen.add(set.id)
      entries.push({ exerciseId: set.exerciseId, day, count: 1 })
    }
  }
  return tallySets(entries, lookup, opts.register ?? REGISTER)
}

/**
 * Work the schedule dates over the `days` days from today: week-mode days and rotation pins.
 * Loop sessions carry no date, so an unpinned loop plans nothing here. Dangling ids are skipped.
 */
export function plannedCoverage(
  plan: Plan,
  routines: readonly { id: string; items: readonly { exerciseId: string; targetSets: number }[] }[],
  lookup: MuscleLookup,
  opts: { today: string; days: number; register?: Register },
): Coverage {
  const byId = new Map(routines.map((routine) => [routine.id, routine]))
  const live = new Set(byId.keys())
  const entries: { exerciseId: string; day: string; count: number }[] = []
  for (let d = 0; d < opts.days; d++) {
    const day = addDays(opts.today, d)
    const routineId = scheduledOn(plan, day, live)
    const routine = routineId === null ? undefined : byId.get(routineId)
    for (const item of routine?.items ?? []) {
      entries.push({ exerciseId: item.exerciseId, day, count: item.targetSets })
    }
  }
  return tallySets(entries, lookup, opts.register ?? REGISTER)
}

export interface GlanceRow {
  muscle: Muscle
  /** Done sets, rounded to whole sets. */
  sets: number
  /** True when rounding hid a half set. */
  approx: boolean
  directDays: number
  /** Null when the muscle has no day aim. */
  aimDays: number | null
  setAim: number | null
  plannedSets: number
  plannedApprox: boolean
}

export interface Glance {
  rows: GlanceRow[]
  /** Muscles meeting every aim, folded into one line. */
  onAim: Muscle[]
  /** Nothing was done or planned. */
  hidden: boolean
}

/** Rows shown on the Home glance at most. */
export const GLANCE_ROWS = 6

/**
 * One row per muscle with work done or planned. Muscles behind an aim come first (most behind
 * first), then muscles without an aim; muscles meeting their aims fold into `onAim`.
 */
export function coverageGlance(
  actual: Coverage,
  planned: Coverage,
  aims: Aims,
  register: Register = REGISTER,
): Glance {
  const defaultDays = ruleValue('coverage-aims', 'defaultDays', register)
  const behind: { row: GlanceRow; gap: number }[] = []
  const noAim: { row: GlanceRow; done: number }[] = []
  const onAim: Muscle[] = []
  for (const muscle of MUSCLES) {
    const done = actual.muscles[muscle]
    const plan = planned.muscles[muscle]
    const fractional = done?.fractional ?? 0
    const plannedFractional = plan?.fractional ?? 0
    if (fractional === 0 && plannedFractional === 0) continue
    const aim = aims[muscle]
    const aimDays = (aim?.days ?? defaultDays) > 0 ? (aim?.days ?? defaultDays) : null
    const setAim = aim?.sets !== undefined && aim.sets > 0 ? aim.sets : null
    const directDays = done?.directDays ?? 0
    const row: GlanceRow = {
      muscle,
      sets: Math.round(fractional),
      approx: Math.round(fractional) !== fractional,
      directDays,
      aimDays,
      setAim,
      plannedSets: Math.round(plannedFractional),
      plannedApprox: Math.round(plannedFractional) !== plannedFractional,
    }
    if (aimDays === null && setAim === null) {
      noAim.push({ row, done: fractional })
      continue
    }
    const gap = Math.max(
      aimDays === null ? 0 : (aimDays - directDays) / aimDays,
      setAim === null ? 0 : (setAim - fractional) / setAim,
    )
    if (gap > 0) behind.push({ row, gap })
    else onAim.push(muscle)
  }
  behind.sort((a, b) => b.gap - a.gap || a.row.muscle.localeCompare(b.row.muscle))
  noAim.sort((a, b) => b.done - a.done || a.row.muscle.localeCompare(b.row.muscle))
  const rows = [...behind, ...noAim].map(({ row }) => row).slice(0, GLANCE_ROWS)
  return { rows, onAim, hidden: rows.length === 0 && onAim.length === 0 }
}

/** Sets or replaces one muscle's aim. */
export function setAim(plan: Pick<Plan, 'aims'>, muscle: Muscle, aim: MuscleAim): PlanPatch {
  return { aims: { ...plan.aims, [muscle]: aim } }
}

/** Removes one muscle's aim, so it falls back to the default. */
export function resetAim(plan: Pick<Plan, 'aims'>, muscle: Muscle): PlanPatch {
  const { [muscle]: _removed, ...rest } = plan.aims
  return { aims: rest }
}

/** A 0..1 shade per muscle for the muscle map: fractional sets over the most-worked muscle. */
export function muscleShades(counted: Coverage): Record<Muscle, number> {
  const max = Math.max(0, ...MUSCLES.map((muscle) => counted.muscles[muscle]?.fractional ?? 0))
  return Object.fromEntries(
    MUSCLES.map((muscle) => [
      muscle,
      max === 0 ? 0 : (counted.muscles[muscle]?.fractional ?? 0) / max,
    ]),
  ) as Record<Muscle, number>
}
