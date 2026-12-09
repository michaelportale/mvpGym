import type { LoadKind, Muscle } from './exercise.ts'
import type { WeekStart } from './local-day.ts'
import { type Load, loadKg, type SetKind } from './workout.ts'

/** Set kinds volume understands; `drop` and `burst` arrive with drop-sets and rest-pause. */
export type VolumeSetKind = SetKind | 'drop' | 'burst'

export interface VolumeSet {
  exerciseId: string
  kind: VolumeSetKind
  load: Load | null
  reps: number | null
  completedAt: string | null
  /** The set's own load meaning (contract v6); null or absent falls back to the exercise's. */
  loadMeans?: 'total' | 'each' | null
}

export interface VolumeExercise {
  loadKind: LoadKind
  perSide: boolean
  /** `each` means the load is per hand or per side (two implements or two sides); absent means `total`. */
  loadMeans?: 'total' | 'each'
}

export type VolumeLookup = (exerciseId: string) => VolumeExercise | undefined

const COUNTED: ReadonlySet<VolumeSetKind> = new Set(['working', 'drop', 'burst'])

function counts(set: VolumeSet): boolean {
  return set.completedAt !== null && COUNTED.has(set.kind)
}

/** The kg one set moves per rep, or null when it moves none (no load, or assistance). */
export function volumeLoadKg(set: VolumeSet, exercise?: VolumeExercise): number | null {
  if (exercise?.loadKind === 'assisted') return null
  const kg = loadKg(set.load)
  if (kg === null) return null
  const means = set.loadMeans ?? exercise?.loadMeans ?? 'total'
  return means === 'each' && !exercise?.perSide ? kg * 2 : kg
}

/**
 * Load x reps over done working, drop and burst sets, in kg. Partial when a counted set of an
 * externally loaded (or unknown) exercise has no load or reps.
 */
export function workoutVolumeKg(
  sets: readonly VolumeSet[],
  lookup?: VolumeLookup,
): { kg: number; partial: boolean } {
  let total = 0
  let partial = false
  for (const set of sets) {
    if (!counts(set)) continue
    const exercise = lookup?.(set.exerciseId)
    const loadKind = exercise?.loadKind ?? 'external'
    if (set.reps === null || (set.load === null && loadKind === 'external')) {
      partial = true
      continue
    }
    const kg = volumeLoadKg(set, exercise)
    if (kg !== null) total += kg * set.reps
  }
  return { kg: total, partial }
}

export function sessionVolumeKg(
  workout: { sets: readonly VolumeSet[] },
  lookup: VolumeLookup,
): number {
  return workoutVolumeKg(workout.sets, lookup).kg
}

const DAY_MS = 86_400_000

/** Start of the local week containing `nowMs`, as an epoch ms instant. */
function weekStartMs(nowMs: number, weekStart: WeekStart, offsetMs: number): number {
  const local = nowMs + offsetMs
  const dayStart = Math.floor(local / DAY_MS) * DAY_MS
  const weekday = new Date(dayStart).getUTCDay()
  const back = weekStart === 'monday' ? (weekday + 6) % 7 : weekday
  return dayStart - back * DAY_MS - offsetMs
}

/**
 * Done working sets per muscle in the week containing `now` (primary 1, secondary 0.5).
 * Workouts are placed by their start time in the local week given by `utcOffsetMinutes`.
 */
export function weeklyMuscleSets(
  workouts: readonly { id: string; startedAt: string }[],
  sets: readonly (Pick<VolumeSet, 'exerciseId' | 'kind' | 'completedAt'> & {
    workoutId: string
  })[],
  opts: {
    weekStart: WeekStart
    now: number
    lookup: (exerciseId: string) => { primary: Muscle[]; secondary: Muscle[] } | undefined
    utcOffsetMinutes?: number
  },
): Partial<Record<Muscle, number>> {
  const offsetMs = (opts.utcOffsetMinutes ?? 0) * 60_000
  const start = weekStartMs(opts.now, opts.weekStart, offsetMs)
  const end = start + 7 * DAY_MS
  const inWeek = new Set<string>()
  for (const workout of workouts) {
    const at = Date.parse(workout.startedAt)
    if (at >= start && at < end) inWeek.add(workout.id)
  }
  const result: Partial<Record<Muscle, number>> = {}
  for (const set of sets) {
    if (set.kind !== 'working' || set.completedAt === null || !inWeek.has(set.workoutId)) continue
    const exercise = opts.lookup(set.exerciseId)
    if (exercise === undefined) continue
    const primary = new Set(exercise.primary)
    for (const muscle of primary) result[muscle] = (result[muscle] ?? 0) + 1
    for (const muscle of new Set(exercise.secondary)) {
      if (!primary.has(muscle)) result[muscle] = (result[muscle] ?? 0) + 0.5
    }
  }
  return result
}
